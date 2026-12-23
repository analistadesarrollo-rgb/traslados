'use strict';

const repo = require('../database/repository');
const logger = require('../logger').child('passwordResetService');
const validation = require('./passwordResetValidation');
const superflexClient = require('./superflexClient');
const superflexMutex = require('./superflexMutex');

/**
 * Servicio de orquestación para solicitudes de "Reiniciar usuario" desde WhatsApp.
 *
 * Responsabilidades:
 *  - Idempotencia por message_id (no procesa dos veces el mismo mensaje).
 *  - Validación de autorización en `allowed_numbers` antes de operar.
 *  - Identificación de empresa (SERVIRED / MULTIRED) por etiqueta del panel o
 *    nombre del contacto en WhatsApp.
 *  - Serialización por empresa compartida con papeleriaService (`superflexMutex`).
 *  - Trazabilidad en `password_reset_requests` y notificación por WhatsApp.
 */

const STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
};

function getCompanyMutex(company) {
  return superflexMutex.getCompanyMutex(company);
}

function buildProcessingReply(company, document) {
  return [
    'Procesando restablecimiento de contraseña...',
    '',
    `Empresa: ${company}`,
    `Documento: ${document}`,
  ].join('\n');
}

function buildFormatErrorReply(reason) {
  return [
    '⚠️ Formato incorrecto para restablecer usuario.',
    '',
    'Utilice:',
    'Reiniciar usuario',
    'DOCUMENTO',
    '',
    `(Detalle: ${reason})`,
  ].join('\n');
}

function buildCompanyNotIdentifiedReply() {
  return [
    '❌ No fue posible determinar a qué empresa corresponde la solicitud (SERVIRED o MULTIRED).',
    '',
    'Por favor verifica que el contacto tenga identificada la empresa en su etiqueta.',
  ].join('\n');
}

function buildSuccessReply(data) {
  return `El restablecimiento de contraseña del usuario con documento ${data.document} se realizó correctamente.`;
}

function buildCarteraBlockedReply(document) {
  const ref = document ? `El usuario con documento ${document}` : 'El usuario consultado';
  return `${ref} se encuentra bloqueado por el área de CARTERA. Por este motivo, no es posible realizar el proceso de reinicio. Por favor, validar la situación con el área correspondiente.`;
}

function buildFailureReply({ company, document, errorCode, error, notFoundInBoth = false }) {
  const lines = ['❌ No fue posible restablecer la contraseña del usuario.', ''];
  if (company) lines.push(`Empresa: ${company}`);
  if (document) lines.push(`Documento: ${document}`);
  lines.push('');
  switch (errorCode) {
    case 'DOCUMENT_NOT_FOUND':
      if (notFoundInBoth) {
        lines.push(
          `Motivo: El documento ${document} no existe o no fue encontrado en SERVIRED ni en MULTIRED.`
        );
      } else {
        lines.push(
          `Motivo: El documento ${document} no existe o no fue encontrado en la empresa ${company || ''}.`.trim()
        );
      }
      break;
    case 'LOGIN_FAILED':
    case 'SESSION_EXPIRED':
      lines.push(
        `Motivo: ${error || 'No fue posible iniciar o mantener la sesión en el módulo de seguridad de SuperFlex.'}`
      );
      break;
    case 'TRAY_UNAVAILABLE':
      lines.push(
        'Motivo: El agente local (superflex-tray-icon / MAC) no está disponible para la empresa.'
      );
      break;
    case 'RESET_NOT_CONFIRMED':
      lines.push(
        `Motivo: ${error || 'No se recibió confirmación de SuperFlex al restablecer la contraseña.'}`
      );
      break;
    case 'SUPERFLEX_TIMEOUT':
      lines.push(
        `Motivo: ${error || 'Tiempo de espera agotado comunicándose con SuperFlex Security.'}`
      );
      break;
    default:
      lines.push(
        `Motivo: ${error || 'Error inesperado al restablecer la contraseña en SuperFlex.'}`
      );
      break;
  }
  return lines.join('\n');
}

/**
 * Procesa una solicitud entrante de restablecimiento de contraseña.
 *
 * @param {object} ctx
 * @param {string} ctx.messageId
 * @param {string} ctx.phoneNumber
 * @param {string} ctx.chatId
 * @param {string} ctx.rawMessage
 * @param {object} [ctx.contactInfo]
 * @param {function(string):Promise<void>} [ctx.sendReply]
 * @param {object} [ctx.client]  Inyectable para tests (por defecto superflexClient)
 * @returns {Promise<{type:string, text:string, requestId?:number, completionPromise?:Promise<object>}>}
 */
async function handleIncoming(ctx) {
  const {
    messageId,
    phoneNumber,
    rawMessage,
    contactInfo = {},
    sendReply = async () => {},
    client = superflexClient,
  } = ctx;

  logger.info('Solicitud de restablecimiento recibida', { messageId, phoneNumber });

  // 1) Idempotencia por message_id
  const existing = repo.findPasswordResetRequestByMessageId(messageId);
  if (existing) {
    logger.info('Mensaje duplicado de restablecimiento ignorado', {
      messageId,
      requestId: existing.id,
      status: existing.status,
    });
    if (existing.status === STATUS.SUCCESS) {
      return {
        type: 'duplicate-success',
        text: 'Este mensaje ya fue procesado (restablecimiento de contraseña duplicado).',
        requestId: existing.id,
      };
    }
    if (existing.status === STATUS.FAILED) {
      return {
        type: 'duplicate-failed',
        text: 'Este mensaje ya fue procesado anteriormente con error.',
        requestId: existing.id,
      };
    }
    return {
      type: 'duplicate',
      text: 'Este mensaje ya fue recibido y está siendo procesado.',
      requestId: existing.id,
    };
  }

  // 2) Verificar número autorizado antes de parsear o escribir en BD
  if (!repo.isAllowedNumber(phoneNumber)) {
    logger.warn('Número no autorizado para restablecimiento de contraseña', {
      messageId,
      phoneNumber,
      normalizedPhone: repo.normalizePhoneKey(phoneNumber),
    });
    return {
      type: 'unauthorized',
      text: 'No estás autorizado para realizar esta petición de restablecimiento de contraseña.',
    };
  }

  // 3) Parseo del documento
  const parsed = validation.parsePasswordResetCommand(rawMessage);
  if (!parsed.ok) {
    logger.warn('Formato inválido en solicitud de restablecimiento', {
      messageId,
      error: parsed.error,
    });
    const requestId = repo.createPasswordResetRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      status: STATUS.FAILED,
      error_code: 'INVALID_FORMAT',
      error_message: parsed.error,
      raw_message: rawMessage,
    });
    return {
      type: 'format-error',
      text: buildFormatErrorReply(parsed.error),
      requestId,
    };
  }

  // 4) Identificar empresa desde etiqueta del panel o nombre del contacto WhatsApp
  const allowedLabel = repo.getNumberLabel(phoneNumber);
  const companyRes = validation.resolveCompany({
    allowedLabel,
    contactName: contactInfo.contactName,
    shortName: contactInfo.shortName,
    pushName: contactInfo.pushName,
  });

  if (!companyRes.ok) {
    logger.warn('No se pudo determinar la empresa para restablecimiento', {
      messageId,
      phoneNumber,
      reason: companyRes.reason,
      label: companyRes.label || null,
    });
    const errorMsg = 'No fue posible determinar si pertenece a SERVIRED o MULTIRED';
    const requestId = repo.createPasswordResetRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: companyRes.label || allowedLabel || null,
      document: parsed.document,
      status: STATUS.FAILED,
      error_code: 'COMPANY_NOT_IDENTIFIED',
      error_message: errorMsg,
      raw_message: rawMessage,
    });
    return {
      type: 'company-not-identified',
      text: buildCompanyNotIdentifiedReply(companyRes.reason),
      requestId,
    };
  }

  const companies =
    Array.isArray(companyRes.companies) && companyRes.companies.length > 0
      ? companyRes.companies
      : [companyRes.company];

  // 4.1) Validación CARTERA: impedir reinicio si el usuario está bloqueado por CARTERA en su empresa
  const blockedCompanies = [];
  const allowedCompanies = [];
  for (const comp of companies) {
    const activeBlock = repo.findActiveCarteraBlock(parsed.document, comp);
    if (activeBlock) {
      blockedCompanies.push(comp);
    } else {
      allowedCompanies.push(comp);
    }
  }

  if (allowedCompanies.length === 0) {
    const blockedDisplay = blockedCompanies.join(' / ');
    const errorMsg = `Usuario bloqueado por el área de CARTERA en ${blockedDisplay}.`;
    const requestId = repo.createPasswordResetRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: companyRes.matchedLabel,
      company: blockedCompanies.join('/'),
      document: parsed.document,
      status: STATUS.FAILED,
      error_code: 'BLOCKED_BY_CARTERA',
      error_message: errorMsg,
      raw_message: rawMessage,
    });
    logger.warn('Reinicio rechazado: usuario bloqueado por CARTERA', {
      requestId,
      document: parsed.document,
      companies: blockedCompanies,
    });
    return {
      type: 'blocked-by-cartera',
      text: buildCarteraBlockedReply(parsed.document),
      requestId,
      company: blockedCompanies[0],
      blockedCompanies,
    };
  }

  const initialCompany = allowedCompanies[0];
  const companyDisplay = allowedCompanies.join(' / ');

  // 5) Registrar solicitud PENDING
  const requestId = repo.createPasswordResetRequest({
    message_id: messageId,
    phone_number: phoneNumber,
    contact_label: companyRes.matchedLabel,
    company: initialCompany,
    document: parsed.document,
    status: STATUS.PENDING,
    raw_message: rawMessage,
  });
  logger.info('Solicitud de restablecimiento registrada', {
    requestId,
    company: companyDisplay,
    document: parsed.document,
    source: companyRes.source,
    dualCompany: companies.length > 1,
  });

  // 6) Ejecutar secuencialmente por empresa (SERVIRED -> fallback MULTIRED solo si DOCUMENT_NOT_FOUND)
  const completionPromise = superflexMutex.track((async () => {
    let activeCompany = initialCompany;
    try {
      let result = null;
      const attemptedCompanies = [];

      for (let i = 0; i < allowedCompanies.length; i += 1) {
        const targetCompany = allowedCompanies[i];
        if (i > 0) {
          logger.info('Usuario no encontrado en empresa anterior; intentando siguiente empresa', {
            requestId,
            previousCompany: allowedCompanies[i - 1],
            nextCompany: targetCompany,
            document: parsed.document,
          });
          repo.updatePasswordResetRequest(requestId, { company: targetCompany });
        }

        activeCompany = targetCompany;
        attemptedCompanies.push(targetCompany);

        const mutex = getCompanyMutex(targetCompany);
        result = await mutex.runExclusive(async () => {
          repo.updatePasswordResetRequest(requestId, {
            status: STATUS.PROCESSING,
            started_at: new Date().toISOString(),
          });
          try {
            return await client.resetPassword(targetCompany, {
              document: parsed.document,
              requestId,
              messageId,
            });
          } catch (err) {
            return {
              ok: false,
              errorCode: 'UNEXPECTED',
              error: err.message,
            };
          }
        });

        if (result && result.ok) break;
        if (!result || result.errorCode !== 'DOCUMENT_NOT_FOUND') break;
      }

      const completedAt = new Date().toISOString();
      if (result && result.ok) {
        repo.updatePasswordResetRequest(requestId, {
          company: activeCompany,
          status: STATUS.SUCCESS,
          worker_mac: result.mac || null,
          confirmation_message: result.confirmationMessage || null,
          completed_at: completedAt,
          error_code: null,
          error_message: null,
        });
        logger.info('Restablecimiento completado', {
          requestId,
          company: activeCompany,
          document: parsed.document,
          mac: result.mac || null,
        });

        const okText = buildSuccessReply({
          company: activeCompany,
          document: parsed.document,
        });
        try {
          await sendReply(okText);
        } catch (notifyErr) {
          logger.error('Error enviando confirmación de restablecimiento', {
            requestId,
            error: notifyErr.message,
          });
        }
        return { ok: true, requestId, company: activeCompany, result };
      }

      const errorCode = (result && result.errorCode) || 'UNEXPECTED';
      const errorMessage = (result && result.error) || 'Error inesperado.';
      if (errorCode === 'DOCUMENT_NOT_FOUND' && blockedCompanies.length > 0) {
        const storedBlockedComp = blockedCompanies.join('/');
        repo.updatePasswordResetRequest(requestId, {
          company: storedBlockedComp,
          status: STATUS.FAILED,
          completed_at: completedAt,
          error_code: 'BLOCKED_BY_CARTERA',
          error_message: `Usuario bloqueado por el área de CARTERA en ${blockedCompanies.join(' / ')}.`,
        });
        const blockedText = buildCarteraBlockedReply(parsed.document);
        try {
          await sendReply(blockedText);
        } catch (notifyErr) {
          logger.error('Error enviando aviso de bloqueo CARTERA', {
            requestId,
            error: notifyErr.message,
          });
        }
        return {
          ok: false,
          requestId,
          errorCode: 'BLOCKED_BY_CARTERA',
          errorMessage: blockedText,
        };
      }
      const notFoundInBoth =
        errorCode === 'DOCUMENT_NOT_FOUND' && attemptedCompanies.length > 1;
      const storedCompany = notFoundInBoth
        ? attemptedCompanies.join('/')
        : activeCompany;
      const displayFailCompany = notFoundInBoth
        ? attemptedCompanies.join(' / ')
        : activeCompany;

      repo.updatePasswordResetRequest(requestId, {
        company: storedCompany,
        status: STATUS.FAILED,
        worker_mac: (result && result.mac) || null,
        completed_at: completedAt,
        error_code: errorCode,
        error_message: errorMessage,
      });
      logger.warn('Restablecimiento fallido', {
        requestId,
        company: storedCompany,
        document: parsed.document,
        errorCode,
        error: errorMessage,
      });

      const failText = buildFailureReply({
        company: displayFailCompany,
        document: parsed.document,
        errorCode,
        error: errorMessage,
        notFoundInBoth,
      });
      try {
        await sendReply(failText);
      } catch (notifyErr) {
        logger.error('Error enviando fallo de restablecimiento', {
          requestId,
          error: notifyErr.message,
        });
      }
      return { ok: false, requestId, errorCode, errorMessage };
    } catch (unhandledErr) {
      const errMsg = (unhandledErr && unhandledErr.message) || String(unhandledErr);
      logger.error('Error crítico procesando restablecimiento de contraseña', {
        requestId,
        company: activeCompany,
        error: errMsg,
      });
      try {
        repo.updatePasswordResetRequest(requestId, {
          status: STATUS.FAILED,
          completed_at: new Date().toISOString(),
          error_code: 'UNEXPECTED',
          error_message: errMsg,
        });
      } catch (_) {
        /* best-effort */
      }
      try {
        await sendReply(
          buildFailureReply({
            company: activeCompany,
            document: parsed.document,
            errorCode: 'UNEXPECTED',
            error: errMsg,
          })
        );
      } catch (_) {
        /* ignore */
      }
      return { ok: false, requestId, errorCode: 'UNEXPECTED', errorMessage: errMsg };
    }
  })());

  completionPromise.catch((err) => {
    logger.error('Error no capturado en ejecución de restablecimiento', {
      requestId,
      error: err.message,
    });
  });

  return {
    type: 'queued',
    text: buildProcessingReply(companyDisplay, parsed.document),
    requestId,
    company: initialCompany,
    companies: allowedCompanies,
    completionPromise,
  };
}

module.exports = {
  STATUS,
  handleIncoming,
  buildProcessingReply,
  buildFormatErrorReply,
  buildCompanyNotIdentifiedReply,
  buildSuccessReply,
  buildFailureReply,
  buildCarteraBlockedReply,
};

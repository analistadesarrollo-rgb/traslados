'use strict';

const { Mutex } = require('async-mutex');
const repo = require('../database/repository');
const logger = require('../logger').child('passwordResetService');
const validation = require('./passwordResetValidation');
const superflexClient = require('./superflexClient');

/**
 * Servicio de orquestación para solicitudes de "Reiniciar usuario" desde WhatsApp.
 *
 * Responsabilidades:
 *  - Idempotencia por message_id (no procesa dos veces el mismo mensaje).
 *  - Validación de autorización en `allowed_numbers`.
 *  - Identificación de empresa (SERVIRED / MULTIRED) por etiqueta del panel o
 *    nombre del contacto en WhatsApp.
 *  - Serialización por empresa (mutex independiente para SERVIRED y MULTIRED).
 *  - Trazabilidad en `password_reset_requests` y notificación por WhatsApp.
 */

const STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
};

const companyMutexes = {
  SERVIRED: new Mutex(),
  MULTIRED: new Mutex(),
};

function getCompanyMutex(company) {
  const key = String(company || '').toUpperCase();
  if (!companyMutexes[key]) {
    companyMutexes[key] = new Mutex();
  }
  return companyMutexes[key];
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

function buildCompanyNotIdentifiedReply(reason) {
  if (reason === 'ambiguous') {
    return [
      '❌ No fue posible determinar a qué empresa corresponde la solicitud (se detectaron referencias a SERVIRED y MULTIRED).',
      '',
      'Por favor verifica la etiqueta del contacto antes de reintentar.',
    ].join('\n');
  }
  return [
    '❌ No fue posible determinar a qué empresa corresponde la solicitud (SERVIRED o MULTIRED).',
    '',
    'Por favor verifica que el contacto tenga identificada la empresa en su etiqueta.',
  ].join('\n');
}

function buildSuccessReply(data) {
  return `El restablecimiento de contraseña del usuario con documento ${data.document} se realizó correctamente.`;
}

function buildFailureReply({ company, document, errorCode, error }) {
  const lines = ['❌ No fue posible restablecer la contraseña del usuario.', ''];
  if (company) lines.push(`Empresa: ${company}`);
  if (document) lines.push(`Documento: ${document}`);
  lines.push('');
  switch (errorCode) {
    case 'DOCUMENT_NOT_FOUND':
      lines.push(
        `Motivo: El documento ${document} no existe o no fue encontrado en la empresa ${company || ''}.`.trim()
      );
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
    return {
      type: 'duplicate',
      text: 'Este mensaje ya fue recibido y está siendo procesado.',
      requestId: existing.id,
    };
  }

  // 2) Parseo del documento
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

  // 3) Verificar número autorizado (lectura sin modificar allowed_numbers)
  if (!repo.isAllowedNumber(phoneNumber)) {
    logger.warn('Número no autorizado para restablecimiento de contraseña', {
      messageId,
      phoneNumber,
      normalizedPhone: repo.normalizePhoneKey(phoneNumber),
    });
    const requestId = repo.createPasswordResetRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      document: parsed.document,
      status: STATUS.FAILED,
      error_code: 'UNAUTHORIZED',
      error_message: 'Número no autorizado',
      raw_message: rawMessage,
    });
    return {
      type: 'unauthorized',
      text: 'No estás autorizado para realizar esta petición de restablecimiento de contraseña.',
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
    const errorMsg =
      companyRes.reason === 'ambiguous'
        ? 'Etiqueta ambigua (contiene SERVIRED y MULTIRED)'
        : 'No fue posible determinar si pertenece a SERVIRED o MULTIRED';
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

  const company = companyRes.company;

  // 5) Registrar solicitud PENDING
  const requestId = repo.createPasswordResetRequest({
    message_id: messageId,
    phone_number: phoneNumber,
    contact_label: companyRes.matchedLabel,
    company,
    document: parsed.document,
    status: STATUS.PENDING,
    raw_message: rawMessage,
  });
  logger.info('Solicitud de restablecimiento registrada', {
    requestId,
    company,
    document: parsed.document,
    source: companyRes.source,
  });

  // 6) Ejecutar serializado dentro del mutex de la empresa
  const mutex = getCompanyMutex(company);
  const completionPromise = mutex.runExclusive(async () => {
    repo.updatePasswordResetRequest(requestId, {
      status: STATUS.PROCESSING,
      started_at: new Date().toISOString(),
    });

    let result;
    try {
      result = await client.resetPassword(company, {
        document: parsed.document,
        requestId,
        messageId,
      });
    } catch (err) {
      result = {
        ok: false,
        errorCode: 'UNEXPECTED',
        error: err.message,
      };
    }

    const completedAt = new Date().toISOString();
    if (result && result.ok) {
      repo.updatePasswordResetRequest(requestId, {
        status: STATUS.SUCCESS,
        worker_mac: result.mac || null,
        confirmation_message: result.confirmationMessage || null,
        completed_at: completedAt,
        error_code: null,
        error_message: null,
      });
      logger.info('Restablecimiento completado', {
        requestId,
        company,
        document: parsed.document,
        mac: result.mac || null,
      });

      const okText = buildSuccessReply({
        company,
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
      return { ok: true, requestId, result };
    }

    const errorCode = (result && result.errorCode) || 'UNEXPECTED';
    const errorMessage = (result && result.error) || 'Error inesperado.';
    repo.updatePasswordResetRequest(requestId, {
      status: STATUS.FAILED,
      worker_mac: (result && result.mac) || null,
      completed_at: completedAt,
      error_code: errorCode,
      error_message: errorMessage,
    });
    logger.warn('Restablecimiento fallido', {
      requestId,
      company,
      document: parsed.document,
      errorCode,
      error: errorMessage,
    });

    const failText = buildFailureReply({
      company,
      document: parsed.document,
      errorCode,
      error: errorMessage,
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
  });

  return {
    type: 'queued',
    text: buildProcessingReply(company, parsed.document),
    requestId,
    company,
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
};

'use strict';

const repo = require('../database/repository');
const logger = require('../logger').child('papeleriaService');
const validation = require('./papeleriaValidation');
const superflexClient = require('./superflexClient');
const paperAlertService = require('./paperAlertService');
const superflexMutex = require('./superflexMutex');

/**
 * Servicio de orquestación para solicitudes de "asignar papeleria" desde WhatsApp.
 *
 * Responsabilidades:
 *  - Idempotencia por message_id (no procesa ni asigna dos veces el mismo mensaje).
 *  - Validación de autorización en `allowed_numbers` antes de operar.
 *  - Identificación de empresa (SERVIRED / MULTIRED) por etiqueta del panel o
 *    nombre del contacto en WhatsApp.
 *  - Serialización de solicitudes por empresa compartida con passwordResetService
 *    (`superflexMutex`), permitiendo ejecución paralela entre empresas.
 *  - Trazabilidad completa en `papeleria_requests` y notificación por WhatsApp.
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
    'Procesando asignación de papelería...',
    '',
    `Empresa: ${company}`,
    `Documento: ${document}`,
    'Cantidad: 5 ROLLOS',
  ].join('\n');
}

function buildFormatErrorReply(reason) {
  return [
    '⚠️ Formato incorrecto para asignación de papelería.',
    '',
    'Utilice:',
    'asignar papeleria',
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
  const lines = [
    '✅ Asignación de papelería realizada correctamente.',
    '',
    `Empresa: ${data.company}`,
    `Documento: ${data.document}`,
    `Asignado: ${data.quantityAssigned || 5} ROLLOS`,
  ];
  if (data.unitDetected) {
    lines.push(`Unidad origen: ${data.unitDetected}`);
  }
  if (data.serieAlf) {
    lines.push(`Serie: ${data.serieAlf}`);
  }
  if (data.numeroInicial && data.numeroFinal) {
    lines.push(`Rango: ${data.numeroInicial} - ${data.numeroFinal}`);
  }
  return lines.join('\n');
}

function buildFailureReply({ company, document, errorCode, error, notFoundInBoth = false }) {
  const lines = ['❌ No fue posible realizar la asignación de papelería.', ''];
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
          `Motivo: El documento ${document} no existe o no fue encontrado en SuperFlex.`
        );
      }
      break;
    case 'NO_PAPER_AVAILABLE':
      lines.push('Motivo: No hay papelería disponible para asignar.');
      break;
    case 'UNSUPPORTED_UNIT':
      lines.push(
        `Motivo: ${error || 'El registro disponible tiene una unidad de medida no soportada (solo se admite ROLLO o CAJA) y requiere revisión.'}`
      );
      break;
    case 'LOGIN_FAILED':
    case 'SESSION_EXPIRED':
      lines.push(
        `Motivo: ${error || 'No fue posible iniciar o mantener la sesión en SuperFlex.'}`
      );
      break;
    case 'TRAY_UNAVAILABLE':
      lines.push(
        'Motivo: El agente local (superflex-tray-icon / MAC) no está disponible para la empresa.'
      );
      break;
    case 'SUPERFLEX_TIMEOUT':
      lines.push(
        `Motivo: ${error || 'Tiempo de espera agotado comunicándose con SuperFlex. Verifique en el portal antes de reintentar para evitar asignaciones duplicadas.'}`
      );
      break;
    default:
      lines.push(`Motivo: ${error || 'Error inesperado durante el procedimiento en SuperFlex.'}`);
      break;
  }
  return lines.join('\n');
}

/**
 * Procesa una solicitud entrante de asignación de papelería.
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
    sendToPhone = null,
    client = superflexClient,
    alertService = paperAlertService,
  } = ctx;

  logger.info('Solicitud de papelería recibida', { messageId, phoneNumber });

  // 1) Idempotencia por message_id
  const existing = repo.findPapeleriaRequestByMessageId(messageId);
  if (existing) {
    logger.info('Mensaje duplicado de papelería ignorado', {
      messageId,
      requestId: existing.id,
      status: existing.status,
    });
    if (existing.status === STATUS.SUCCESS) {
      return {
        type: 'duplicate-success',
        text: 'Este mensaje ya fue procesado (asignación de papelería duplicada).',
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
    logger.warn('Número no autorizado para papelería', {
      messageId,
      phoneNumber,
      normalizedPhone: repo.normalizePhoneKey(phoneNumber),
    });
    return {
      type: 'unauthorized',
      text: 'No estás autorizado para realizar esta petición de asignación de papelería.',
    };
  }

  // 3) Parseo del documento
  const parsed = validation.parsePapeleriaCommand(rawMessage);
  if (!parsed.ok) {
    logger.warn('Formato inválido en solicitud de papelería', {
      messageId,
      error: parsed.error,
    });
    const requestId = repo.createPapeleriaRequest({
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
    logger.warn('No se pudo determinar la empresa para papelería', {
      messageId,
      phoneNumber,
      reason: companyRes.reason,
      label: companyRes.label || null,
    });
    const errorMsg = 'No fue posible determinar si pertenece a SERVIRED o MULTIRED';
    const requestId = repo.createPapeleriaRequest({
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
  const initialCompany = companies[0];
  const companyDisplay = companies.join(' / ');

  // 5) Registrar solicitud PENDING
  const requestId = repo.createPapeleriaRequest({
    message_id: messageId,
    phone_number: phoneNumber,
    contact_label: companyRes.matchedLabel,
    company: initialCompany,
    document: parsed.document,
    status: STATUS.PENDING,
    raw_message: rawMessage,
  });
  logger.info('Solicitud de papelería registrada', {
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

      for (let i = 0; i < companies.length; i += 1) {
        const targetCompany = companies[i];
        if (i > 0) {
          logger.info('Documento no encontrado en empresa anterior; intentando siguiente empresa', {
            requestId,
            previousCompany: companies[i - 1],
            nextCompany: targetCompany,
            document: parsed.document,
          });
          repo.updatePapeleriaRequest(requestId, { company: targetCompany });
        }

        activeCompany = targetCompany;
        attemptedCompanies.push(targetCompany);

        const mutex = getCompanyMutex(targetCompany);
        result = await mutex.runExclusive(async () => {
          repo.updatePapeleriaRequest(requestId, {
            status: STATUS.PROCESSING,
            started_at: new Date().toISOString(),
          });
          try {
            return await client.assignPapeleria(targetCompany, {
              document: parsed.document,
              requestId,
              messageId,
            });
          } catch (err) {
            return {
              ok: false,
              errorCode: 'UNEXPECTED',
              error: err.message || String(err),
            };
          }
        });

        if (result && result.ok) break;
        if (!result || result.errorCode !== 'DOCUMENT_NOT_FOUND') break;
      }

      const completedAt = new Date().toISOString();
      if (result && result.ok) {
        const paper = result.paper || {};
        repo.updatePapeleriaRequest(requestId, {
          company: activeCompany,
          status: STATUS.SUCCESS,
          unit_detected: paper.unitDetected || null,
          quantity_assigned: paper.quantityAssigned || 5,
          serie_alf: paper.serieAlf || null,
          numero_inicial: paper.numeroInicial || null,
          numero_final: paper.numeroFinal || null,
          worker_mac: result.mac || null,
          completed_at: completedAt,
          error_code: null,
          error_message: null,
        });
        logger.info('Asignación de papelería completada', {
          requestId,
          company: activeCompany,
          document: parsed.document,
          mac: result.mac || null,
          unitDetected: paper.unitDetected || null,
        });
        const reply = buildSuccessReply({
          company: activeCompany,
          document: parsed.document,
          unitDetected: paper.unitDetected,
          quantityAssigned: paper.quantityAssigned || 5,
          serieAlf: paper.serieAlf,
          numeroInicial: paper.numeroInicial,
          numeroFinal: paper.numeroFinal,
        });
        await safeSendReply(sendReply, reply, requestId);

        let alertResult = null;
        if (result.inventory && result.inventory.confirmed) {
          try {
            alertResult = await alertService.evaluateAndNotify({
              company: activeCompany,
              availableRolls: result.inventory.availableRolls,
              confirmed: true,
              sendToPhone,
            });
          } catch (alertErr) {
            logger.error('Error evaluando alerta de inventario tras asignación', {
              requestId,
              company: activeCompany,
              error: alertErr.message,
            });
          }
        }

        return { ok: true, requestId, company: activeCompany, result, alertResult };
      }

      const errorCode = (result && result.errorCode) || 'UNEXPECTED';
      const errorMessage = (result && result.error) || 'Error desconocido';
      const notFoundInBoth =
        errorCode === 'DOCUMENT_NOT_FOUND' && attemptedCompanies.length > 1;
      const storedCompany = notFoundInBoth
        ? attemptedCompanies.join('/')
        : activeCompany;
      const displayFailCompany = notFoundInBoth
        ? attemptedCompanies.join(' / ')
        : activeCompany;

      repo.updatePapeleriaRequest(requestId, {
        company: storedCompany,
        status: STATUS.FAILED,
        worker_mac: (result && result.mac) || null,
        completed_at: completedAt,
        error_code: errorCode,
        error_message: errorMessage,
      });
      logger.warn('Asignación de papelería fallida', {
        requestId,
        company: storedCompany,
        document: parsed.document,
        errorCode,
        error: errorMessage,
      });
      const reply = buildFailureReply({
        company: displayFailCompany,
        document: parsed.document,
        errorCode,
        error: errorMessage,
        notFoundInBoth,
      });
      await safeSendReply(sendReply, reply, requestId);

      let alertResult = null;
      if (
        errorCode === 'NO_PAPER_AVAILABLE' &&
        result &&
        result.inventory &&
        result.inventory.confirmed
      ) {
        try {
          alertResult = await alertService.evaluateAndNotify({
            company: activeCompany,
            availableRolls: result.inventory.availableRolls,
            confirmed: true,
            sendToPhone,
          });
        } catch (alertErr) {
          logger.error('Error evaluando alerta de agotamiento', {
            requestId,
            company: activeCompany,
            error: alertErr.message,
          });
        }
      }

      return { ok: false, requestId, errorCode, error: errorMessage, alertResult };
    } catch (unhandledErr) {
      const errMsg = (unhandledErr && unhandledErr.message) || String(unhandledErr);
      logger.error('Error crítico procesando asignación de papelería', {
        requestId,
        company: activeCompany,
        error: errMsg,
      });
      try {
        repo.updatePapeleriaRequest(requestId, {
          status: STATUS.FAILED,
          completed_at: new Date().toISOString(),
          error_code: 'UNEXPECTED',
          error_message: errMsg,
        });
      } catch (_) {
        /* best-effort */
      }
      await safeSendReply(
        sendReply,
        buildFailureReply({
          company: activeCompany,
          document: parsed.document,
          errorCode: 'UNEXPECTED',
          error: errMsg,
        }),
        requestId
      );
      return { ok: false, requestId, errorCode: 'UNEXPECTED', error: errMsg };
    }
  })());

  // Evitar UnhandledRejection si el caller no espera completionPromise
  completionPromise.catch((err) => {
    logger.error('Error no capturado en ejecución de papelería', {
      requestId,
      error: err.message,
    });
  });

  return {
    type: 'processing',
    text: buildProcessingReply(companyDisplay, parsed.document),
    requestId,
    company: initialCompany,
    companies,
    completionPromise,
  };
}

async function safeSendReply(sendReply, text, requestId) {
  try {
    await sendReply(text);
  } catch (err) {
    logger.error('Error enviando respuesta de papelería por WhatsApp', {
      requestId,
      error: err.message,
    });
  }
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

'use strict';

const repo = require('../database/repository');
const logger = require('../logger').child('posResourceService');
const validation = require('./posResourceValidation');
const superflexClient = require('./superflexClient');
const superflexMutex = require('./superflexMutex');
const {
  TARGET_COMPONENT,
  SECONDARY_COMPONENT,
} = require('../config/superflexPosSelectors');

/**
 * Orquestación de solicitudes WhatsApp para cambiar configuración entre Módem
 * y Radio en Administración -> Recursos POS (MF-URL-PRINCIPAL) de SuperFlex 2.0.
 *
 * Reglas clave:
 *  - Idempotencia por message_id.
 *  - Solo números autorizados en `allowed_numbers` cuya etiqueta contenga el
 *    token TI y una única empresa (SERVIRED o MULTIRED).
 *  - Protección anti-concurrencia simultánea por (empresa, posId) y mutex por empresa.
 *  - Trazabilidad completa en `pos_resource_requests`.
 */

const STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
};

const activePosKeys = new Set();

function operationLabel(operation) {
  const op = String(operation || '').toUpperCase();
  if (op === validation.OPERATIONS.MODEM) return 'MÓDEM';
  if (op === validation.OPERATIONS.RADIO) return 'RADIO';
  if (op === validation.OPERATIONS.CLARO) return 'CLARO';
  if (op === validation.OPERATIONS.MOVISTAR) return 'MOVISTAR';
  if (op === validation.OPERATIONS.TIGO) return 'TIGO';
  return op || 'RECURSO POS';
}

function getCompanyMutex(company) {
  return superflexMutex.getCompanyMutex(company);
}

function buildProcessingReply({ company, operation, posId }) {
  const compLabel = validation.isOperatorOperation(operation)
    ? `${TARGET_COMPONENT} + ${SECONDARY_COMPONENT}`
    : TARGET_COMPONENT;
  return [
    `Procesando cambio a ${operationLabel(operation)} en Recursos POS...`,
    '',
    `Empresa: ${company}`,
    `Punto de Venta: ${posId}`,
    `Componente: ${compLabel}`,
  ].join('\n');
}

function buildFormatErrorReply(reason) {
  return [
    '⚠️ Formato incorrecto para cambio en Recursos POS.',
    '',
    'Utilice:',
    'cambio a modem / radio / claro / movistar / tigo',
    'ID_PUNTO_VENTA',
    '',
    `(Detalle: ${reason})`,
  ].join('\n');
}

function buildTiUnauthorizedReply(tiAuth) {
  return [
    '⚠️ No estás habilitado para ejecutar cambios de Recursos POS (Módem / Radio).',
    '',
    `Motivo: ${tiAuth && tiAuth.error ? tiAuth.error : 'La etiqueta del número autorizado debe incluir TI y una única empresa (SERVIRED o MULTIRED).'}`,
  ].join('\n');
}

function buildSuccessReply(data) {
  const mode = operationLabel(data.operation);
  if (data.alreadyConfigured) {
    return [
      `ℹ️ El Punto de Venta ${data.posId} ya se encuentra configurado en modo ${mode}.`,
      '',
      `Empresa: ${data.company}`,
      'No fue necesario realizar modificaciones.',
    ].join('\n');
  }
  return [
    `✅ Cambio a ${mode} realizado correctamente.`,
    '',
    `Empresa: ${data.company}`,
    `Punto de Venta: ${data.posId}`,
  ].join('\n');
}

function buildFailureReply({ company, posId, operation, errorCode, error, previousUrl }) {
  const lines = [
    `❌ No fue posible completar el cambio a ${operationLabel(operation)}.`,
    '',
  ];
  if (company) lines.push(`Empresa: ${company}`);
  if (posId) lines.push(`Punto de Venta: ${posId}`);
  if (previousUrl) lines.push(`URL actual: ${previousUrl}`);
  lines.push('');

  switch (errorCode) {
    case 'POS_NOT_FOUND':
      lines.push(`Motivo: No se encontró el Punto de Venta ${posId} en ${company}.`);
      break;
    case 'COMPONENT_NOT_FOUND':
      lines.push(`Motivo: No se encontró el registro ${TARGET_COMPONENT} para el PDV ${posId}.`);
      break;
    case 'UNEXPECTED_URL':
      lines.push(`Motivo: ${error || 'La URL actual de Acceso no coincide con la esperada; no se realizó modificación.'}`);
      break;
    case 'LOGIN_FAILED':
    case 'SESSION_EXPIRED':
      lines.push(`Motivo: ${error || 'No fue posible iniciar o mantener la sesión en SuperFlex.'}`);
      break;
    case 'TRAY_UNAVAILABLE':
      lines.push('Motivo: El agente local (superflex-tray-icon / MAC) no está disponible para la empresa.');
      break;
    case 'SUPERFLEX_TIMEOUT':
      lines.push(
        `Motivo: ${error || 'Tiempo de espera agotado en SuperFlex. Verifique el estado actual en Recursos POS antes de reintentar.'}`
      );
      break;
    default:
      lines.push(`Motivo: ${error || 'Error inesperado ejecutando el cambio en Recursos POS.'}`);
      break;
  }
  return lines.join('\n');
}

function resolveAllowedRecord(stateRepo, phoneNumber) {
  if (typeof stateRepo.getAllowedNumber === 'function') {
    const rec = stateRepo.getAllowedNumber(phoneNumber);
    if (rec) return rec;
  }
  if (typeof stateRepo.getNumberLabel === 'function') {
    const label = stateRepo.getNumberLabel(phoneNumber);
    return { phone_number: phoneNumber, label };
  }
  return null;
}

/**
 * Procesa un mensaje WhatsApp para cambio Módem/Radio.
 *
 * @param {object} ctx
 * @param {string} ctx.messageId
 * @param {string} ctx.phoneNumber
 * @param {string} ctx.chatId
 * @param {string} ctx.rawMessage
 * @param {function(string):Promise<void>} [ctx.sendReply]
 * @param {object} [ctx.client]
 * @param {object} [ctx.stateRepo]
 * @returns {Promise<{type:string, text:string, requestId?:number, completionPromise?:Promise<object>}>}
 */
async function handleIncoming(ctx) {
  const {
    messageId,
    phoneNumber,
    rawMessage,
    sendReply = async () => {},
    client = superflexClient,
    stateRepo = repo,
  } = ctx;

  logger.info('Solicitud Recursos POS recibida', { messageId, phoneNumber });

  // 1) Idempotencia por message_id
  const existing = stateRepo.findPosResourceRequestByMessageId(messageId);
  if (existing) {
    logger.info('Mensaje duplicado de Recursos POS ignorado', {
      messageId,
      requestId: existing.id,
      status: existing.status,
    });
    if (existing.status === STATUS.SUCCESS) {
      return {
        type: 'duplicate-success',
        text: 'Este mensaje ya fue procesado anteriormente (cambio de Recursos POS duplicado).',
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

  // 2) Verificar número autorizado antes de ingresar a SuperFlex
  if (!stateRepo.isAllowedNumber(phoneNumber)) {
    logger.warn('Número no autorizado para Recursos POS', {
      messageId,
      phoneNumber,
    });
    return {
      type: 'unauthorized',
      text: '⚠️ No estás autorizado para usar este bot.',
    };
  }

  // 3) Validar etiqueta TI y empresa única (SERVIRED XOR MULTIRED) en allowed_numbers
  const allowedRecord = resolveAllowedRecord(stateRepo, phoneNumber);
  const tiAuth = validation.validateTiAuthorization(allowedRecord);
  if (!tiAuth.ok) {
    logger.warn('Solicitud Recursos POS rechazada por validación de etiqueta TI/empresa', {
      messageId,
      phoneNumber,
      label: tiAuth.label || null,
      reason: tiAuth.reason,
    });
    const requestId = stateRepo.createPosResourceRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: tiAuth.label || null,
      status: STATUS.FAILED,
      error_code: tiAuth.reason === 'ambiguous_company' ? 'AMBIGUOUS_COMPANY' : 'TI_AUTHORIZATION_REQUIRED',
      error_message: tiAuth.error,
      raw_message: rawMessage,
    });
    return {
      type: 'ti-unauthorized',
      text: buildTiUnauthorizedReply(tiAuth),
      requestId,
    };
  }

  // 4) Parsear y validar comando y Id del Punto de Venta
  const parsed = validation.parsePosResourceCommand(rawMessage);
  if (!parsed.ok) {
    logger.warn('Formato inválido en solicitud de Recursos POS', {
      messageId,
      phoneNumber,
      company: tiAuth.company,
      error: parsed.error,
    });
    const requestId = stateRepo.createPosResourceRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: tiAuth.label,
      company: tiAuth.company,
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

  const company = tiAuth.company;
  const { operation, posId } = parsed;
  const lockKey = `${company}:${posId}`;

  // 5) Evitar dos modificaciones simultáneas sobre el mismo Punto de Venta
  if (activePosKeys.has(lockKey)) {
    logger.warn('Solicitud concurrente rechazada para el mismo Punto de Venta', {
      messageId,
      company,
      posId,
      operation,
    });
    const requestId = stateRepo.createPosResourceRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: tiAuth.label,
      company,
      operation,
      pos_id: posId,
      status: STATUS.FAILED,
      error_code: 'CONCURRENT_POS_OPERATION',
      error_message: `Ya hay una modificación en curso para el PDV ${posId} en ${company}. Espere a que termine y verifique el resultado.`,
      raw_message: rawMessage,
    });
    return {
      type: 'concurrent-rejected',
      text: `⏳ Ya se está procesando una solicitud para el Punto de Venta ${posId} en ${company}. Espera a que finalice antes de enviar otra.`,
      requestId,
    };
  }

  activePosKeys.add(lockKey);

  // 6) Registrar solicitud PENDING y lanzar procesamiento serializado por empresa
  let requestId;
  try {
    requestId = stateRepo.createPosResourceRequest({
      message_id: messageId,
      phone_number: phoneNumber,
      contact_label: tiAuth.label,
      company,
      operation,
      pos_id: posId,
      component_name: validation.isOperatorOperation(operation)
        ? `${TARGET_COMPONENT} + ${SECONDARY_COMPONENT}`
        : TARGET_COMPONENT,
      status: STATUS.PENDING,
      raw_message: rawMessage,
    });
  } catch (err) {
    activePosKeys.delete(lockKey);
    throw err;
  }

  const completionPromise = (async () => {
    try {
      const mutex = getCompanyMutex(company);
      await mutex.runExclusive(async () => {
        stateRepo.updatePosResourceRequest(requestId, { status: STATUS.PROCESSING });

        const res = await client.changePosResource(company, {
          requestId,
          messageId,
          posId,
          operation,
        });

        if (res && res.ok) {
          stateRepo.updatePosResourceRequest(requestId, {
            component_name: res.componentName || TARGET_COMPONENT,
            previous_url: res.previousUrl || null,
            new_url: res.newUrl || null,
            first_save_status: res.firstSaveStatus || null,
            confirm_save_status: res.confirmSaveStatus || null,
            already_configured: Boolean(res.alreadyConfigured),
            status: STATUS.SUCCESS,
            error_code: null,
            error_message: null,
          });
          await sendReply(
            buildSuccessReply({
              company,
              posId,
              operation,
              previousUrl: res.previousUrl,
              newUrl: res.newUrl,
              alreadyConfigured: Boolean(res.alreadyConfigured),
            })
          ).catch((e) =>
            logger.error('Error enviando respuesta exitosa de Recursos POS por WhatsApp', {
              requestId,
              error: e.message,
            })
          );
          return;
        }

        const errorCode = (res && res.errorCode) || 'UNEXPECTED';
        const errorMessage = (res && res.error) || 'Error desconocido al actualizar Recursos POS.';
        stateRepo.updatePosResourceRequest(requestId, {
          component_name: (res && res.componentName) || TARGET_COMPONENT,
          previous_url: (res && res.previousUrl) || null,
          new_url: (res && res.newUrl) || null,
          first_save_status: (res && res.firstSaveStatus) || null,
          confirm_save_status: (res && res.confirmSaveStatus) || null,
          status: STATUS.FAILED,
          error_code: errorCode,
          error_message: errorMessage,
        });

        await sendReply(
          buildFailureReply({
            company,
            posId,
            operation,
            errorCode,
            error: errorMessage,
            previousUrl: res && res.previousUrl,
          })
        ).catch((e) =>
          logger.error('Error enviando fallo de Recursos POS por WhatsApp', {
            requestId,
            error: e.message,
          })
        );
      });
    } catch (err) {
      logger.error('Fallo inesperado procesando solicitud de Recursos POS', {
        requestId,
        company,
        posId,
        operation,
        error: err.message,
      });
      stateRepo.updatePosResourceRequest(requestId, {
        status: STATUS.FAILED,
        error_code: 'UNEXPECTED',
        error_message: err.message,
      });
      await sendReply(
        buildFailureReply({
          company,
          posId,
          operation,
          errorCode: 'UNEXPECTED',
          error: err.message,
        })
      ).catch(() => {});
    } finally {
      activePosKeys.delete(lockKey);
    }
    return stateRepo.findPosResourceRequestByMessageId(messageId) || { id: requestId };
  })();

  return {
    type: 'processing',
    text: buildProcessingReply({ company, operation, posId }),
    requestId,
    completionPromise,
  };
}

module.exports = {
  STATUS,
  handleIncoming,
  buildProcessingReply,
  buildFormatErrorReply,
  buildTiUnauthorizedReply,
  buildSuccessReply,
  buildFailureReply,
  _activePosKeys: activePosKeys,
};

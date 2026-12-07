'use strict';

const crypto = require('node:crypto');
const { Mutex } = require('async-mutex');
const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('paperAlertService');
const superflexMutex = require('./superflexMutex');

/**
 * Servicio de alertas automáticas de inventario de papelería por WhatsApp.
 *
 * - Monitorea disponibilidad confirmada en SuperFlex por empresa (SERVIRED / MULTIRED).
 * - Envía alerta de próximo agotamiento (<= 20 rollos) una sola vez por ciclo.
 * - Envía alerta de agotamiento total (0 rollos) una sola vez por ciclo.
 * - Si cae directo a 0 sin haber enviado alerta previa de <= 20, envía solo EXHAUSTED.
 * - Si el inventario supera el umbral (> 20), restablece el estado para el siguiente ciclo.
 * - Envía a los encargados en orden estricto y secuencial usando un mutex global,
 *   respetando el retardo configurable entre cada mensaje y reintentando solo fallidos.
 */

const ALERT_TYPES = {
  LOW_INVENTORY: 'LOW_INVENTORY',
  EXHAUSTED: 'EXHAUSTED',
};

const LOG_STATUS = {
  PENDING: 'PENDING',
  SENT: 'SENT',
  FAILED: 'FAILED',
};

const stateMutex = new Mutex();
const deliveryMutex = new Mutex();

function sleepMs(ms) {
  const wait = Number(ms) || 0;
  if (wait <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

function normalizeRecipientPhone(phone, countryCode = '57') {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 10 && countryCode) {
    return `${countryCode}${digits}`;
  }
  return digits;
}

function buildLowInventoryMessage(company, availableRolls) {
  const rolls = Math.max(0, Math.floor(Number(availableRolls) || 0));
  const unitWord = rolls === 1 ? 'rollo disponible' : 'rollos disponibles';
  return [
    '⚠️ ALERTA DE PAPELERÍA PRÓXIMA A AGOTARSE',
    '',
    `La papelería de ${company} está próxima a agotarse.`,
    '',
    `Actualmente quedan ${rolls} ${unitWord}.`,
    '',
    'Se recomienda gestionar oportunamente una nueva asignación de papelería para evitar que se agote el inventario.',
  ].join('\n');
}

function buildExhaustedMessage(company) {
  return [
    '🚨 ALERTA: PAPELERÍA AGOTADA',
    '',
    `La papelería de ${company} se ha agotado completamente.`,
    '',
    'Actualmente no hay rollos disponibles para realizar nuevas asignaciones.',
    '',
    'Se requiere gestionar el abastecimiento de papelería lo antes posible.',
  ].join('\n');
}

function resolveOptions(overrides = {}) {
  const cfg = (config.superflex && config.superflex.paperAlerts) || {};
  const rawRecipients =
    overrides.recipients !== undefined
      ? overrides.recipients
      : cfg.recipients || ['3174420518', '3183663283', '3102422464'];
  const countryCode =
    overrides.countryCode !== undefined
      ? overrides.countryCode
      : cfg.countryCode || '57';

  const recipients = (Array.isArray(rawRecipients) ? rawRecipients : [])
    .map((p) => normalizeRecipientPhone(p, countryCode))
    .filter(Boolean);

  return {
    enabled: overrides.enabled !== undefined ? Boolean(overrides.enabled) : cfg.enabled !== false,
    recipients,
    countryCode,
    lowThresholdRolls:
      overrides.lowThresholdRolls !== undefined
        ? Number(overrides.lowThresholdRolls)
        : Number(cfg.lowThresholdRolls ?? 20),
    sendDelayMs:
      overrides.sendDelayMs !== undefined
        ? Number(overrides.sendDelayMs)
        : Number(cfg.sendDelayMs ?? 5000),
    maxRetries:
      overrides.maxRetries !== undefined
        ? Number(overrides.maxRetries)
        : Number(cfg.maxRetries ?? 3),
    retryDelayMs:
      overrides.retryDelayMs !== undefined
        ? Number(overrides.retryDelayMs)
        : Number(cfg.retryDelayMs ?? 10000),
    sleep: typeof overrides.sleep === 'function' ? overrides.sleep : sleepMs,
  };
}

/**
 * Envía los registros PENDING/FAILED de una alerta en estricto orden secuencial
 * esperando `sendDelayMs` entre mensajes y reintentando solo destinatarios fallidos.
 */
async function dispatchAlertEvent({
  alertEventId,
  company,
  alertType,
  sendToPhone,
  opts,
}) {
  const send =
    typeof sendToPhone === 'function'
      ? sendToPhone
      : async () => {
          throw new Error('Canal de envío WhatsApp no disponible');
        };

  let sentAnyInRun = false;

  // 1) Pasada inicial sobre los destinatarios creados en orden 1..N
  const initialRows = repo.listPaperAlertLogsByEvent(alertEventId);
  for (let i = 0; i < initialRows.length; i += 1) {
    const row = initialRows[i];
    if (row.status === LOG_STATUS.SENT) continue;

    if (sentAnyInRun && opts.sendDelayMs > 0) {
      await opts.sleep(opts.sendDelayMs);
    }
    sentAnyInRun = true;

    const attempts = (row.attempts || 0) + 1;
    try {
      await send(row.recipient_phone, row.message_text);
      repo.updatePaperAlertLog(row.id, {
        status: LOG_STATUS.SENT,
        attempts,
        error_message: null,
        sent_at: new Date().toISOString(),
      });
      logger.info('Alerta de inventario enviada', {
        alertEventId,
        company,
        alertType,
        recipient: row.recipient_phone,
        order: row.recipient_order,
        attempts,
      });
    } catch (err) {
      const msg = (err && err.message) || String(err);
      repo.updatePaperAlertLog(row.id, {
        status: LOG_STATUS.FAILED,
        attempts,
        error_message: msg,
      });
      logger.warn('Error enviando alerta de inventario', {
        alertEventId,
        company,
        alertType,
        recipient: row.recipient_phone,
        order: row.recipient_order,
        attempts,
        error: msg,
      });
    }
  }

  // 2) Reintentos controlados solo para los destinatarios que quedaron FAILED
  const maxAttempts = Math.max(1, opts.maxRetries || 1);
  while (true) {
    const pendingRetries = repo
      .listPaperAlertLogsByEvent(alertEventId)
      .filter((r) => r.status === LOG_STATUS.FAILED && (r.attempts || 0) < maxAttempts);

    if (pendingRetries.length === 0) break;

    if (opts.retryDelayMs > 0) {
      await opts.sleep(opts.retryDelayMs);
    }

    for (const row of pendingRetries) {
      if (sentAnyInRun && opts.sendDelayMs > 0) {
        await opts.sleep(opts.sendDelayMs);
      }
      sentAnyInRun = true;

      const attempts = (row.attempts || 0) + 1;
      try {
        await send(row.recipient_phone, row.message_text);
        repo.updatePaperAlertLog(row.id, {
          status: LOG_STATUS.SENT,
          attempts,
          error_message: null,
          sent_at: new Date().toISOString(),
        });
        logger.info('Reintento exitoso de alerta de inventario', {
          alertEventId,
          company,
          alertType,
          recipient: row.recipient_phone,
          order: row.recipient_order,
          attempts,
        });
      } catch (err) {
        const msg = (err && err.message) || String(err);
        repo.updatePaperAlertLog(row.id, {
          status: LOG_STATUS.FAILED,
          attempts,
          error_message: msg,
        });
        logger.warn('Reintento fallido de alerta de inventario', {
          alertEventId,
          company,
          alertType,
          recipient: row.recipient_phone,
          order: row.recipient_order,
          attempts,
          error: msg,
        });
      }
    }
  }

  const finalRows = repo.listPaperAlertLogsByEvent(alertEventId);
  const sentCount = finalRows.filter((r) => r.status === LOG_STATUS.SENT).length;
  return { sentCount, totalCount: finalRows.length };
}

/**
 * Evalúa la disponibilidad confirmada de papelería de una empresa y genera una
 * alerta secuencial a los encargados si cambió el umbral y no se ha notificado.
 */
async function evaluateAndNotify({
  company,
  availableRolls,
  confirmed = false,
  sendToPhone,
  options = {},
}) {
  const opts = resolveOptions(options);
  const compKey = String(company || '').trim().toUpperCase();
  const rollsNum = Number(availableRolls);

  if (
    !opts.enabled ||
    !compKey ||
    confirmed !== true ||
    availableRolls === null ||
    availableRolls === undefined ||
    !Number.isFinite(rollsNum)
  ) {
    return { action: 'ignored', sent: false };
  }

  const rolls = Math.max(0, Math.floor(rollsNum));

  const decision = await stateMutex.runExclusive(async () => {
    const existing = repo.getPaperAlertState(compKey) || {
      company: compKey,
      low_alert_sent: 0,
      exhausted_alert_sent: 0,
    };
    const nowIso = new Date().toISOString();

    if (rolls > opts.lowThresholdRolls) {
      const hadAlerts = Boolean(existing.low_alert_sent || existing.exhausted_alert_sent);
      repo.upsertPaperAlertState(compKey, {
        last_available_rolls: rolls,
        low_alert_sent: 0,
        exhausted_alert_sent: 0,
        last_checked_at: nowIso,
      });
      if (hadAlerts) {
        logger.info('Inventario recuperado; estado de alertas restablecido', {
          company: compKey,
          availableRolls: rolls,
        });
      }
      return { action: hadAlerts ? 'recovered' : 'normal', alertType: null };
    }

    if (rolls <= 0) {
      if (existing.exhausted_alert_sent === 1) {
        repo.upsertPaperAlertState(compKey, {
          last_available_rolls: 0,
          last_checked_at: nowIso,
        });
        return {
          action: 'duplicate_suppressed',
          alertType: ALERT_TYPES.EXHAUSTED,
        };
      }
      if (opts.recipients.length === 0) {
        repo.upsertPaperAlertState(compKey, {
          last_available_rolls: 0,
          last_checked_at: nowIso,
        });
        return {
          action: 'no_recipients',
          alertType: ALERT_TYPES.EXHAUSTED,
        };
      }
      // Si cayó directo a 0 sin haber enviado alerta previa de <= 20, marca ambas
      // para evitar enviar dos alertas consecutivas por el mismo evento.
      repo.upsertPaperAlertState(compKey, {
        last_available_rolls: 0,
        low_alert_sent: 1,
        exhausted_alert_sent: 1,
        exhausted_alert_sent_at: nowIso,
        last_checked_at: nowIso,
      });
      return {
        action: 'send',
        alertType: ALERT_TYPES.EXHAUSTED,
      };
    }

    // 0 < rolls <= lowThresholdRolls
    if (existing.low_alert_sent === 1 && existing.exhausted_alert_sent !== 1) {
      repo.upsertPaperAlertState(compKey, {
        last_available_rolls: rolls,
        exhausted_alert_sent: 0,
        last_checked_at: nowIso,
      });
      return {
        action: 'duplicate_suppressed',
        alertType: ALERT_TYPES.LOW_INVENTORY,
      };
    }

    if (opts.recipients.length === 0) {
      repo.upsertPaperAlertState(compKey, {
        last_available_rolls: rolls,
        last_checked_at: nowIso,
      });
      return {
        action: 'no_recipients',
        alertType: ALERT_TYPES.LOW_INVENTORY,
      };
    }

    repo.upsertPaperAlertState(compKey, {
      last_available_rolls: rolls,
      low_alert_sent: 1,
      exhausted_alert_sent: 0,
      low_alert_sent_at: nowIso,
      last_checked_at: nowIso,
    });
    return {
      action: 'send',
      alertType: ALERT_TYPES.LOW_INVENTORY,
    };
  });

  if (decision.action !== 'send') {
    return {
      action: decision.action,
      alertType: decision.alertType,
      availableRolls: rolls,
      sent: false,
    };
  }

  const messageText =
    decision.alertType === ALERT_TYPES.EXHAUSTED
      ? buildExhaustedMessage(compKey)
      : buildLowInventoryMessage(compKey, rolls);

  const alertEventId = `${compKey}-${decision.alertType}-${Date.now()}-${crypto
    .randomBytes(3)
    .toString('hex')}`;

  opts.recipients.forEach((recipientPhone, idx) => {
    repo.createPaperAlertLog({
      alert_event_id: alertEventId,
      company: compKey,
      alert_type: decision.alertType,
      available_rolls: rolls,
      recipient_phone: recipientPhone,
      recipient_order: idx + 1,
      status: LOG_STATUS.PENDING,
      attempts: 0,
      message_text: messageText,
    });
  });

  const deliveryPromise = superflexMutex.track(
    deliveryMutex.runExclusive(async () => {
      const dispatchRes = await dispatchAlertEvent({
        alertEventId,
        company: compKey,
        alertType: decision.alertType,
        sendToPhone,
        opts,
      });
      if (dispatchRes && dispatchRes.sentCount === 0) {
        await stateMutex.runExclusive(async () => {
          if (decision.alertType === ALERT_TYPES.EXHAUSTED) {
            repo.upsertPaperAlertState(compKey, {
              exhausted_alert_sent: 0,
              exhausted_alert_sent_at: null,
            });
          } else {
            repo.upsertPaperAlertState(compKey, {
              low_alert_sent: 0,
              low_alert_sent_at: null,
            });
          }
        });
        logger.warn(
          'Ningún destinatario recibió la alerta de inventario; estado revertido para permitir reintento',
          { alertEventId, company: compKey, alertType: decision.alertType }
        );
      }
      return dispatchRes;
    })
  );

  deliveryPromise.catch((err) => {
    logger.error('Error inesperado en cola secuencial de alertas', {
      alertEventId,
      company: compKey,
      error: err.message,
    });
  });

  return {
    action: 'alert_queued',
    alertType: decision.alertType,
    alertEventId,
    availableRolls: rolls,
    sent: true,
    deliveryPromise,
  };
}

module.exports = {
  ALERT_TYPES,
  LOG_STATUS,
  normalizeRecipientPhone,
  buildLowInventoryMessage,
  buildExhaustedMessage,
  evaluateAndNotify,
};

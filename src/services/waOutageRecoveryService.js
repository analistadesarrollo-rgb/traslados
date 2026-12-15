'use strict';

const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('waOutageRecovery');

/**
 * Detección y recuperación automática de mensajes de WhatsApp no atendidos
 * cuando el servidor o el cliente de WhatsApp estuvo fuera de funcionamiento.
 *
 * Estrategia:
 *  1. Mientras WhatsApp está conectado, un heartbeat guarda `wa_last_online_at`
 *     en SQLite (`app_settings`). Al desconectarse limpiamente también se guarda.
 *  2. Cuando WhatsApp vuelve a emitir `ready`, se espera `syncDelayMs` para que
 *     WhatsApp Web sincronice los chats y el bot responda cualquier mensaje en vivo.
 *  3. Se consultan los chats individuales (DM) con actividad en la ventana de caída
 *     y se verifica vía `chat.fetchMessages` si el último mensaje entrante quedó sin
 *     ninguna respuesta posterior (`fromMe: true`).
 *  4. Cada contacto afectado se persiste primero en `wa_outage_notifications`
 *     (`UNIQUE(outage_id, chat_id)` + deduplicación por `last_unattended_msg_id`),
 *     y luego se envía una única notificación controlada con pausa entre envíos.
 */

let heartbeatTimer = null;
let syncTimer = null;
let processing = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getCfg(override = {}) {
  const base = (config.whatsapp && config.whatsapp.outageRecovery) || {};
  return {
    enabled: base.enabled !== false,
    minDowntimeMs: base.minDowntimeMs ?? 60 * 1000,
    maxLookbackMs: base.maxLookbackMs ?? 24 * 60 * 60 * 1000,
    syncDelayMs: base.syncDelayMs ?? 12 * 1000,
    sendDelayMs: base.sendDelayMs ?? 2500,
    heartbeatIntervalMs: base.heartbeatIntervalMs ?? 30 * 1000,
    maxAttempts: base.maxAttempts ?? 3,
    message:
      base.message ||
      '¡Hola! Te ofrecemos disculpas por los inconvenientes presentados. Queremos informarte que nuestro servicio de atención por WhatsApp ya se encuentra disponible nuevamente. Gracias por tu comprensión.',
    ...override,
  };
}

function getChatId(chat) {
  if (!chat) return '';
  if (chat.id && typeof chat.id === 'object' && chat.id._serialized) {
    return String(chat.id._serialized).trim();
  }
  if (typeof chat.id === 'string') return chat.id.trim();
  return '';
}

function isDirectUserChat(chat) {
  if (!chat || chat.isGroup) return false;
  const chatId = getChatId(chat);
  if (!chatId) return false;
  if (
    chatId === 'status@broadcast' ||
    chatId.includes('@g.us') ||
    chatId.includes('@broadcast') ||
    chatId.includes('@newsletter')
  ) {
    return false;
  }
  return true;
}

function extractPhoneDigits(chatId) {
  const raw = String(chatId || '').split('@')[0] || '';
  const digits = raw.replace(/[^0-9]/g, '');
  return digits.length >= 6 ? digits : null;
}

function extractMessageId(msg) {
  if (!msg) return null;
  if (msg.id && typeof msg.id === 'object') {
    if (msg.id._serialized) return String(msg.id._serialized);
    if (msg.id.id) return String(msg.id.id);
  }
  if (typeof msg.id === 'string' && msg.id) return msg.id;
  return `${msg.timestamp || 0}-${msg.from || ''}`;
}

function startHeartbeat({ stateRepo = repo, intervalMs } = {}) {
  stopHeartbeat({ recordTimestamp: false });
  const cfg = getCfg();
  const every = Math.max(10_000, Number(intervalMs || cfg.heartbeatIntervalMs || 30_000));

  const beat = () => {
    try {
      stateRepo.setWaLastOnlineAt(Date.now());
    } catch (err) {
      logger.warn('No se pudo actualizar heartbeat de WhatsApp', { error: err.message });
    }
  };

  beat();
  heartbeatTimer = setInterval(beat, every);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function stopHeartbeat({ stateRepo = repo, recordTimestamp = true } = {}) {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (recordTimestamp) {
    try {
      stateRepo.setWaLastOnlineAt(Date.now());
    } catch (_) {
      /* ignore si BD cerrada durante shutdown */
    }
  }
}

/**
 * Escanea los chats individuales con actividad durante la interrupción y encola
 * de forma persistente únicamente los contactos que quedaron sin respuesta.
 */
async function scanAndEnqueueUnattendedChats({
  waClient,
  lastOnlineMs,
  recoveredMs = Date.now(),
  stateRepo = repo,
  cfg: cfgOverride = {},
} = {}) {
  const cfg = getCfg(cfgOverride);
  if (!cfg.enabled) {
    return { skipped: true, reason: 'disabled', enqueued: 0 };
  }
  if (!waClient || typeof waClient.getChats !== 'function') {
    return { skipped: true, reason: 'no_client', enqueued: 0 };
  }
  if (!lastOnlineMs || !Number.isFinite(lastOnlineMs)) {
    stateRepo.setWaLastOnlineAt(recoveredMs);
    logger.info('Línea base inicial de conectividad WhatsApp registrada; omitiendo escaneo histórico');
    return { skipped: true, reason: 'initial_baseline', enqueued: 0 };
  }

  const downtimeMs = recoveredMs - lastOnlineMs;
  if (downtimeMs < cfg.minDowntimeMs) {
    return { skipped: true, reason: 'short_downtime', downtimeMs, enqueued: 0 };
  }

  const effectiveStartMs = Math.max(lastOnlineMs, recoveredMs - cfg.maxLookbackMs);
  const windowStartSec = Math.floor(effectiveStartMs / 1000) - 5;
  const windowEndSec = Math.ceil(recoveredMs / 1000) + 5;
  const outageId = `outage-${Math.floor(effectiveStartMs / 1000)}-${Math.floor(recoveredMs / 1000)}`;

  let chats = [];
  try {
    chats = (await waClient.getChats()) || [];
  } catch (err) {
    logger.error('Error consultando chats de WhatsApp tras reconexión', {
      error: err.message,
    });
    return { skipped: true, reason: 'get_chats_failed', error: err.message, enqueued: 0 };
  }

  let scanned = 0;
  let enqueued = 0;

  for (const chat of chats) {
    if (!isDirectUserChat(chat)) continue;

    // Pre-filtro rápido por timestamp del chat o contador de no leídos
    const chatTs = Number(chat.timestamp || (chat.lastMessage && chat.lastMessage.timestamp) || 0);
    const hasUnread = Number(chat.unreadCount || 0) > 0;
    if (chatTs > 0 && chatTs < windowStartSec && !hasUnread) {
      continue;
    }

    scanned += 1;
    let messages = [];
    try {
      if (typeof chat.fetchMessages === 'function') {
        messages = (await chat.fetchMessages({ limit: 15 })) || [];
      } else if (chat.lastMessage) {
        messages = [chat.lastMessage];
      }
    } catch (err) {
      logger.warn('No se pudieron leer mensajes de un chat durante recuperación', {
        chatId: getChatId(chat),
        error: err.message,
      });
      continue;
    }

    if (!messages.length) continue;

    // Orden cronológico ascendente
    const ordered = [...messages].sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0));

    let lastIncomingIdx = -1;
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const m = ordered[i];
      if (!m || m.fromMe) continue;
      const ts = Number(m.timestamp || 0);
      if (ts >= windowStartSec && ts <= windowEndSec) {
        lastIncomingIdx = i;
        break;
      }
    }
    if (lastIncomingIdx < 0) continue;

    const lastIncoming = ordered[lastIncomingIdx];
    const lastIncomingTs = Number(lastIncoming.timestamp || 0);

    // Si existe cualquier respuesta nuestra (automática o manual) posterior al último mensaje entrante, ya fue atendido
    const hasReplyAfter = ordered.some((m, idx) => {
      if (!m || !m.fromMe) return false;
      if (idx > lastIncomingIdx) return true;
      return Number(m.timestamp || 0) >= lastIncomingTs;
    });
    if (hasReplyAfter) continue;

    const chatId = getChatId(chat);
    const msgId = extractMessageId(lastIncoming);
    const insertedId = stateRepo.enqueueWaOutageNotification({
      outage_id: outageId,
      chat_id: chatId,
      phone_number: extractPhoneDigits(chatId),
      last_unattended_msg_id: msgId,
      last_unattended_at: lastIncomingTs * 1000,
    });
    if (insertedId) {
      enqueued += 1;
    }
  }

  logger.info('Escaneo de mensajes WhatsApp no atendidos completado', {
    outageId,
    downtimeMs,
    scannedChats: scanned,
    enqueuedContacts: enqueued,
  });

  return {
    skipped: false,
    outageId,
    downtimeMs,
    scanned,
    enqueued,
  };
}

/**
 * Envía la notificación de recuperación a cada contacto pendiente en SQLite.
 * Soporta reinicios intermedios sin duplicar notificaciones ya enviadas.
 */
async function processPendingNotifications({
  waClient,
  stateRepo = repo,
  cfg: cfgOverride = {},
  isConnected = () => true,
} = {}) {
  const cfg = getCfg(cfgOverride);
  if (!cfg.enabled) return { skipped: true, reason: 'disabled', sent: 0, failed: 0 };
  if (!waClient || typeof waClient.sendMessage !== 'function') {
    return { skipped: true, reason: 'no_client', sent: 0, failed: 0 };
  }
  if (processing) {
    return { skipped: true, reason: 'in_flight', sent: 0, failed: 0 };
  }

  processing = true;
  let sent = 0;
  let failed = 0;

  try {
    const pending = stateRepo.listPendingWaOutageNotifications(cfg.maxAttempts);
    if (!pending.length) {
      return { skipped: false, sent: 0, failed: 0, total: 0 };
    }

    logger.info('Enviando notificaciones de recuperación de servicio WhatsApp', {
      pendingCount: pending.length,
    });

    for (let i = 0; i < pending.length; i += 1) {
      const row = pending[i];
      if (!isConnected()) {
        logger.warn('Conexión WhatsApp perdida durante envío de notificaciones; se retomará al reconectar', {
          sentSoFar: sent,
          remaining: pending.length - i,
        });
        break;
      }

      try {
        await waClient.sendMessage(row.chat_id, cfg.message);
        stateRepo.markWaOutageNotificationSent(row.id);
        sent += 1;
        logger.info('Notificación de recuperación enviada', {
          id: row.id,
          outageId: row.outage_id,
          chatId: row.chat_id,
        });
      } catch (err) {
        stateRepo.markWaOutageNotificationFailed(row.id, err.message);
        failed += 1;
        logger.error('Error enviando notificación de recuperación WhatsApp', {
          id: row.id,
          outageId: row.outage_id,
          chatId: row.chat_id,
          error: err.message,
        });
      }

      if (i < pending.length - 1 && cfg.sendDelayMs > 0) {
        await sleep(cfg.sendDelayMs);
      }
    }

    return { skipped: false, sent, failed, total: pending.length };
  } finally {
    processing = false;
  }
}

/**
 * Hook invocado cuando WhatsApp emite `ready`.
 */
function onWhatsAppReady(waClient, { isConnected = () => true, stateRepo = repo, cfg: cfgOverride = {} } = {}) {
  const cfg = getCfg(cfgOverride);
  if (!cfg.enabled) return;

  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  const recoveredMs = Date.now();
  let lastOnlineMs = null;
  try {
    lastOnlineMs = stateRepo.getWaLastOnlineAt();
  } catch (err) {
    logger.warn('No se pudo leer wa_last_online_at', { error: err.message });
  }

  // Iniciar heartbeat (actualiza wa_last_online_at para futuras caídas)
  startHeartbeat({ stateRepo, intervalMs: cfg.heartbeatIntervalMs });

  const runRecovery = async () => {
    syncTimer = null;
    if (!isConnected()) return;
    await scanAndEnqueueUnattendedChats({
      waClient,
      lastOnlineMs,
      recoveredMs,
      stateRepo,
      cfg,
    });
    if (!isConnected()) return;
    await processPendingNotifications({
      waClient,
      stateRepo,
      cfg,
      isConnected,
    });
  };

  syncTimer = setTimeout(() => {
    runRecovery().catch((err) => {
      logger.error('Error inesperado en recuperación de mensajes WhatsApp', {
        error: err.message,
      });
    });
  }, Math.max(0, Number(cfg.syncDelayMs || 0)));
  if (syncTimer.unref) syncTimer.unref();
}

/**
 * Hook invocado en `disconnected` o apagado limpio (`stopWhatsApp`).
 */
function onWhatsAppDisconnected({ stateRepo = repo } = {}) {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  stopHeartbeat({ stateRepo, recordTimestamp: true });
}

module.exports = {
  isDirectUserChat,
  scanAndEnqueueUnattendedChats,
  processPendingNotifications,
  onWhatsAppReady,
  onWhatsAppDisconnected,
  startHeartbeat,
  stopHeartbeat,
};

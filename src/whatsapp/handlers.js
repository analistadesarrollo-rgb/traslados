'use strict';

const transferService = require('../services/transferService');
const papeleriaValidation = require('../services/papeleriaValidation');
const papeleriaService = require('../services/papeleriaService');
const passwordResetValidation = require('../services/passwordResetValidation');
const passwordResetService = require('../services/passwordResetService');
const posResourceValidation = require('../services/posResourceValidation');
const posResourceService = require('../services/posResourceService');
const logger = require('../logger').child('whatsapp.handler');
const repo = require('../database/repository');
const { getCurrentClient } = require('./client');

/**
 * Manejador de mensajes entrantes de WhatsApp.
 *
 * - Ignora mensajes propios (echo) y de grupos (por defecto solo DM).
 * - Deriva un messageId único a partir del id nativo del mensaje
 *   (idempotencia: el mismo mensaje no se procesa dos veces).
 * - Delega en transferService.handleMessage.
 */

function sanitizePhone(phone) {
  // Remover espacios, guiones, '+', '@c.us'
  return String(phone || '').replace(/[^0-9]/g, '');
}

/**
 * Resuelve el número de teléfono real del remitente.
 *
 * WhatsApp multi-dispositivo a veces identifica al chat con un "@lid" (id
 * interno) en vez del número real. Esta función intenta múltiples fuentes:
 *  1. contact.pushName + contact.number si parece número real (>=8 dígitos)
 *  2. msg.from si tiene formato number@c.us (no @lid)
 *  3. Fallback: cualquier cosa que tenga >=8 dígitos
 */
async function resolvePhoneNumber(msg, contact = null) {
  const candidates = [];
  const pushCandidate = (raw) => {
    if (!raw) return;
    const str = String(raw);
    const digits = sanitizePhone(str);
    if (digits.length < 6) return;
    candidates.push({ raw: str, digits, isLid: str.includes('@lid') });
  };

  if (contact) {
    pushCandidate(contact.number);
    if (contact.id && contact.id._serialized) {
      pushCandidate(contact.id._serialized);
    }
  }
  pushCandidate(msg.from);

  // 1) Priorizar cualquier candidato (teléfono real o LID) autorizado en BD/env
  for (const c of candidates) {
    try {
      if (repo.isAllowedNumber(c.digits)) {
        return c.digits;
      }
    } catch (_) {
      /* ignore si BD aún no lista en tests aislados */
    }
  }

  // 2) Preferir candidato real no-@lid con >=8 dígitos
  const nonLid = candidates.find((c) => !c.isLid && c.digits.length >= 8);
  if (nonLid) return nonLid.digits;

  // 3) Fallback (incluyendo LID)
  const fallback = candidates[0] ? candidates[0].digits : sanitizePhone(msg.from || '');
  logger.warn('No se pudo resolver número real del remitente, usando fallback', {
    from: msg.from,
    fallback,
    isLid: String(msg.from || '').includes('@lid'),
  });
  return fallback;
}

async function handleIncomingMessage(msg, waClient, state) {
  // Ignorar mensajes vacíos, propios o no textuales
  if (!msg || msg.fromMe) return;
  if (!msg.body || typeof msg.body !== 'string') return;
  if (msg.type && msg.type !== 'chat') return;

  const chatId = String(msg.from || '');
  if (
    !chatId ||
    chatId === 'status@broadcast' ||
    chatId.includes('@g.us') ||
    chatId.includes('@broadcast') ||
    chatId.includes('@newsletter')
  ) {
    return;
  }

  const messageId = buildMessageId(msg);
  let contact = null;
  try {
    if (typeof msg.getContact === 'function') {
      contact = await msg.getContact();
    }
  } catch (_) {
    contact = null;
  }

  const phoneNumber = await resolvePhoneNumber(msg, contact);
  logger.info('Contacto resuelto', {
    messageId,
    phoneNumber,
    chatId,
    contactNumber: contact ? contact.number : null,
    contactId: contact && contact.id ? contact.id._serialized : null,
    pushName: contact ? contact.pushname || contact.pushName : null,
    contactName: contact ? contact.name || null : null,
    isLid: String(phoneNumber).includes('@lid') || chatId.includes('@lid'),
  });

  const getActiveClient = () => {
    const cur = typeof getCurrentClient === 'function' ? getCurrentClient() : null;
    return cur || waClient;
  };

  // Rechazar remitentes no autorizados antes de parsear o escribir en BD
  let allowed = true;
  try {
    allowed = repo.isAllowedNumber(phoneNumber);
  } catch (_) {
    allowed = true;
  }
  if (!allowed) {
    logger.warn('Mensaje rechazado de número no autorizado', { messageId, phoneNumber, chatId });
    try {
      const cli = getActiveClient();
      if (cli) await cli.sendMessage(chatId, '⚠️ No estás autorizado para usar este bot.');
    } catch (err) {
      logger.error('No se pudo enviar aviso de no autorizado', {
        messageId,
        error: err.message,
      });
    }
    return;
  }

  // Nueva ruta: asignación automática de papelería en SuperFlex
  if (papeleriaValidation.isPapeleriaCommand(msg.body)) {
    const contactInfo = {
      contactName: contact ? contact.name || '' : '',
      shortName: contact ? contact.shortName || '' : '',
      pushName: contact ? contact.pushname || contact.pushName || '' : '',
    };
    const papResult = await papeleriaService.handleIncoming({
      messageId,
      phoneNumber,
      chatId,
      rawMessage: msg.body,
      contactInfo,
      sendReply: async (replyText) => {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, replyText);
      },
      sendToPhone: async (targetPhone, alertText) => {
        const cli = getActiveClient();
        if (!cli) return;
        const digits = String(targetPhone || '').replace(/[^0-9]/g, '');
        let targetChatId = `${digits}@c.us`;
        if (typeof cli.getNumberId === 'function') {
          const numberId = await cli.getNumberId(digits).catch(() => null);
          if (numberId && numberId._serialized) {
            targetChatId = numberId._serialized;
          }
        }
        await cli.sendMessage(targetChatId, alertText);
      },
    });
    if (papResult && papResult.text) {
      try {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, papResult.text);
        logger.info('Respuesta inmediata de papelería enviada', {
          messageId,
          type: papResult.type,
        });
      } catch (err) {
        logger.error('No se pudo enviar la respuesta inmediata de papelería', {
          messageId,
          error: err.message,
        });
      }
    }
    return;
  }

  // Ruta: restablecimiento automático de contraseñas en SuperFlex Security
  if (passwordResetValidation.isPasswordResetCommand(msg.body)) {
    const contactInfo = {
      contactName: contact ? contact.name || '' : '',
      shortName: contact ? contact.shortName || '' : '',
      pushName: contact ? contact.pushname || contact.pushName || '' : '',
    };
    const resetResult = await passwordResetService.handleIncoming({
      messageId,
      phoneNumber,
      chatId,
      rawMessage: msg.body,
      contactInfo,
      sendReply: async (replyText) => {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, replyText);
      },
    });
    if (resetResult && resetResult.text) {
      try {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, resetResult.text);
        logger.info('Respuesta inmediata de restablecimiento enviada', {
          messageId,
          type: resetResult.type,
        });
      } catch (err) {
        logger.error('No se pudo enviar la respuesta inmediata de restablecimiento', {
          messageId,
          error: err.message,
        });
      }
    }
    return;
  }

  // Ruta: cambio Módem / Radio en Recursos POS de SuperFlex (solo etiquetas con TI)
  if (posResourceValidation.isPosResourceCommand(msg.body)) {
    const posResult = await posResourceService.handleIncoming({
      messageId,
      phoneNumber,
      chatId,
      rawMessage: msg.body,
      sendReply: async (replyText) => {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, replyText);
      },
    });
    if (posResult && posResult.text) {
      try {
        const cli = getActiveClient();
        if (cli) await cli.sendMessage(chatId, posResult.text);
        logger.info('Respuesta inmediata de Recursos POS enviada', {
          messageId,
          type: posResult.type,
        });
      } catch (err) {
        logger.error('No se pudo enviar la respuesta inmediata de Recursos POS', {
          messageId,
          error: err.message,
        });
      }
    }
    return;
  }

  // Respuesta inmediata (traslados BusinessNET - sin cambios)
  const result = await transferService.handleMessage({
    messageId,
    phoneNumber,
    chatId,
    rawMessage: msg.body,
  });

  // Enviar la respuesta inmediata
  if (result && result.text) {
    try {
      const cli = getActiveClient();
      if (cli) await cli.sendMessage(chatId, result.text);
      logger.info('Respuesta inmediata enviada', { messageId, type: result.type });
    } catch (err) {
      logger.error('No se pudo enviar la respuesta inmediata', {
        messageId,
        error: err.message,
      });
    }
  }
}

/**
 * Construye un identificador único del mensaje.
 * whatsapp-web.js expone msg.id como {id, remote, fromMe, ...}.
 * También usamos msg.idSerial si existe.
 */
function buildMessageId(msg) {
  if (msg.id && msg.id.id) {
    return String(msg.id.id);
  }
  if (msg.idSerial) {
    return String(msg.idSerial);
  }
  // fallback: hash de from + timestamp + cuerpo
  return `wa_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

module.exports = { handleIncomingMessage, buildMessageId, sanitizePhone };

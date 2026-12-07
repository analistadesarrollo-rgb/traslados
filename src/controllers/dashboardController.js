'use strict';

const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('dashboard');
const whatsapp = require('../whatsapp/client');
const browser = require('../automation/browser');

/**
 * Controlador del panel administrativo (dashboard + historial).
 */

function getLocalDateStr(timeZone = config.timezone || 'America/Bogota') {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function getStatusSnapshot() {
  const counts = repo.getStatusCounts();
  const today = getLocalDateStr();

  const waState = whatsapp.getState();
  const errors = repo.listRecentErrors(10);

  return {
    counts: {
      pending: counts.PENDING,
      processing: counts.PROCESSING,
      success: counts.SUCCESS,
      failed: counts.FAILED,
    },
    today: repo.countTransferRequests({ date: today }),
    recentErrors: errors,
    whatsapp: {
      connected: !!waState.connected,
      ready: !!waState.ready,
      lastDisconnectReason: waState.lastDisconnectReason || null,
      reconnectCount: waState.reconnectCount || 0,
      startedAt: waState.startedAt || null,
    },
    worker: {
      running: !!global.__workerRunning,
      concurrency: config.queue.concurrency,
    },
    browser: browserState(),
    updatedAt: new Date().toISOString(),
  };
}

function browserState() {
  try {
    const b = require('../automation/browser');
    // no exponemos detalles internos; solo si el navegador está lanzado
    return { launched: b.isLaunched ? b.isLaunched() : false };
  } catch (_) {
    return { launched: false };
  }
}

/**
 * GET /api/dashboard -> snapshot JSON
 */
function dashboard(req, res) {
  res.json(getStatusSnapshot());
}

/**
 * GET /api/history -> lista paginada de traslados
 */
function history(req, res) {
  const { page = 1, limit = 50, status, document } = req.query;
  const parsedLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
  const offset = (parsedPage - 1) * parsedLimit;
  const items = repo.listTransferRequests({
    limit: parsedLimit,
    offset,
    status,
    document,
  });
  const labelMap = repo.listAllowedNumbersMap();
  const itemsWithLabel = items.map((item) => {
    const label = labelMap.get(repo.normalizePhoneKey(item.phone_number)) || null;
    return { ...item, caller_label: label || item.phone_number || '-' };
  });
  res.json({ items: itemsWithLabel, total: repo.countTransferRequests({ status, document }) });
}

/**
 * GET /api/history/:id -> detalle de una operación (incluye logs)
 */
function historyDetail(req, res) {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'ID inválido' });
  }
  const transfer = repo.getTransferRequestById(id);
  if (!transfer) {
    return res.status(404).json({ error: 'No encontrado' });
  }
  const logs = repo.listActivityLogs({ requestId: id, limit: 200 });
  return res.json({ transfer, logs });
}

/**
 * GET /api/qr -> último QR generado (dataURL + terminal)
 */
function qr(req, res) {
  const lastQr = global.__lastQr || null;
  res.json({ qr: lastQr });
}

/**
 * GET /api/allowed-numbers -> lista de números autorizados
 */
function listAllowedNumbers(req, res) {
  res.json({ items: repo.listAllowedNumbers() });
}

/**
 * POST /api/allowed-numbers -> agrega un número autorizado
 */
function addAllowedNumber(req, res) {
  const digits = String(req.body.phone_number || '').replace(/[^0-9]/g, '');
  if (!digits || digits.length < 8) {
    return res.status(400).json({ error: 'Número inválido' });
  }
  const normalizedKey = repo.normalizePhoneKey(digits);
  const safeLabel = String(req.body.label || '').trim().slice(0, 120);
  repo.addAllowedNumber(digits, safeLabel);
  res.status(201).json({ items: repo.listAllowedNumbers(), normalizedKey });
}

/**
 * PATCH /api/allowed-numbers/:phone -> actualiza número y/o etiqueta
 */
function updateAllowedNumber(req, res) {
  const currentPhone = req.params.phone;
  const body = req.body || {};

  if (body.phone_number === undefined && body.label === undefined) {
    return res.status(400).json({ error: 'No se enviaron cambios' });
  }

  const fields = {};
  if (body.phone_number !== undefined) {
    const digits = String(body.phone_number || '').replace(/[^0-9]/g, '');
    if (!digits || digits.length < 8) {
      return res.status(400).json({ error: 'Número inválido' });
    }
    fields.phone_number = digits;
  }
  if (body.label !== undefined) {
    fields.label = String(body.label || '').trim().slice(0, 120);
  }

  const result = repo.updateAllowedNumber(currentPhone, fields);
  if (!result.ok) {
    if (result.reason === 'not_found') {
      return res.status(404).json({ error: 'Número no encontrado' });
    }
    if (result.reason === 'conflict') {
      return res.status(409).json({ error: 'Ya existe un número autorizado con ese número' });
    }
    return res.status(400).json({ error: 'Número inválido' });
  }

  logger.info('Número autorizado actualizado', {
    from: repo.normalizePhoneKey(currentPhone),
    to: result.item.phone_number,
    actor: req.auth ? req.auth.username : null,
  });

  return res.json({
    item: result.item,
    items: repo.listAllowedNumbers(),
    normalizedKey: result.item.phone_number,
  });
}

/**
 * DELETE /api/allowed-numbers/:phone -> elimina un número autorizado
 */
function removeAllowedNumber(req, res) {
  repo.removeAllowedNumber(req.params.phone);
  res.json({ items: repo.listAllowedNumbers() });
}

module.exports = {
  dashboard,
  history,
  historyDetail,
  qr,
  getStatusSnapshot,
  listAllowedNumbers,
  addAllowedNumber,
  updateAllowedNumber,
  removeAllowedNumber,
};

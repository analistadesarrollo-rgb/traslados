'use strict';

const repo = require('../database/repository');
const carteraService = require('../services/carteraService');

/**
 * Controlador REST del módulo CARTERA (roles: cartera y admin).
 */

function listActiveBlocks(req, res) {
  const document = req.query.document ? String(req.query.document).trim() : '';
  const companyRaw = req.query.company ? String(req.query.company).trim().toUpperCase() : '';
  const company = carteraService.COMPANIES.includes(companyRaw) ? companyRaw : '';
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit || '200', 10) || 200));

  const items = repo.listActiveCarteraBlocks({ document, company, limit });
  return res.json({ items });
}

function listHistory(req, res) {
  const document = req.query.document ? String(req.query.document).trim() : '';
  const companyRaw = req.query.company ? String(req.query.company).trim().toUpperCase() : '';
  const company = carteraService.COMPANIES.includes(companyRaw) ? companyRaw : '';
  const statusRaw = req.query.status ? String(req.query.status).trim().toUpperCase() : '';
  const status = statusRaw === 'BLOCKED' || statusRaw === 'UNBLOCKED' ? statusRaw : '';
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit || '200', 10) || 200));

  const items = repo.listCarteraHistory({ document, company, status, limit });
  const logs = repo.listCarteraOperationLogs({ document, company, limit: 100 });
  return res.json({ items, logs });
}

async function blockUser(req, res) {
  const body = req.body || {};
  const actor = req.auth ? req.auth.username : 'cartera';
  const result = await carteraService.blockUser({
    document: body.document,
    company: body.company,
    actor,
  });
  if (!result.ok) {
    return res.status(result.statusCode || 400).json({
      ok: false,
      errorCode: result.errorCode,
      error: result.error,
      item: result.item || null,
    });
  }
  return res.status(result.statusCode || 201).json({
    ok: true,
    item: result.item,
    message: result.message,
  });
}

async function unblockUser(req, res) {
  const id = Number(req.params.id);
  const actor = req.auth ? req.auth.username : 'cartera';
  const result = await carteraService.unblockUser({
    blockId: id,
    actor,
  });
  if (!result.ok) {
    return res.status(result.statusCode || 400).json({
      ok: false,
      errorCode: result.errorCode,
      error: result.error,
    });
  }
  return res.status(200).json({
    ok: true,
    item: result.item,
    message: result.message,
  });
}

module.exports = {
  listActiveBlocks,
  listHistory,
  blockUser,
  unblockUser,
};

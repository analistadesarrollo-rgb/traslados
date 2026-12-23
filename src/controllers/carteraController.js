'use strict';

const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('carteraController');
const carteraService = require('../services/carteraService');
const carteraSyncService = require('../services/carteraSyncService');

/**
 * Controlador REST del módulo CARTERA (solo rol admin).
 * La gestión principal es automática desde Oracle BusinessNET (ESTADO = 'B').
 */

function getSettings(req, res) {
  const cfg = (config && config.carteraOracle) || {};
  const autoSyncEnabled = repo.isCarteraAutoSyncEnabled(cfg.enabled !== false);
  return res.json({
    autoSyncEnabled,
    configured: Boolean(cfg.user && cfg.password),
    oracleHost: cfg.host || '',
    oracleSid: cfg.sid || '',
    loginRegistro: cfg.loginRegistro || 'CP31539438',
    pollIntervalMs: Number(cfg.pollIntervalMs || 300000),
    maxActionsPerRun: Number(cfg.maxActionsPerRun || 15),
    lastSync: carteraSyncService.getLastSyncStatus(),
    activeBlocksCount: repo.listActiveCarteraBlocks({ limit: 5000 }).length,
  });
}

function updateSettings(req, res) {
  const body = req.body || {};
  if (typeof body.autoSyncEnabled !== 'boolean') {
    return res.status(400).json({ error: 'autoSyncEnabled debe ser booleano.' });
  }
  const actor = req.auth ? req.auth.username : 'admin';
  repo.setAppSetting('cartera_auto_sync_enabled', body.autoSyncEnabled ? '1' : '0', actor);
  logger.info('Estado de sincronización automática CARTERA actualizado', {
    autoSyncEnabled: body.autoSyncEnabled,
    actor,
  });
  return res.json({ ok: true, autoSyncEnabled: body.autoSyncEnabled });
}

async function triggerSync(req, res) {
  const actor = req.auth ? req.auth.username : 'admin';
  const result = await carteraSyncService.syncFromOracle({ triggeredBy: actor });
  return res.status(result.ok || result.skipped ? 200 : 502).json(result);
}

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
  const actor = req.auth ? req.auth.username : 'admin';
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
  const actor = req.auth ? req.auth.username : 'admin';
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
  getSettings,
  updateSettings,
  triggerSync,
  listActiveBlocks,
  listHistory,
  blockUser,
  unblockUser,
};

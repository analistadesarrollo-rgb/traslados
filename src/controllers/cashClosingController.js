'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('cashClosingController');
const cashClosingService = require('../services/cashClosingService');

/**
 * Controlador del módulo administrativo "Cierre y Apertura de Cajas"
 * (BusinessNET + envío de reporte por Google Apps Script).
 */

function getSettings(req, res) {
  const cfg = (config && config.cashClosing) || {};
  const defaultEnabled = cfg.schedulerEnabled !== false;
  const row = repo.getAppSetting('cash_closing_auto_enabled');
  const autoEnabled = repo.isCashClosingAutoExecutionEnabled(defaultEnabled);
  const dates = cashClosingService.computeCashClosingDates(new Date());

  res.json({
    autoEnabled,
    schedulerTime: cfg.schedulerTime || '06:30',
    updatedBy: row ? row.updated_by : null,
    updatedAt: row ? row.updated_at : null,
    bnetConfigured: Boolean(cfg.url && cfg.user && cfg.password),
    emailConfigured: Boolean(cfg.appsScriptUrl && cfg.appsScriptToken),
    recipientsCount: Array.isArray(cfg.emailRecipients) ? cfg.emailRecipients.length : 0,
    recipients: Array.isArray(cfg.emailRecipients) ? cfg.emailRecipients : [],
    todayDates: dates,
  });
}

function updateSettings(req, res) {
  const body = req.body || {};
  if (typeof body.autoEnabled !== 'boolean') {
    return res.status(400).json({ error: 'El campo autoEnabled debe ser booleano.' });
  }
  const cfg = (config && config.cashClosing) || {};
  const actor = (req.auth && req.auth.username) || 'admin';
  const saved = repo.setAppSetting(
    'cash_closing_auto_enabled',
    body.autoEnabled ? '1' : '0',
    actor
  );
  logger.info('Estado de ejecución automática de cierre de cajas actualizado', {
    autoEnabled: body.autoEnabled,
    actor,
  });
  return res.json({
    ok: true,
    autoEnabled: body.autoEnabled,
    schedulerTime: cfg.schedulerTime || '06:30',
    updatedBy: saved ? saved.updated_by : actor,
    updatedAt: saved ? saved.updated_at : null,
    message: body.autoEnabled
      ? 'Ejecución automática diaria de cierre y apertura ACTIVADA.'
      : 'Ejecución automática diaria de cierre y apertura DESACTIVADA.',
  });
}

function listExecutions(req, res) {
  const { page = 1, limit = 50, date, status } = req.query;
  const parsedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const offset = (Math.max(1, Number(page) || 1) - 1) * parsedLimit;
  const filters = {
    date: date ? String(date).trim() : undefined,
    status: status ? String(status).trim().toUpperCase() : undefined,
  };
  res.json({
    items: repo.listCashClosingExecutions({ ...filters, limit: parsedLimit, offset }),
    total: repo.countCashClosingExecutions(filters),
  });
}

async function executeNow(req, res) {
  const body = req.body || {};
  const actor = (req.auth && req.auth.username) || 'admin';
  const out = await cashClosingService.executeCashClosing({
    now: new Date(),
    triggeredBy: `panel:${actor}`,
    force: Boolean(body.force),
  });
  return res.status(out.ok ? 200 : out.overallStatus === 'PARTIAL_EMAIL_FAILED' ? 207 : 500).json(out);
}

async function resendEmail(req, res) {
  const id = Number.parseInt(String(req.params.id || ''), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'ID de ejecución inválido.' });
  }
  const out = await cashClosingService.resendReportEmail(id);
  if (out.notFound) return res.status(404).json({ error: out.error });
  if (out.invalidState) return res.status(400).json({ error: out.error });
  return res.status(out.ok ? 200 : 502).json(out);
}

function getScreenshot(req, res) {
  const id = Number.parseInt(String(req.params.id || ''), 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).send('ID inválido');
  }
  const row = repo.getCashClosingExecutionById(id);
  if (!row || !row.screenshot_path) {
    return res.status(404).send('Captura no disponible');
  }
  const allowedBase = path.resolve(
    (config.cashClosing && config.cashClosing.screenshotsDir) ||
      path.resolve(config.root, './screenshots/cash-closing')
  );
  const resolved = path.resolve(row.screenshot_path);
  const rel = path.relative(allowedBase, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return res.status(403).send('Ruta de captura no permitida');
  }
  if (!fs.existsSync(resolved)) {
    return res.status(404).send('Archivo de captura no encontrado');
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.sendFile(resolved);
}

module.exports = {
  getSettings,
  updateSettings,
  listExecutions,
  executeNow,
  resendEmail,
  getScreenshot,
};

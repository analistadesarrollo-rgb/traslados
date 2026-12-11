'use strict';

const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('rafflesController');
const colombiaHolidays = require('../services/colombiaHolidays');
const raffleService = require('../services/raffleService');

/**
 * Controlador del módulo administrativo "Loterías Rifas y Tómbolas".
 */

function listLotteries(req, res) {
  const items = repo.listRaffleLotteryConfigs();
  const todayInfo = colombiaHolidays.getColombiaDateInfo();
  const effectiveCfg = items.find((i) => i.day_key === todayInfo.effectiveConfigKey) || null;
  res.json({
    items,
    today: {
      ...todayInfo,
      effectiveLotteryCode: effectiveCfg ? effectiveCfg.lottery_code : null,
      effectiveActive: effectiveCfg ? Boolean(effectiveCfg.active) : false,
    },
  });
}

function updateLottery(req, res) {
  const dayKey = String(req.params.dayKey || '').trim().toUpperCase();
  const existing = repo.getRaffleLotteryConfig(dayKey);
  if (!existing) {
    return res.status(404).json({ error: `Configuración de día/condición no encontrada: ${dayKey}` });
  }

  const body = req.body || {};
  const patch = {
    updated_by: (req.auth && req.auth.username) || 'admin',
  };

  if ('lottery_code' in body) {
    const check = raffleService.validateLotteryCode(body.lottery_code);
    if (!check.ok) {
      return res.status(400).json({ error: check.error });
    }
    patch.lottery_code = check.code;
  } else {
    return res.status(400).json({ error: 'Debe ingresar el código de lotería.' });
  }

  if ('active' in body) {
    patch.active = Boolean(body.active);
  }

  const ok = repo.updateRaffleLotteryConfig(dayKey, patch);
  if (!ok) {
    return res.status(500).json({ error: 'No fue posible guardar la configuración.' });
  }

  const updated = repo.getRaffleLotteryConfig(dayKey);
  logger.info('Configuración de lotería actualizada', {
    dayKey,
    previousCode: existing.lottery_code,
    lotteryCode: updated.lottery_code,
    active: Boolean(updated.active),
    actor: patch.updated_by,
  });

  return res.json({
    ok: true,
    message: `Lotería para ${updated.day_label} actualizada a código ${updated.lottery_code}.`,
    item: updated,
  });
}

function listExecutions(req, res) {
  const { page = 1, limit = 50, company, date, status } = req.query;
  const parsedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const offset = (Math.max(1, Number(page) || 1) - 1) * parsedLimit;
  const filters = {
    company: company ? String(company).trim().toUpperCase() : undefined,
    date: date ? String(date).trim() : undefined,
    status: status ? String(status).trim().toUpperCase() : undefined,
  };
  res.json({
    items: repo.listRaffleExecutions({ ...filters, limit: parsedLimit, offset }),
    total: repo.countRaffleExecutions(filters),
  });
}

async function executeRaffles(req, res) {
  const body = req.body || {};
  const rawDate = body.date || undefined;
  let targetIsoDate;
  try {
    targetIsoDate = colombiaHolidays.normalizeColombiaIsoDate(rawDate);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const rawCompany = String(body.company || 'ALL').trim().toUpperCase();
  const companies =
    rawCompany === 'ALL' || rawCompany === 'AMBAS'
      ? ['SERVIRED', 'MULTIRED']
      : [rawCompany];

  if (!companies.every((c) => c === 'SERVIRED' || c === 'MULTIRED')) {
    return res.status(400).json({ error: 'Empresa inválida. Use SERVIRED, MULTIRED o ALL.' });
  }

  // Validar plan antes de lanzar en workers para devolver 400 claro si es fecha < 2026-12-10 o lotería inactiva
  try {
    for (const c of companies) {
      raffleService.resolveRafflePlanForDate(targetIsoDate, c, body.overrides || {});
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const out = await raffleService.executeForDate({
    date: targetIsoDate,
    companies,
    overrides: body.overrides || {},
    triggeredBy: `panel:${(req.auth && req.auth.username) || 'admin'}`,
    force: Boolean(body.force),
  });

  return res.status(out.ok ? 200 : 207).json(out);
}

function getSettings(req, res) {
  const cfg = (config && config.raffles) || {};
  const defaultEnabled = cfg.schedulerEnabled !== false;
  const row = repo.getAppSetting('raffle_auto_enabled');
  const autoEnabled = repo.isRaffleAutoExecutionEnabled(defaultEnabled);
  res.json({
    autoEnabled,
    schedulerTime: cfg.schedulerTime || '05:00',
    updatedBy: row ? row.updated_by : null,
    updatedAt: row ? row.updated_at : null,
  });
}

function updateSettings(req, res) {
  const body = req.body || {};
  if (typeof body.autoEnabled !== 'boolean') {
    return res.status(400).json({ error: 'El campo autoEnabled debe ser booleano.' });
  }
  const cfg = (config && config.raffles) || {};
  const actor = (req.auth && req.auth.username) || 'admin';
  const saved = repo.setAppSetting('raffle_auto_enabled', body.autoEnabled ? '1' : '0', actor);
  const autoEnabled = body.autoEnabled;
  logger.info('Estado de ejecución automática de rifas actualizado', {
    autoEnabled,
    actor,
  });
  return res.json({
    ok: true,
    autoEnabled,
    schedulerTime: cfg.schedulerTime || '05:00',
    updatedBy: saved ? saved.updated_by : actor,
    updatedAt: saved ? saved.updated_at : null,
    message: autoEnabled
      ? 'Ejecución automática diaria de rifas ACTIVADA.'
      : 'Ejecución automática diaria de rifas DESACTIVADA.',
  });
}

module.exports = {
  listLotteries,
  updateLottery,
  getSettings,
  updateSettings,
  listExecutions,
  executeRaffles,
};

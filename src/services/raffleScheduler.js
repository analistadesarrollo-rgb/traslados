'use strict';

const config = require('../config');
const logger = require('../logger').child('raffleScheduler');
const repo = require('../database/repository');
const colombiaHolidays = require('./colombiaHolidays');
const raffleService = require('./raffleService');

/**
 * Planificador diario automático para la creación y aprobación de rifas
 * en SERVIRED y MULTIRED a partir de la hora configurada (America/Bogota).
 */

let pollTimer = null;
let inFlight = false;
let running = false;

async function runTickOnce({
  now = new Date(),
  companies = ['SERVIRED', 'MULTIRED'],
  stateRepo = repo,
  service = raffleService,
  options = {},
} = {}) {
  const cfg = (config && config.raffles) || {};
  const defaultEnabled = cfg.schedulerEnabled !== false;
  const enabled =
    options.enabled !== undefined
      ? Boolean(options.enabled)
      : typeof stateRepo.isRaffleAutoExecutionEnabled === 'function'
        ? stateRepo.isRaffleAutoExecutionEnabled(defaultEnabled)
        : defaultEnabled;
  if (!enabled) {
    return { skipped: true, reason: 'disabled' };
  }
  if (inFlight) {
    return { skipped: true, reason: 'in_flight' };
  }

  const todayIso = colombiaHolidays.normalizeColombiaIsoDate(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Bogota',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)
  );
  const minAllowedDate = options.minAllowedDate || cfg.minAllowedDate || '2026-12-10';
  if (todayIso < minAllowedDate) {
    return { skipped: true, reason: 'before_min_date', todayIso };
  }

  const targetHHMM = String(options.schedulerTime || cfg.schedulerTime || '05:00').trim();
  const currentHHMM = colombiaHolidays.getColombiaTimeHHMM(now);
  if (currentHHMM < targetHHMM) {
    return { skipped: true, reason: 'before_schedule_time', currentHHMM, targetHHMM };
  }

  const retryCooldownMs = Number(
    options.retryCooldownMs ?? process.env.RAFFLE_RETRY_COOLDOWN_MS ?? 10 * 60 * 1000
  );
  const pendingCompanies = companies.filter((c) => {
    if (stateRepo.findSuccessfulRaffleExecution(todayIso, c)) return false;
    if (typeof stateRepo.listRaffleExecutions === 'function' && retryCooldownMs > 0) {
      const recent = stateRepo.listRaffleExecutions({ date: todayIso, company: c, limit: 1 });
      const last = recent && recent[0];
      if (last && last.created_at) {
        const ts = Date.parse(String(last.created_at).replace(' ', 'T') + '-05:00');
        if (Number.isFinite(ts) && now.getTime() - ts < retryCooldownMs) {
          return false;
        }
      }
    }
    return true;
  });
  if (pendingCompanies.length === 0) {
    return { skipped: true, reason: 'already_completed', todayIso };
  }

  inFlight = true;
  try {
    logger.info('Ejecutando creación automática diaria de rifas', {
      todayIso,
      currentHHMM,
      companies: pendingCompanies,
    });
    const out = await service.executeForDate({
      date: todayIso,
      companies: pendingCompanies,
      triggeredBy: 'scheduler',
      stateRepo,
    });
    return { skipped: false, todayIso, ...out };
  } finally {
    inFlight = false;
  }
}

function start(opts = {}) {
  stop();
  const cfg = (config && config.raffles) || {};
  const enabled =
    opts.enabled !== undefined ? Boolean(opts.enabled) : cfg.schedulerEnabled !== false;
  if (!enabled) {
    logger.info('Planificador automático de rifas deshabilitado');
    return;
  }

  running = true;
  const pollMs = Math.max(15_000, Number(opts.pollIntervalMs || cfg.schedulerPollMs || 60_000));

  const tick = () => {
    if (!running) return;
    runTickOnce({ options: opts }).catch((err) => {
      logger.error('Error inesperado en ciclo de planificador de rifas', {
        error: err.message,
      });
    });
  };

  pollTimer = setInterval(tick, pollMs);
  if (pollTimer.unref) pollTimer.unref();

  const initialTimer = setTimeout(tick, 10_000);
  if (initialTimer.unref) initialTimer.unref();

  logger.info('Planificador diario de rifas iniciado', {
    schedulerTime: cfg.schedulerTime || '05:00',
    pollMs,
    minAllowedDate: cfg.minAllowedDate || '2026-12-10',
  });
}

function stop() {
  running = false;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = {
  runTickOnce,
  start,
  stop,
};

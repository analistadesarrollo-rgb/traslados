'use strict';

const config = require('../config');
const logger = require('../logger').child('cashClosingScheduler');
const repo = require('../database/repository');
const colombiaHolidays = require('./colombiaHolidays');
const cashClosingService = require('./cashClosingService');

/**
 * Planificador diario automático para el cierre y apertura de cajas en BusinessNET
 * todos los días (incluidos fines de semana y festivos) a las 06:30 a. m. (America/Bogota).
 */

let pollTimer = null;
let inFlight = false;
let running = false;

async function runTickOnce({
  now = new Date(),
  stateRepo = repo,
  service = cashClosingService,
  options = {},
} = {}) {
  const cfg = (config && config.cashClosing) || {};
  const defaultEnabled = cfg.schedulerEnabled !== false;
  const enabled =
    options.enabled !== undefined
      ? Boolean(options.enabled)
      : typeof stateRepo.isCashClosingAutoExecutionEnabled === 'function'
        ? stateRepo.isCashClosingAutoExecutionEnabled(defaultEnabled)
        : defaultEnabled;
  if (!enabled) {
    return { skipped: true, reason: 'disabled' };
  }
  if (inFlight) {
    return { skipped: true, reason: 'in_flight' };
  }

  const targetHHMM = String(options.schedulerTime || cfg.schedulerTime || '06:30').trim();
  const currentHHMM = colombiaHolidays.getColombiaTimeHHMM(now);
  if (currentHHMM < targetHHMM) {
    return { skipped: true, reason: 'before_schedule_time', currentHHMM, targetHHMM };
  }

  const todayIso = service.getColombiaIsoDate(now);
  if (stateRepo.findSuccessfulCashClosingExecution(todayIso)) {
    return { skipped: true, reason: 'already_completed', todayIso };
  }

  const retryCooldownMs = Number(
    options.retryCooldownMs ?? cfg.retryCooldownMs ?? 15 * 60 * 1000
  );
  if (typeof stateRepo.listCashClosingExecutions === 'function' && retryCooldownMs > 0) {
    const recent = stateRepo.listCashClosingExecutions({ date: todayIso, limit: 1 });
    const last = recent && recent[0];
    if (last && last.created_at) {
      const ts = Date.parse(String(last.created_at).replace(' ', 'T') + '-05:00');
      if (Number.isFinite(ts) && now.getTime() - ts < retryCooldownMs) {
        return { skipped: true, reason: 'retry_cooldown', todayIso };
      }
    }
  }

  inFlight = true;
  try {
    logger.info('Ejecutando cierre y apertura automática diaria de cajas', {
      todayIso,
      currentHHMM,
    });
    const out = await service.executeCashClosing({
      now,
      triggeredBy: 'scheduler',
      deps: { repo: stateRepo },
    });
    return { skipped: false, todayIso, ...out };
  } finally {
    inFlight = false;
  }
}

function start(opts = {}) {
  stop();
  const cfg = (config && config.cashClosing) || {};
  const enabled =
    opts.enabled !== undefined ? Boolean(opts.enabled) : cfg.schedulerEnabled !== false;
  if (!enabled) {
    logger.info('Planificador automático de cierre y apertura de cajas deshabilitado por entorno');
    return;
  }

  running = true;
  const pollMs = Math.max(15_000, Number(opts.pollIntervalMs || cfg.schedulerPollMs || 60_000));

  const tick = () => {
    if (!running) return;
    runTickOnce({ options: opts }).catch((err) => {
      logger.error('Error inesperado en planificador de cierre de cajas', {
        error: err.message,
      });
    });
  };

  pollTimer = setInterval(tick, pollMs);
  if (pollTimer.unref) pollTimer.unref();

  const initialTimer = setTimeout(tick, 15_000);
  if (initialTimer.unref) initialTimer.unref();

  logger.info('Planificador diario de cierre y apertura de cajas iniciado', {
    schedulerTime: cfg.schedulerTime || '06:30',
    pollMs,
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

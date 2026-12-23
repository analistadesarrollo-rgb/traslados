'use strict';

const config = require('../config');
const logger = require('../logger').child('carteraScheduler');
const repo = require('../database/repository');
const carteraSyncService = require('./carteraSyncService');

/**
 * Planificador periódico de sincronización automática CARTERA desde Oracle BNET
 * hacia SuperFlex Security (SERVIRED / MULTIRED).
 */

let pollTimer = null;
let initialTimer = null;
let inFlight = false;
let running = false;

async function runTickOnce({
  stateRepo = repo,
  syncService = carteraSyncService,
  options = {},
} = {}) {
  const cfg = (config && config.carteraOracle) || {};
  const defaultEnabled = cfg.enabled !== false;
  const enabled =
    options.enabled !== undefined
      ? Boolean(options.enabled)
      : typeof stateRepo.isCarteraAutoSyncEnabled === 'function'
        ? stateRepo.isCarteraAutoSyncEnabled(defaultEnabled)
        : defaultEnabled;
  if (!enabled) {
    return { skipped: true, reason: 'disabled' };
  }
  if (!cfg.user || !cfg.password) {
    return { skipped: true, reason: 'not_configured' };
  }
  if (inFlight) {
    return { skipped: true, reason: 'in_flight' };
  }

  inFlight = true;
  try {
    const out = await syncService.syncFromOracle({
      triggeredBy: 'scheduler',
      deps: { repo: stateRepo },
    });
    return { skipped: Boolean(out && out.skipped), ...out };
  } finally {
    inFlight = false;
  }
}

function start(opts = {}) {
  stop();
  const cfg = (config && config.carteraOracle) || {};
  const enabled = opts.enabled !== undefined ? Boolean(opts.enabled) : cfg.enabled !== false;
  if (!enabled) {
    logger.info('Planificador automático de CARTERA deshabilitado por entorno');
    return;
  }

  running = true;
  const pollMs = Math.max(60_000, Number(opts.pollIntervalMs || cfg.pollIntervalMs || 5 * 60_000));

  const tick = () => {
    if (!running) return;
    runTickOnce({ options: opts }).catch((err) => {
      logger.error('Error inesperado en planificador de CARTERA', {
        error: err.message,
      });
    });
  };

  pollTimer = setInterval(tick, pollMs);
  if (pollTimer.unref) pollTimer.unref();

  initialTimer = setTimeout(tick, 30_000);
  if (initialTimer.unref) initialTimer.unref();

  logger.info('Planificador automático CARTERA (Oracle BNET) iniciado', {
    pollMs,
    configured: Boolean(cfg.user && cfg.password),
  });
}

function stop() {
  running = false;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
}

module.exports = {
  runTickOnce,
  start,
  stop,
};

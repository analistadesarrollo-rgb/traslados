'use strict';

const config = require('../config');
const logger = require('../logger').child('paperInventoryMonitor');
const superflexClient = require('./superflexClient');
const paperAlertService = require('./paperAlertService');
const superflexMutex = require('./superflexMutex');

/**
 * Monitor periódico de inventario de papelería en SuperFlex (SERVIRED / MULTIRED).
 * Consulta en modo solo lectura la disponibilidad real aunque las asignaciones
 * de rollos se hayan realizado directamente fuera del bot por WhatsApp, para
 * garantizar que la alerta (<= 20 rollos) se dispare oportunamente.
 */

let initialTimer = null;
let pollTimer = null;
let inFlight = false;
let running = false;

function resolveMonitorOptions(overrides = {}) {
  const cfg = (config.superflex && config.superflex.paperAlerts) || {};
  return {
    enabled: overrides.enabled !== undefined ? Boolean(overrides.enabled) : cfg.enabled !== false,
    monitorEnabled:
      overrides.monitorEnabled !== undefined
        ? Boolean(overrides.monitorEnabled)
        : cfg.monitorEnabled !== false,
    pollIntervalMs:
      overrides.pollIntervalMs !== undefined
        ? Number(overrides.pollIntervalMs)
        : Number(cfg.pollIntervalMs || 30 * 60 * 1000),
    initialDelayMs:
      overrides.initialDelayMs !== undefined
        ? Number(overrides.initialDelayMs)
        : Number(cfg.initialDelayMs || 60 * 1000),
  };
}

async function runCheckOnce({
  sendToPhone,
  isReady = () => true,
  companies = ['SERVIRED', 'MULTIRED'],
  client = superflexClient,
  alertService = paperAlertService,
  options = {},
} = {}) {
  const monOpts = resolveMonitorOptions(options);
  if (!monOpts.enabled || !monOpts.monitorEnabled) {
    return { skipped: true, reason: 'disabled', results: [] };
  }
  if (typeof isReady === 'function' && !isReady()) {
    return { skipped: true, reason: 'whatsapp_not_ready', results: [] };
  }
  if (inFlight) {
    return { skipped: true, reason: 'in_flight', results: [] };
  }

  inFlight = true;
  const results = [];
  try {
    for (const rawCompany of companies) {
      const company = String(rawCompany || '').trim().toUpperCase();
      if (!company) continue;
      try {
        const res = await superflexMutex.getCompanyMutex(company).runExclusive(() =>
          client.checkInventory(company)
        );
        if (res && res.ok && res.inventory && res.inventory.confirmed === true) {
          const evalRes = await alertService.evaluateAndNotify({
            company,
            availableRolls: res.inventory.availableRolls,
            confirmed: true,
            sendToPhone,
            options,
          });
          if (evalRes && evalRes.deliveryPromise) {
            await evalRes.deliveryPromise;
          }
          results.push({
            company,
            ok: true,
            availableRolls: res.inventory.availableRolls,
            alertAction: evalRes ? evalRes.action : null,
          });
        } else {
          logger.warn('Consulta periódica de inventario sin confirmación', {
            company,
            errorCode: res && res.errorCode,
            error: res && res.error,
          });
          results.push({
            company,
            ok: false,
            errorCode: (res && res.errorCode) || 'UNCONFIRMED',
          });
        }
      } catch (err) {
        logger.error('Error en monitoreo periódico de inventario', {
          company,
          error: err.message,
        });
        results.push({ company, ok: false, error: err.message });
      }
    }
    return { skipped: false, results };
  } finally {
    inFlight = false;
  }
}

function start({ sendToPhone, isReady, companies = ['SERVIRED', 'MULTIRED'], options = {} } = {}) {
  stop();
  const monOpts = resolveMonitorOptions(options);
  if (!monOpts.enabled || !monOpts.monitorEnabled) {
    logger.info('Monitor periódico de inventario de papelería deshabilitado');
    return;
  }

  running = true;
  const pollMs = Math.max(60_000, monOpts.pollIntervalMs || 30 * 60 * 1000);
  const initialMs = Math.max(5_000, monOpts.initialDelayMs || 60 * 1000);

  const tick = () => {
    if (!running) return;
    runCheckOnce({ sendToPhone, isReady, companies, options }).catch((err) => {
      logger.error('Fallo inesperado en ciclo de monitoreo de papelería', {
        error: err.message,
      });
    });
  };

  initialTimer = setTimeout(() => {
    initialTimer = null;
    tick();
    if (!running) return;
    pollTimer = setInterval(tick, pollMs);
    if (pollTimer.unref) pollTimer.unref();
  }, initialMs);
  if (initialTimer.unref) initialTimer.unref();

  logger.info('Monitor periódico de inventario SuperFlex iniciado', {
    companies,
    initialDelayMs: initialMs,
    pollIntervalMs: pollMs,
  });
}

function stop() {
  running = false;
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = {
  start,
  stop,
  runCheckOnce,
};

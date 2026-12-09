'use strict';

const config = require('../config');
const logger = require('../logger').child('paperInventoryMonitor');
const repo = require('../database/repository');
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

function sleepMs(ms) {
  const wait = Math.max(0, Number(ms) || 0);
  if (wait <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, wait);
    if (t.unref) t.unref();
  });
}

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
    lowThresholdRolls:
      overrides.lowThresholdRolls !== undefined
        ? Number(overrides.lowThresholdRolls)
        : Number(cfg.lowThresholdRolls ?? 20),
    confirmDelayMs:
      overrides.confirmDelayMs !== undefined
        ? Number(overrides.confirmDelayMs)
        : Number(cfg.confirmDelayMs ?? 5000),
    sleep: typeof overrides.sleep === 'function' ? overrides.sleep : sleepMs,
  };
}

async function runCheckOnce({
  sendToPhone,
  isReady = () => true,
  companies = ['SERVIRED', 'MULTIRED'],
  client = superflexClient,
  alertService = paperAlertService,
  stateRepo = repo,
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
        if (!(res && res.ok && res.inventory && res.inventory.confirmed === true)) {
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
          continue;
        }

        let finalRolls = Number(res.inventory.availableRolls);
        const currentState =
          stateRepo && typeof stateRepo.getPaperAlertState === 'function'
            ? stateRepo.getPaperAlertState(company)
            : null;
        const wouldTriggerExhausted =
          finalRolls <= 0 && (!currentState || currentState.exhausted_alert_sent !== 1);
        const wouldTriggerLow =
          finalRolls > 0 &&
          finalRolls <= monOpts.lowThresholdRolls &&
          (!currentState || currentState.low_alert_sent !== 1);

        if (wouldTriggerExhausted || wouldTriggerLow) {
          logger.info(
            'Lectura baja o agotada detectada; ejecutando segunda verificación independiente',
            {
              company,
              firstRolls: finalRolls,
              confirmDelayMs: monOpts.confirmDelayMs,
            }
          );
          await monOpts.sleep(monOpts.confirmDelayMs);

          const secondRes = await superflexMutex.getCompanyMutex(company).runExclusive(() =>
            client.checkInventory(company)
          );
          if (
            !(
              secondRes &&
              secondRes.ok &&
              secondRes.inventory &&
              secondRes.inventory.confirmed === true
            )
          ) {
            logger.warn(
              'Segunda verificación de inventario falló o sin confirmación; alerta suprimida',
              {
                company,
                firstRolls: finalRolls,
                errorCode: secondRes && secondRes.errorCode,
                error: secondRes && secondRes.error,
              }
            );
            results.push({
              company,
              ok: false,
              errorCode: 'RECHECK_NOT_CONFIRMED',
              firstRolls: finalRolls,
              alertAction: 'recheck_failed',
            });
            continue;
          }

          const secondRolls = Number(secondRes.inventory.availableRolls);
          if (secondRolls !== finalRolls) {
            logger.warn(
              'Discrepancia detectada entre lecturas de inventario SuperFlex; usando segunda lectura confirmada',
              {
                company,
                firstRolls: finalRolls,
                secondRolls,
              }
            );
          }
          finalRolls = secondRolls;
        }

        const evalRes = await alertService.evaluateAndNotify({
          company,
          availableRolls: finalRolls,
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
          availableRolls: finalRolls,
          alertAction: evalRes ? evalRes.action : null,
        });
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

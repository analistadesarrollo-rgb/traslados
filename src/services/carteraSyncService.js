'use strict';

const { Mutex } = require('async-mutex');
const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('carteraSyncService');
const carteraOracleClient = require('./carteraOracleClient');
const carteraService = require('./carteraService');
const superflexClient = require('./superflexClient');

/**
 * Sincronizador automático entre Oracle BusinessNET (ESTADO = 'B')
 * y SuperFlex Security (SERVIRED 39628 / MULTIRED 39627).
 *
 * Reglas de seguridad:
 *  - Si Oracle falla, NO desbloquea ningún usuario.
 *  - Usa `adoptIfAlreadyInactive: true` al bloquear para sincronizar usuarios
 *    que ya estaban inactivos en SuperFlex sin sobrescribir ni fallar.
 *  - Respeta `maxActionsPerRun` por ejecución para no saturar SuperFlex.
 *  - Aplica cooldown a `DOCUMENT_NOT_FOUND` para evitar reintentar en cada ciclo
 *    usuarios que existen en BNET pero no en SuperFlex.
 */

const syncMutex = new Mutex();

let lastSyncStatus = {
  lastRunAt: null,
  ok: null,
  skipped: false,
  reason: null,
  triggeredBy: null,
  oracleTotal: 0,
  blockedCount: 0,
  unblockedCount: 0,
  alreadyBlockedCount: 0,
  skippedCooldownCount: 0,
  deferredCount: 0,
  failedCount: 0,
  error: null,
};

function toLocalStamp(date) {
  const tz = (config && config.appTimezone) || 'America/Bogota';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(date)
    .reduce((acc, p) => {
      acc[p.type] = p.value;
      return acc;
    }, {});
  const hh = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day} ${hh}:${parts.minute}:${parts.second}`;
}

function getLastSyncStatus() {
  return { ...lastSyncStatus };
}

async function syncFromOracle({ triggeredBy = 'scheduler', now = new Date(), deps = {} } = {}) {
  const cfg = deps.config || config.carteraOracle || {};
  const stateRepo = deps.repo || repo;
  const oracleClient = deps.oracleClient || carteraOracleClient;
  const sfClient = deps.superflexClient || superflexClient;
  const service = deps.carteraService || carteraService;

  if (!cfg.user || !cfg.password) {
    lastSyncStatus = {
      ...lastSyncStatus,
      lastRunAt: toLocalStamp(now),
      ok: false,
      skipped: true,
      reason: 'not_configured',
      triggeredBy,
      error: 'Faltan CARTERA_ORACLE_USER o CARTERA_ORACLE_PASSWORD en el entorno.',
    };
    return getLastSyncStatus();
  }

  if (syncMutex.isLocked()) {
    return {
      ok: false,
      skipped: true,
      reason: 'in_flight',
      error: 'Ya hay una sincronización de CARTERA en ejecución.',
    };
  }

  return syncMutex.runExclusive(async () => {
    const startedAt = toLocalStamp(now);
    const maxActions = Math.max(1, Number(cfg.maxActionsPerRun || 15));
    const notFoundCooldownMs = Math.max(0, Number(cfg.notFoundCooldownMs ?? 6 * 60 * 60 * 1000));
    const cooldownSince = toLocalStamp(new Date(now.getTime() - notFoundCooldownMs));

    const summary = {
      lastRunAt: startedAt,
      ok: false,
      skipped: false,
      reason: null,
      triggeredBy,
      oracleTotal: 0,
      blockedCount: 0,
      unblockedCount: 0,
      alreadyBlockedCount: 0,
      skippedCooldownCount: 0,
      deferredCount: 0,
      failedCount: 0,
      error: null,
    };

    let oracleRows;
    try {
      oracleRows = await oracleClient.fetchBlockedUsers({ config: cfg });
    } catch (err) {
      summary.error = `Error consultando Oracle BNET: ${err.message}`;
      lastSyncStatus = { ...summary };
      logger.error('Fallo consultando Oracle para sincronización CARTERA', {
        triggeredBy,
        error: err.message,
      });
      return getLastSyncStatus();
    }

    summary.oracleTotal = oracleRows.length;
    const oracleKeys = new Set(oracleRows.map((r) => `${r.company}:${r.document}`));
    let actionsUsed = 0;

    // 1) Bloquear usuarios en ESTADO='B' que aún no tengan bloqueo activo en BD
    for (const row of oracleRows) {
      const existing = stateRepo.findActiveCarteraBlock(row.document, row.company);
      if (existing) {
        summary.alreadyBlockedCount += 1;
        continue;
      }

      if (
        notFoundCooldownMs > 0 &&
        typeof stateRepo.findRecentCarteraNotFoundLog === 'function' &&
        stateRepo.findRecentCarteraNotFoundLog(row.document, row.company, cooldownSince)
      ) {
        summary.skippedCooldownCount += 1;
        continue;
      }

      if (actionsUsed >= maxActions) {
        summary.deferredCount += 1;
        continue;
      }

      actionsUsed += 1;
      const res = await service.blockUser({
        document: row.document,
        company: row.company,
        actor: 'oracle-sync',
        adoptIfAlreadyInactive: true,
        client: sfClient,
        stateRepo,
      });
      if (res && res.ok) {
        summary.blockedCount += 1;
      } else {
        summary.failedCount += 1;
      }
    }

    // 2) Desbloquear automáticamente usuarios que estaban BLOCKED y ya NO están en ESTADO='B' en Oracle
    const currentActiveBlocks = stateRepo.listActiveCarteraBlocks({ limit: 5000 });
    for (const blk of currentActiveBlocks) {
      const key = `${blk.company}:${blk.document}`;
      if (oracleKeys.has(key)) continue;

      if (actionsUsed >= maxActions) {
        summary.deferredCount += 1;
        continue;
      }

      actionsUsed += 1;
      const res = await service.unblockUser({
        blockId: blk.id,
        actor: 'oracle-sync',
        client: sfClient,
        stateRepo,
      });
      if (res && res.ok) {
        summary.unblockedCount += 1;
      } else {
        summary.failedCount += 1;
      }
    }

    summary.ok = true;
    lastSyncStatus = { ...summary };
    logger.info('Sincronización automática CARTERA completada', summary);
    return getLastSyncStatus();
  });
}

module.exports = {
  syncFromOracle,
  getLastSyncStatus,
};

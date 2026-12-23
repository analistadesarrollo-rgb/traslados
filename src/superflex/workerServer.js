'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { Mutex } = require('async-mutex');
const config = require('../config');
const logger = require('../logger').child('superflex.worker');
const trayClient = require('./trayClient');
const session = require('./session');
const browser = require('./browser');
const { executeAssignment, checkAvailableInventory } = require('./assignment');
const { executePasswordReset } = require('./passwordReset');
const { executeUserStatusChange } = require('./userStatus');
const { executeCreateAndApproveRaffle } = require('./raffle');
const { executePosResourceChange } = require('./posResource');

/**
 * Servidor HTTP interno del contenedor SuperFlex (un proceso por empresa:
 * SERVIRED o MULTIRED).
 *
 * Expone únicamente en la red interna Docker:
 *   - GET  /health
 *   - GET  /mac
 *   - POST /assign
 *   - POST /reset-password
 */

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function createWorkerApp(opts = {}) {
  const company = String(
    opts.company || config.superflex.worker.company || ''
  ).toUpperCase();
  const user = opts.user !== undefined ? opts.user : config.superflex.worker.user;
  const internalToken =
    opts.internalToken !== undefined
      ? opts.internalToken
      : config.superflex.internalToken;
  const tray = opts.trayClient || trayClient;
  const executor = opts.executor || executeAssignment;
  const inventoryChecker = opts.inventoryChecker || checkAvailableInventory;
  const passwordResetExecutor = opts.passwordResetExecutor || executePasswordReset;
  const userStatusExecutor = opts.userStatusExecutor || executeUserStatusChange;
  const raffleExecutor = opts.raffleExecutor || executeCreateAndApproveRaffle;
  const posResourceExecutor = opts.posResourceExecutor || executePosResourceChange;
  const sess = opts.session || session;
  const mutex = new Mutex();
  const jobTimeoutMs = Number(opts.jobTimeoutMs || process.env.SUPERFLEX_JOB_TIMEOUT_MS || 180000);
  const idempotencyCache = new Map(); // key -> { ts, result }
  const inFlightMap = new Map(); // key -> Promise
  const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

  function runWithTimeout(fn, label) {
    let timer;
    return Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const e = new Error(`Timeout interno (${jobTimeoutMs}ms) ejecutando ${label}`);
          e.code = 'SUPERFLEX_TIMEOUT';
          reject(e);
        }, jobTimeoutMs);
        if (timer.unref) timer.unref();
      }),
    ]).finally(() => clearTimeout(timer));
  }

  function pruneIdempotencyCache() {
    const now = Date.now();
    for (const [k, v] of idempotencyCache.entries()) {
      if (now - v.ts > IDEMPOTENCY_TTL_MS) idempotencyCache.delete(k);
    }
  }

  function executeGuarded(kind, body, fn) {
    const msgKey = body && body.messageId ? `${kind}:${String(body.messageId).trim()}` : null;
    if (msgKey) {
      pruneIdempotencyCache();
      const cached = idempotencyCache.get(msgKey);
      if (cached) {
        return Promise.resolve(cached.result);
      }
      if (inFlightMap.has(msgKey)) {
        return inFlightMap.get(msgKey);
      }
    }
    const p = mutex.runExclusive(() => runWithTimeout(fn, kind)).then((result) => {
      if (msgKey && result && result.ok) {
        idempotencyCache.set(msgKey, { ts: Date.now(), result });
      }
      return result;
    });
    if (msgKey) {
      inFlightMap.set(msgKey, p);
      p.finally(() => inFlightMap.delete(msgKey));
    }
    return p;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  function requireInternalToken(req, res, next) {
    if (!internalToken) {
      logger.error('SUPERFLEX_INTERNAL_TOKEN no configurado; rechazando petición', { company });
      return res.status(503).json({
        ok: false,
        errorCode: 'INTERNAL_TOKEN_NOT_CONFIGURED',
        error: 'Token interno no configurado.',
      });
    }
    const provided = req.headers['x-internal-token'] || '';
    if (!safeEqual(provided, internalToken)) {
      return res.status(401).json({ error: 'Token interno inválido' });
    }
    return next();
  }

  app.get('/health', async (req, res) => {
    let trayInfo = { reachable: false, mac: null };
    try {
      trayInfo = await tray.getMacInfo();
    } catch (_) {
      trayInfo = { reachable: false, mac: null };
    }
    res.json({
      status: trayInfo.reachable ? 'ok' : 'degraded',
      company: company || null,
      trayReachable: !!trayInfo.reachable,
      mac: trayInfo.mac || null,
      uptime: process.uptime(),
    });
  });

  app.get('/mac', requireInternalToken, async (req, res) => {
    try {
      const info = await tray.getMacInfo();
      const sessState = sess.getSessionState();
      return res.json({
        company: company || null,
        trayReachable: info.reachable,
        mac: info.mac,
        macs: info.macs,
        estado: info.estado,
        sessionActive: !!sessState.sessionActive,
        user: user || null,
        error: info.error || null,
      });
    } catch (err) {
      logger.error('Error consultando /mac en worker SuperFlex', { company, error: err.message });
      return res.status(500).json({
        ok: false,
        company: company || null,
        trayReachable: false,
        error: err.message,
      });
    }
  });

  app.get('/inventory', requireInternalToken, async (req, res) => {
    try {
      const result = await executeGuarded('inventory', {}, () =>
        inventoryChecker({})
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /inventory en worker SuperFlex', {
        company,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
        inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
      });
    }
  });

  app.post('/assign', requireInternalToken, async (req, res) => {
    const body = req.body || {};
    const document = String(body.document || '').trim();
    const requestId = body.requestId || null;

    if (!/^\d{6,12}$/.test(document)) {
      return res.status(400).json({
        ok: false,
        company,
        errorCode: 'INVALID_DOCUMENT',
        error: 'Documento inválido.',
      });
    }

    try {
      const result = await executeGuarded('assign', body, () =>
        executor({ document, requestId })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /assign en worker SuperFlex', {
        company,
        requestId,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
      });
    }
  });

  app.post('/reset-password', requireInternalToken, async (req, res) => {
    const body = req.body || {};
    const document = String(body.document || '').trim();
    const requestId = body.requestId || null;

    if (!/^\d{6,12}$/.test(document)) {
      return res.status(400).json({
        ok: false,
        company,
        errorCode: 'INVALID_DOCUMENT',
        error: 'Documento inválido.',
      });
    }

    try {
      const result = await executeGuarded('reset', body, () =>
        passwordResetExecutor({ document, requestId })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /reset-password en worker SuperFlex', {
        company,
        requestId,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
      });
    }
  });

  app.post('/user-status', requireInternalToken, async (req, res) => {
    const body = req.body || {};
    const document = String(body.document || '').trim();
    const active = body.active;
    const adoptIfAlreadyInactive = Boolean(body.adoptIfAlreadyInactive);
    const requestId = body.requestId || null;

    if (!/^\d{5,20}$/.test(document) || typeof active !== 'boolean') {
      return res.status(400).json({
        ok: false,
        company,
        errorCode: 'INVALID_USER_STATUS_PAYLOAD',
        error: 'Se requieren document numérico (5-20 dígitos) y active booleano.',
      });
    }

    try {
      const result = await executeGuarded('user-status', body, () =>
        userStatusExecutor({ document, active, adoptIfAlreadyInactive, requestId })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /user-status en worker SuperFlex', {
        company,
        requestId,
        document,
        active,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
      });
    }
  });

  app.post('/raffle/create-and-approve', requireInternalToken, async (req, res) => {
    const body = req.body || {};
    if (!body || !body.executionDate || !body.expectedLotteryCode || !body.nombre) {
      return res.status(400).json({
        ok: false,
        company,
        errorCode: 'INVALID_RAFFLE_PAYLOAD',
        error: 'Parámetros de rifa incompletos.',
      });
    }

    try {
      const result = await executeGuarded('raffle', body, () =>
        raffleExecutor({ payload: body })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /raffle/create-and-approve en worker SuperFlex', {
        company,
        executionDate: body.executionDate,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        failedStage: 'WORKER_TIMEOUT',
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
      });
    }
  });

  app.post('/pos-resource/change', requireInternalToken, async (req, res) => {
    const body = req.body || {};
    const posId = String(body.posId || '').trim();
    const operation = String(body.operation || '').trim().toUpperCase();
    const validOps = new Set(['MODEM', 'RADIO', 'CLARO', 'MOVISTAR', 'TIGO']);
    if (!posId || !/^[1-9]\d{0,9}$/.test(posId) || !validOps.has(operation)) {
      return res.status(400).json({
        ok: false,
        company,
        errorCode: 'INVALID_POS_RESOURCE_PAYLOAD',
        error: 'Se requieren posId numérico positivo y operation válida (MODEM, RADIO, CLARO, MOVISTAR o TIGO).',
      });
    }

    try {
      const result = await executeGuarded('posResource', body, () =>
        posResourceExecutor({
          company,
          posId,
          operation,
          messageId: body.messageId,
        })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /pos-resource/change en worker SuperFlex', {
        company,
        posId,
        operation,
        error: err.message,
      });
      return res.status(err.code === 'SUPERFLEX_TIMEOUT' ? 504 : 500).json({
        ok: false,
        company,
        posId,
        operation,
        errorCode: err.code || 'UNEXPECTED',
        error: err.message,
      });
    }
  });

  return app;
}

function startWorkerServer() {
  const port = config.superflex.worker.port || 3001;
  const company = config.superflex.worker.company || 'UNSET';
  const app = createWorkerApp();

  const server = app.listen(port, () => {
    logger.info('Worker SuperFlex iniciado', { company, port });
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Deteniendo worker SuperFlex', { company, signal });
    const forceTimer = setTimeout(() => {
      logger.warn('Forzando salida del worker SuperFlex tras timeout', { company });
      process.exit(1);
    }, 10000);
    if (forceTimer.unref) forceTimer.unref();

    server.close(async () => {
      try {
        await browser.closeBrowser();
      } catch (_) {
        /* ignore */
      }
      clearTimeout(forceTimer);
      process.exit(0);
    });
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

if (require.main === module) {
  startWorkerServer();
}

module.exports = { createWorkerApp, startWorkerServer };

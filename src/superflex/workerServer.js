'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { Mutex } = require('async-mutex');
const config = require('../config');
const logger = require('../logger').child('superflex.worker');
const trayClient = require('./trayClient');
const session = require('./session');
const browser = require('./browser');
const { executeAssignment } = require('./assignment');
const { executePasswordReset } = require('./passwordReset');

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
  const passwordResetExecutor = opts.passwordResetExecutor || executePasswordReset;
  const sess = opts.session || session;
  const mutex = new Mutex();

  const app = express();
  app.use(express.json());

  function requireInternalToken(req, res, next) {
    if (!internalToken) return next();
    const provided = req.headers['x-internal-token'] || '';
    if (!safeEqual(provided, internalToken)) {
      return res.status(401).json({ error: 'Token interno inválido' });
    }
    return next();
  }

  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      company: company || null,
      uptime: process.uptime(),
    });
  });

  app.get('/mac', requireInternalToken, async (req, res) => {
    const info = await tray.getMacInfo();
    const sessState = sess.getSessionState();
    res.json({
      company: company || null,
      trayReachable: info.reachable,
      mac: info.mac,
      macs: info.macs,
      estado: info.estado,
      sessionActive: !!sessState.sessionActive,
      user: user || null,
      error: info.error || null,
    });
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
      const result = await mutex.runExclusive(() =>
        executor({ document, requestId })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /assign en worker SuperFlex', {
        company,
        requestId,
        error: err.message,
      });
      return res.status(500).json({
        ok: false,
        company,
        errorCode: 'UNEXPECTED',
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
      const result = await mutex.runExclusive(() =>
        passwordResetExecutor({ document, requestId })
      );
      return res.json(result);
    } catch (err) {
      logger.error('Error ejecutando /reset-password en worker SuperFlex', {
        company,
        requestId,
        error: err.message,
      });
      return res.status(500).json({
        ok: false,
        company,
        errorCode: 'UNEXPECTED',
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

  async function shutdown(signal) {
    logger.info('Deteniendo worker SuperFlex', { company, signal });
    server.close(async () => {
      try {
        await browser.closeBrowser();
      } catch (_) {
        /* ignore */
      }
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return server;
}

if (require.main === module) {
  startWorkerServer();
}

module.exports = { createWorkerApp, startWorkerServer };

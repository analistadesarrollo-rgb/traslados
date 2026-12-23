'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const rootLogger = require('./logger');
const logger = rootLogger.child('main');
const { migrate } = require('./database/migrations');
const { closeDb } = require('./database');
const repo = require('./database/repository');
const { startServer } = require('./app');
const whatsapp = require('./whatsapp/client');
const handlers = require('./whatsapp/handlers');
const { startWorker } = require('./queue/worker');
const scheduler = require('./scheduler');
const paperInventoryMonitor = require('./services/paperInventoryMonitor');
const raffleScheduler = require('./services/raffleScheduler');
const cashClosingScheduler = require('./services/cashClosingScheduler');
const cashClosingService = require('./services/cashClosingService');
const carteraScheduler = require('./services/carteraScheduler');
const superflexMutex = require('./services/superflexMutex');
const automationBrowser = require('./automation/browser');

rootLogger.bindRepo(repo);

const args = process.argv.slice(2);
const modes = {
  web: args.includes('--web'),
  whatsapp: args.includes('--whatsapp'),
  worker: args.includes('--worker'),
};

if (!modes.web && !modes.whatsapp && !modes.worker) {
  modes.web = true;
  modes.whatsapp = true;
  modes.worker = true;
}

let sender = null;
let waClient = null;

function cleanupOldScreenshots(maxAgeDays = 30) {
  try {
    const dir = path.resolve(config.root, 'screenshots');
    if (!fs.existsSync(dir)) return 0;
    const cutoffMs = Date.now() - maxAgeDays * 86400 * 1000;
    let deleted = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoffMs) {
          fs.unlinkSync(full);
          deleted += 1;
        }
      } catch (_) {
        /* ignore */
      }
    }
    return deleted;
  } catch (_) {
    return 0;
  }
}

process.on('unhandledRejection', (reason) => {
  logger.error('Promise rejection no controlada', {
    error: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on('uncaughtException', (err) => {
  logger.fatal('Excepción no capturada en proceso principal', {
    error: err.message,
    stack: err.stack,
  });
  setTimeout(() => process.exit(1), 500).unref();
});

async function main() {
  logger.info('Iniciando Transfer Bot', { modes, env: config.env });

  const r = migrate();
  logger.info('Base de datos lista', { applied: r.applied });

  if (modes.worker) {
    const recovered = repo.recoverStaleSuperflexRequests();
    const recoveredRaffles = repo.recoverStaleRaffleExecutions();
    const recoveredPos = repo.recoverStalePosResourceRequests();
    const recoveredCashClosing = repo.recoverStaleCashClosingExecutions();
    if (
      (recovered && (recovered.papeleriaRecovered > 0 || recovered.passwordResetRecovered > 0)) ||
      recoveredRaffles > 0 ||
      recoveredPos > 0 ||
      recoveredCashClosing > 0
    ) {
      logger.warn('Solicitudes SuperFlex/BusinessNET huérfanas recuperadas tras reinicio', {
        ...recovered,
        raffleRecovered: recoveredRaffles,
        posResourceRecovered: recoveredPos,
        cashClosingRecovered: recoveredCashClosing,
      });
    }
    const prunedLogs = repo.pruneOldActivityLogs(30);
    const prunedShots = cleanupOldScreenshots(30);
    if (prunedLogs > 0 || prunedShots > 0) {
      logger.info('Mantenimiento inicial completado', { prunedLogs, prunedShots });
    }
  }

  let server = null;
  if (modes.web) {
    server = await startServer();
  }

  if (modes.whatsapp) {
    const wa = await whatsapp.startWhatsApp({
      onMessage: (msg, client, state) => handlers.handleIncomingMessage(msg, client, state),
    });
    sender = wa.sender;
    waClient = wa.client;
    global.__waState = wa.state;

    whatsapp.onQr((dataUrl, term) => {
      console.log('\n\x1b[33mEscanea el QR de WhatsApp:\x1b[0m\n');
      console.log(term);
      console.log('\nEl QR también se puede ver en el panel admin.\n');
    });
  }

  let worker = null;
  if (modes.worker) {
    worker = startWorker({ sender });
    worker.start();
    global.__workerRunning = true;
    // El planificador encola los traslados programados; el worker los ejecuta.
    scheduler.start();

    if (modes.whatsapp) {
      const sendToPhone = async (targetPhone, text) => {
        const cli = whatsapp.getCurrentClient() || waClient;
        if (!cli) throw new Error('Cliente WhatsApp no inicializado');
        const digits = String(targetPhone || '').replace(/[^0-9]/g, '');
        let targetChatId = `${digits}@c.us`;
        if (typeof cli.getNumberId === 'function') {
          const numberId = await cli.getNumberId(digits).catch(() => null);
          if (numberId && numberId._serialized) {
            targetChatId = numberId._serialized;
          }
        }
        await cli.sendMessage(targetChatId, text);
      };

      paperInventoryMonitor.start({
        isReady: () => Boolean(global.__waState && global.__waState.connected),
        sendToPhone,
      });

      cashClosingService.setWhatsappNotifier(async (targetPhone, text) => {
        if (!global.__waState || !global.__waState.connected) {
          throw new Error('WhatsApp no está conectado');
        }
        await sendToPhone(targetPhone, text);
      });
    }
    raffleScheduler.start();
    cashClosingScheduler.start();
    carteraScheduler.start();
  }

  logger.info('Transfer Bot arrancado correctamente');

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Deteniendo aplicación', { signal });

    const forceTimer = setTimeout(() => {
      logger.warn('Tiempo de espera de cierre agotado, forzando salida');
      process.exit(1);
    }, 15000);
    if (forceTimer.unref) forceTimer.unref();

    try {
      scheduler.stop();
      paperInventoryMonitor.stop();
      raffleScheduler.stop();
      cashClosingScheduler.stop();
      carteraScheduler.stop();
      if (worker) await worker.stop(10000);
      await superflexMutex.waitForIdle(10000);

      if (server) {
        await new Promise((resolve) => {
          server.close(() => resolve());
          if (typeof server.closeIdleConnections === 'function') {
            server.closeIdleConnections();
          }
        });
      }

      if (modes.whatsapp) {
        logger.info('Cerrando cliente de WhatsApp (sesión se guardará)');
        await whatsapp.stopWhatsApp();
        logger.info('Cliente de WhatsApp cerrado correctamente');
      } else if (waClient && typeof waClient.destroy === 'function') {
        await waClient.destroy().catch(() => {});
      }

      await automationBrowser.closeBrowser().catch(() => {});
      closeDb();
      if (typeof rootLogger.flushAndClose === 'function') {
        await rootLogger.flushAndClose();
      }
    } catch (err) {
      logger.error('Error durante apagado controlado', { error: err.message });
    } finally {
      clearTimeout(forceTimer);
    }
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal('Error fatal al arrancar', { error: err.message, stack: err.stack });
  process.exit(1);
});

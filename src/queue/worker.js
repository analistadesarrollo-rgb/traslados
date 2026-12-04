'use strict';

const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('worker');
const automation = require('../automation');
const transferService = require('../services/transferService');

/**
 * Worker de procesamiento de traslados.
 *
 * Extrae trabajos de la cola (job_queue), los procesa de forma SERIALIZADA
 * por documento (el lock atómico por documento de repository.claimNextJob
 * garantiza que dos traslados del mismo colocador nunca corran a la vez),
 * actualiza la solicitud atómicamente y envía la respuesta de WhatsApp.
 */

function startWorker(deps) {
  const sender = deps.sender;
  const executor =
    deps.transferExecutor ||
    ((jobPayload) =>
      automation.executeTransfer({
        document: jobPayload.document,
        branch: jobPayload.branch,
        requestId: jobPayload.requestId,
      }));

  const owner = `worker-${process.pid}-${Date.now()}`;
  let running = false;
  let stopRequested = false;
  let timer = null;
  let inFlightPromise = null;

  if (config.queue.concurrency > 1) {
    logger.warn(
      'WORKER_CONCURRENCY > 1 no está soportado con una sola sesión de navegador; usando concurrencia 1',
      { configured: config.queue.concurrency }
    );
  }

  logger.info('Worker iniciado', {
    owner,
    concurrency: 1,
    pollIntervalMs: config.queue.pollIntervalMs,
  });

  async function processOne() {
    const job = repo.claimNextJob(owner, config.queue.jobLeaseMs);
    if (!job) return false;

    const payload = safeParse(job.payload);
    const requestId = job.request_id;
    const execPayload = { ...payload, requestId };

    logger.info('Iniciando procesamiento de job', {
      jobId: job.id,
      requestId,
      document: job.document,
    });

    repo.updateTransferRequest(requestId, {
      status: 'PROCESSING',
      started_at: new Date().toISOString(),
    });
    if (payload.scheduleId) {
      try {
        repo.syncScheduleStatuses();
      } catch (_) {
        /* best-effort */
      }
    }

    let result;
    try {
      result = await executor(execPayload);
    } catch (err) {
      result = {
        ok: false,
        errorCode: 'UNEXPECTED',
        error: err.message || String(err),
      };
    }

    if (result && result.ok) {
      const done = repo.completeJobAndTransfer(job.id, requestId, owner, result);
      if (payload.scheduleId) {
        try {
          repo.syncScheduleStatuses();
        } catch (_) {
          /* best-effort */
        }
      }
      if (done.changed) {
        const tr = repo.getTransferRequestById(requestId);
        const reply = transferService.buildSuccessReply({
          document: tr.document,
          source_branch: result.sourceBranch,
          destination_branch: tr.destination_branch,
        });
        await notifyIfNeeded(sender, payload, reply);
        logger.info('Traslado realizado', { requestId, jobId: job.id });
      } else {
        logger.warn('Job ya fue reclamado/cerrado por otro owner; omitiendo notificación duplicada', {
          requestId,
          jobId: job.id,
        });
      }
    } else {
      const errMsg = (result && result.error) || 'Error inesperado';
      const failed = repo.failJobAndTransfer(job.id, requestId, owner, errMsg);
      if (payload.scheduleId) {
        try {
          repo.syncScheduleStatuses();
        } catch (_) {
          /* best-effort */
        }
      }
      if (failed.changed) {
        const tr = repo.getTransferRequestById(requestId);
        const reply = buildErrorReply(result || { error: errMsg }, tr);
        await notifyIfNeeded(sender, payload, reply);
        logger.info('Traslado fallido', {
          requestId,
          jobId: job.id,
          code: result && result.errorCode,
        });
      }
    }

    return true;
  }

  function scheduleNext(delayMs) {
    if (stopRequested) return;
    timer = setTimeout(tick, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function tick() {
    timer = null;
    if (stopRequested) return;
    const p = (async () => {
      try {
        const processed = await processOne();
        scheduleNext(processed ? 20 : config.queue.pollIntervalMs);
      } catch (err) {
        logger.error('Error en el tick del worker', { error: err.message });
        scheduleNext(config.queue.pollIntervalMs);
      }
    })();
    inFlightPromise = p;
    try {
      await p;
    } finally {
      if (inFlightPromise === p) inFlightPromise = null;
    }
  }

  function start() {
    if (running) return;
    stopRequested = false;
    running = true;
    tick();
  }

  function stop(timeoutMs = 10000) {
    stopRequested = true;
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    logger.info('Worker detenido (petición)');
    if (!inFlightPromise) return Promise.resolve();
    let deadline = null;
    return Promise.race([
      inFlightPromise.catch(() => {}),
      new Promise((resolve) => {
        deadline = setTimeout(resolve, timeoutMs);
        if (typeof deadline.unref === 'function') deadline.unref();
      }),
    ]).finally(() => {
      if (deadline) clearTimeout(deadline);
    });
  }

  return { start, stop, owner };
}

function safeParse(json) {
  try {
    return JSON.parse(json || '{}');
  } catch (_) {
    return {};
  }
}

function buildErrorReply(result, tr) {
  switch (result.errorCode) {
    case 'DOCUMENT_NOT_FOUND':
      return transferService.buildNoDocumentReply(tr.document);
    case 'NO_ACTIVE_SHIFT':
      return transferService.buildNoActiveShiftReply(tr.document);
    case 'MULTIPLE_ACTIVE_SHIFTS':
      return transferService.buildMultipleActiveReply(tr.document);
    case 'BRANCH_NOT_FOUND':
      return transferService.buildBranchNotFoundReply(tr.destination_branch);
    case 'NOT_IN_BRANCH':
      return transferService.buildNotInBranchReply(
        tr.document,
        (result.extra && result.extra.branch) || 'desconocida'
      );
    case 'AUTOMATION_NOT_CONFIGURED':
      return (
        '❌ El sistema de automatización aún no está configurado. Contacte al administrador.\n\n' +
        result.error
      );
    default:
      return transferService.buildFailureReply(tr, result.error);
  }
}

async function notifyIfNeeded(sender, payload, text) {
  if (payload.notify === false) return;
  const replyTo = payload.chatId || payload.phoneNumber;
  await safeSend(sender, replyTo, text);
}

function isSenderConnected(sender) {
  if (!sender) return false;
  if (typeof sender.connected === 'function') return !!sender.connected();
  return sender.connected !== false;
}

async function safeSend(sender, phone, text) {
  if (!sender || typeof sender.sendText !== 'function') {
    logger.warn('No hay sender de WhatsApp disponible, no se envió respuesta', { phone });
    return;
  }
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (!isSenderConnected(sender)) {
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      logger.warn('WhatsApp no conectado, respuesta pendiente no enviada', { phone });
      return;
    }
    try {
      await sender.sendText(phone, text);
      return;
    } catch (err) {
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      logger.error('Error al enviar respuesta de WhatsApp', { error: err.message, phone });
    }
  }
}

module.exports = { startWorker, buildErrorReply };

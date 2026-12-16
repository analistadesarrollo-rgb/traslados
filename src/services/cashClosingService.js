'use strict';

const path = require('node:path');
const { Mutex } = require('async-mutex');
const config = require('../config');
const repo = require('../database/repository');
const logger = require('../logger').child('cashClosingService');
const cashClosingAutomation = require('../automation/cashClosing');
const emailClient = require('./cashClosingEmailClient');

/**
 * Orquestador diario de cierre y apertura de cajas en BusinessNET
 * (SERVIRED / MULTIRED), captura de evidencia y notificación por Google Apps Script.
 */

const runMutex = new Mutex();
let whatsappNotifier = null;

function setWhatsappNotifier(fn) {
  whatsappNotifier = typeof fn === 'function' ? fn : null;
}

function normalizeColombiaPhone(raw) {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  return digits.length === 10 ? `57${digits}` : digits;
}

function buildWhatsAppConfirmationMessage({ closeDateDisplay, openDateDisplay, recipientsCount }) {
  return [
    '✅ *Cierre y Apertura de Cajas Completado*',
    '',
    `• Cierre realizado: ${closeDateDisplay} (SERVIRED y MULTIRED)`,
    `• Apertura realizada: ${openDateDisplay} (SERVIRED y MULTIRED)`,
    `• Reporte por correo: Enviado correctamente (${recipientsCount} destinatarios)`,
  ].join('\n');
}

/**
 * Envía confirmación secuencial por WhatsApp tras completarse BusinessNET y el correo.
 * Nunca propaga excepciones para proteger el estado SUCCESS del proceso principal.
 */
async function notifyCashClosingSuccessViaWhatsApp({
  closeDateDisplay,
  openDateDisplay,
  recipientsCount,
  phones,
  notifier,
}) {
  const sendFn = typeof notifier === 'function' ? notifier : whatsappNotifier;
  if (typeof sendFn !== 'function' || !Array.isArray(phones) || phones.length === 0) {
    return { sent: 0, skipped: true };
  }

  const message = buildWhatsAppConfirmationMessage({
    closeDateDisplay,
    openDateDisplay,
    recipientsCount,
  });

  let sent = 0;
  for (const rawPhone of phones) {
    const phone = normalizeColombiaPhone(rawPhone);
    if (!phone) continue;
    try {
      await sendFn(phone, message);
      sent += 1;
      logger.info('Confirmación WhatsApp de cierre de cajas enviada', { phone });
    } catch (err) {
      logger.warn('No se pudo enviar confirmación WhatsApp de cierre de cajas', {
        phone,
        error: err.message,
      });
    }
  }
  return { sent, skipped: false };
}

function getColombiaIsoDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function isoToDisplay(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Fecha ISO inválida: ${isoDate}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Calcula fecha de apertura (hoy Colombia) y fecha de cierre (ayer Colombia).
 * Usa aritmética pura sobre calendario UTC sin depender de horarios de verano.
 */
function computeCashClosingDates(now = new Date()) {
  const openDateIso = getColombiaIsoDate(now);
  const [y, m, d] = openDateIso.split('-').map((n) => Number.parseInt(n, 10));
  const prevUtc = new Date(Date.UTC(y, m - 1, d - 1));
  const closeDateIso = [
    String(prevUtc.getUTCFullYear()).padStart(4, '0'),
    String(prevUtc.getUTCMonth() + 1).padStart(2, '0'),
    String(prevUtc.getUTCDate()).padStart(2, '0'),
  ].join('-');

  return {
    executionDateIso: openDateIso,
    openDateIso,
    openDateDisplay: isoToDisplay(openDateIso),
    closeDateIso,
    closeDateDisplay: isoToDisplay(closeDateIso),
  };
}

function nowColombiaStamp() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

/**
 * Ejecuta el cierre del día anterior, apertura del día actual, validación final,
 * captura de pantalla y envío de correo vía Google Apps Script.
 */
async function executeCashClosing({
  now = new Date(),
  triggeredBy = 'manual',
  force = false,
  deps = {},
} = {}) {
  const stateRepo = deps.repo || repo;
  const automation = deps.automation || cashClosingAutomation;
  const mailer = deps.emailClient || emailClient;
  const cfg = deps.config || config.cashClosing;

  return runMutex.runExclusive(async () => {
    const dates = computeCashClosingDates(now);

    const existingSuccess = stateRepo.findSuccessfulCashClosingExecution(dates.executionDateIso);
    if (existingSuccess && !force) {
      logger.info('Cierre y apertura de cajas ya ejecutado hoy; omitiendo duplicado', {
        executionDateIso: dates.executionDateIso,
        existingId: existingSuccess.id,
        overallStatus: existingSuccess.overall_status,
      });
      return {
        ok: true,
        skippedDuplicate: true,
        executionId: existingSuccess.id,
        dates,
        overallStatus: existingSuccess.overall_status,
      };
    }

    const recipients = Array.isArray(cfg.emailRecipients) ? cfg.emailRecipients : [];
    const executionId = stateRepo.createCashClosingExecution({
      execution_date: dates.executionDateIso,
      close_date: dates.closeDateDisplay,
      open_date: dates.openDateDisplay,
      started_at: nowColombiaStamp(),
      email_recipients_count: recipients.length,
      overall_status: 'PROCESSING',
      triggered_by: triggeredBy,
    });

    const screenshotName = `cajas-${dates.executionDateIso}-exec-${executionId}.png`;
    const screenshotPath = path.join(
      cfg.screenshotsDir || path.resolve(config.root, './screenshots/cash-closing'),
      screenshotName
    );

    let flowRes;
    try {
      flowRes = await automation.executeCashClosingFlow({
        closeDateDisplay: dates.closeDateDisplay,
        openDateDisplay: dates.openDateDisplay,
        screenshotPath,
        credentials: cfg,
        zones: cfg.zones,
      });
    } catch (err) {
      flowRes = {
        ok: false,
        failedStage: 'UNEXPECTED',
        error: err.message,
      };
    }

    stateRepo.updateCashClosingExecution(executionId, {
      close_multired_status: flowRes.closeMultiredStatus || 'PENDING',
      close_servired_status: flowRes.closeServiredStatus || 'PENDING',
      close_daily_period_status: flowRes.closeDailyPeriodStatus || 'PENDING',
      close_zone_periods_status: flowRes.closeZonePeriodsStatus || 'PENDING',
      open_daily_period_status: flowRes.openDailyPeriodStatus || 'PENDING',
      open_servired_status: flowRes.openServiredStatus || 'PENDING',
      open_multired_status: flowRes.openMultiredStatus || 'PENDING',
      final_validation_status: flowRes.finalValidationStatus || 'PENDING',
      screenshot_path: flowRes.screenshotPath || null,
    });

    if (!flowRes.ok || flowRes.finalValidationStatus !== 'SUCCESS' || !flowRes.screenshotPath) {
      stateRepo.updateCashClosingExecution(executionId, {
        email_status: 'SKIPPED',
        overall_status: 'FAILED',
        failed_stage: flowRes.failedStage || 'BUSINESSNET',
        error_message: flowRes.error || 'El cierre o apertura en BusinessNET no pudo completarse.',
        completed_at: nowColombiaStamp(),
      });
      return {
        ok: false,
        executionId,
        dates,
        failedStage: flowRes.failedStage || 'BUSINESSNET',
        error: flowRes.error,
        overallStatus: 'FAILED',
      };
    }

    // Solo tras validación completa en BusinessNET y captura real se envía el correo
    const emailRes = await mailer.sendCashClosingReportEmail({
      closeDateDisplay: dates.closeDateDisplay,
      openDateDisplay: dates.openDateDisplay,
      executionDateIso: dates.executionDateIso,
      screenshotPath: flowRes.screenshotPath,
      recipients,
      appsScriptUrl: cfg.appsScriptUrl,
      appsScriptToken: cfg.appsScriptToken,
    });

    if (emailRes.ok) {
      const sentCount = emailRes.recipientsCount || recipients.length;
      stateRepo.updateCashClosingExecution(executionId, {
        email_status: 'SUCCESS',
        email_recipients_count: sentCount,
        email_sent_at: nowColombiaStamp(),
        email_error: null,
        overall_status: 'SUCCESS',
        failed_stage: null,
        error_message: null,
        completed_at: nowColombiaStamp(),
      });
      await notifyCashClosingSuccessViaWhatsApp({
        closeDateDisplay: dates.closeDateDisplay,
        openDateDisplay: dates.openDateDisplay,
        recipientsCount: sentCount,
        phones: cfg.whatsappNotifyPhones,
        notifier: deps.whatsappNotifier,
      });
      return {
        ok: true,
        executionId,
        dates,
        screenshotPath: flowRes.screenshotPath,
        overallStatus: 'SUCCESS',
        emailStatus: 'SUCCESS',
      };
    }

    stateRepo.updateCashClosingExecution(executionId, {
      email_status: 'FAILED',
      email_error: emailRes.error || 'Error enviando reporte vía Google Apps Script',
      overall_status: 'PARTIAL_EMAIL_FAILED',
      failed_stage: 'EMAIL_SEND',
      error_message: emailRes.error || 'Cierre y apertura exitosos, pero falló el envío del correo.',
      completed_at: nowColombiaStamp(),
    });
    return {
      ok: false,
      executionId,
      dates,
      screenshotPath: flowRes.screenshotPath,
      overallStatus: 'PARTIAL_EMAIL_FAILED',
      emailStatus: 'FAILED',
      failedStage: 'EMAIL_SEND',
      error: emailRes.error,
    };
  });
}

/**
 * Reintenta únicamente el envío del correo para una ejecución cuya validación
 * en BusinessNET ya fue exitosa y cuenta con captura de pantalla.
 */
async function resendReportEmail(executionId, { deps = {} } = {}) {
  const stateRepo = deps.repo || repo;
  const mailer = deps.emailClient || emailClient;
  const cfg = deps.config || config.cashClosing;

  const execRow = stateRepo.getCashClosingExecutionById(executionId);
  if (!execRow) {
    return { ok: false, notFound: true, error: 'Ejecución no encontrada.' };
  }
  if (execRow.final_validation_status !== 'SUCCESS') {
    return {
      ok: false,
      invalidState: true,
      error: 'Solo se puede reenviar el correo cuando el cierre y apertura en BusinessNET finalizaron con validación exitosa.',
    };
  }
  if (!execRow.screenshot_path) {
    return {
      ok: false,
      invalidState: true,
      error: 'La ejecución no tiene captura de pantalla asociada.',
    };
  }

  const recipients = Array.isArray(cfg.emailRecipients) ? cfg.emailRecipients : [];
  const emailRes = await mailer.sendCashClosingReportEmail({
    closeDateDisplay: execRow.close_date,
    openDateDisplay: execRow.open_date,
    executionDateIso: execRow.execution_date,
    screenshotPath: execRow.screenshot_path,
    recipients,
    appsScriptUrl: cfg.appsScriptUrl,
    appsScriptToken: cfg.appsScriptToken,
  });

  if (emailRes.ok) {
    const sentCount = emailRes.recipientsCount || recipients.length;
    stateRepo.updateCashClosingExecution(execRow.id, {
      email_status: 'SUCCESS',
      email_recipients_count: sentCount,
      email_sent_at: nowColombiaStamp(),
      email_error: null,
      overall_status: 'SUCCESS',
      failed_stage: null,
      error_message: null,
    });
    await notifyCashClosingSuccessViaWhatsApp({
      closeDateDisplay: execRow.close_date,
      openDateDisplay: execRow.open_date,
      recipientsCount: sentCount,
      phones: cfg.whatsappNotifyPhones,
      notifier: deps.whatsappNotifier,
    });
    return {
      ok: true,
      executionId: execRow.id,
      emailStatus: 'SUCCESS',
      overallStatus: 'SUCCESS',
      recipientsCount: sentCount,
    };
  }

  stateRepo.updateCashClosingExecution(execRow.id, {
    email_status: 'FAILED',
    email_error: emailRes.error || 'Error enviando reporte vía Google Apps Script',
    overall_status: 'PARTIAL_EMAIL_FAILED',
    failed_stage: 'EMAIL_SEND',
    error_message: emailRes.error || 'Error enviando correo.',
  });
  return {
    ok: false,
    executionId: execRow.id,
    emailStatus: 'FAILED',
    overallStatus: 'PARTIAL_EMAIL_FAILED',
    error: emailRes.error,
  };
}

module.exports = {
  getColombiaIsoDate,
  computeCashClosingDates,
  executeCashClosing,
  resendReportEmail,
  setWhatsappNotifier,
  notifyCashClosingSuccessViaWhatsApp,
};

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../logger').child('cashClosingEmailClient');

/**
 * Cliente HTTP hacia Google Apps Script Web App para el envío automático
 * del correo diario de cierre y apertura de cajas con captura inline.
 */

async function sendCashClosingReportEmail({
  closeDateDisplay,
  openDateDisplay,
  executionDateIso,
  screenshotPath,
  recipients = config.cashClosing.emailRecipients,
  appsScriptUrl = config.cashClosing.appsScriptUrl,
  appsScriptToken = config.cashClosing.appsScriptToken,
  timeoutMs = 45000,
  fetchImpl = global.fetch,
} = {}) {
  const cleanUrl = String(appsScriptUrl || '').trim();
  const cleanToken = String(appsScriptToken || '').trim();
  const list = Array.isArray(recipients)
    ? recipients.map((r) => String(r || '').trim()).filter(Boolean)
    : [];

  if (!cleanUrl) {
    return { ok: false, error: 'CASH_CLOSING_APPS_SCRIPT_URL no configurada en .env' };
  }
  if (!cleanToken) {
    return { ok: false, error: 'CASH_CLOSING_APPS_SCRIPT_TOKEN no configurada en .env' };
  }
  if (list.length === 0) {
    return { ok: false, error: 'No hay destinatarios configurados en CASH_CLOSING_EMAIL_TO' };
  }
  if (!screenshotPath || !fs.existsSync(screenshotPath)) {
    return { ok: false, error: 'La captura de pantalla no existe en disco para adjuntar al correo' };
  }

  const imageBuffer = fs.readFileSync(screenshotPath);
  const imageBase64 = imageBuffer.toString('base64');
  const ext = path.extname(screenshotPath).toLowerCase();
  const imageMimeType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
  const subject = `Reporte diario de cierre y apertura de cajas - ${openDateDisplay}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(cleanUrl, {
      method: 'POST',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        token: cleanToken,
        action: 'send_cash_closing_report',
        executionDateIso,
        closeDateDisplay,
        openDateDisplay,
        status: 'SUCCESS',
        to: list,
        subject,
        imageBase64,
        imageMimeType,
        imageFileName: path.basename(screenshotPath),
      }),
    });

    const rawText = await res.text().catch(() => '');
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      parsed = null;
    }

    if (!res.ok) {
      const msg =
        (parsed && parsed.error) || `HTTP ${res.status} desde Google Apps Script`;
      logger.error('Error HTTP enviando correo por Google Apps Script', {
        status: res.status,
        error: msg,
      });
      return { ok: false, status: res.status, error: msg };
    }

    if (parsed && parsed.ok === false) {
      const msg = parsed.error || 'Google Apps Script devolvió ok=false';
      logger.error('Google Apps Script rechazó el envío del correo', { error: msg });
      return { ok: false, status: res.status, error: msg };
    }

    if (!parsed) {
      return {
        ok: false,
        status: res.status,
        error: 'Respuesta inesperada (no JSON) desde Google Apps Script. Verifique implementación pública y permisos.',
      };
    }

    logger.info('Correo de cierre/apertura de cajas enviado correctamente vía Google Apps Script', {
      executionDateIso,
      recipientsCount: list.length,
    });
    return {
      ok: true,
      status: res.status,
      recipientsCount: list.length,
      response: parsed,
    };
  } catch (err) {
    const msg =
      err && err.name === 'AbortError'
        ? `Tiempo de espera agotado (${timeoutMs} ms) comunicando con Google Apps Script`
        : err.message;
    logger.error('Fallo comunicando con Google Apps Script', { error: msg });
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  sendCashClosingReportEmail,
};

'use strict';

process.env.DB_FILE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Duplex } = require('node:stream');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const auth = require('../src/auth');
const { createApp } = require('../src/app');
const cashClosingService = require('../src/services/cashClosingService');
const cashClosingScheduler = require('../src/services/cashClosingScheduler');
const emailClient = require('../src/services/cashClosingEmailClient');

let app;
let tmpDir;

function dispatch(expressApp, method, url, { headers = {}, rawBody = null, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr =
      rawBody === null || rawBody === undefined
        ? null
        : typeof rawBody === 'string'
        ? rawBody
        : JSON.stringify(rawBody);

    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    socket.remoteAddress = '127.0.0.1';

    const req = new http.IncomingMessage(socket);
    req.url = url;
    req.method = method.toUpperCase();
    req.headers = { host: 'localhost:3000' };
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    if (bodyStr !== null) {
      req.headers['content-type'] = contentType;
      req.headers['content-length'] = String(Buffer.byteLength(bodyStr));
    }

    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    const originalEnd = res.end.bind(res);
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (_) {}
      resolve({ status: res.statusCode, text, body: json });
      return originalEnd();
    };
    res.on('error', reject);

    expressApp.handle(req, res, (err) => {
      if (err) reject(err);
    });

    if (bodyStr !== null) {
      req.push(bodyStr);
    }
    req.push(null);
  });
}

before(() => {
  migrate();
  app = createApp();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cash-closing-test-'));
});

after(() => {
  closeDb();
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM cash_closing_executions;');
  db.exec("DELETE FROM app_settings WHERE key = 'cash_closing_auto_enabled';");
});

test('computeCashClosingDates calcula día anterior y actual en America/Bogota correctamente', () => {
  // 2026-03-01 06:30 COT = 2026-03-01T11:30:00Z -> debe cerrar 28/02/2026 (no bisiesto)
  const mar1 = cashClosingService.computeCashClosingDates(new Date('2026-03-01T11:30:00Z'));
  assert.equal(mar1.executionDateIso, '2026-03-01');
  assert.equal(mar1.openDateDisplay, '01/03/2026');
  assert.equal(mar1.closeDateDisplay, '28/02/2026');

  // 2026-12-03 23:30 COT = 2026-12-04T04:30:00Z (medianoche ya pasó en UTC pero sigue siendo 03/12 en Colombia)
  const lateCot = cashClosingService.computeCashClosingDates(new Date('2026-12-04T04:30:00Z'));
  assert.equal(lateCot.executionDateIso, '2026-12-03');
  assert.equal(lateCot.openDateDisplay, '03/12/2026');
  assert.equal(lateCot.closeDateDisplay, '02/12/2026');

  // Cambio de año: 01/01/2027 06:30 COT -> cierra 31/12/2026
  const jan1 = cashClosingService.computeCashClosingDates(new Date('2027-01-01T11:30:00Z'));
  assert.equal(jan1.openDateDisplay, '01/01/2027');
  assert.equal(jan1.closeDateDisplay, '31/12/2026');
});

test('executeCashClosing completa flujo, previene duplicados y soporta reenvío exclusivo de correo', async () => {
  let automationCalls = 0;
  let mailCalls = 0;
  let failMail = true;

  const fakeAutomation = {
    async executeCashClosingFlow({ screenshotPath }) {
      automationCalls += 1;
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, Buffer.from('fake-png-content'));
      return {
        ok: true,
        closeMultiredStatus: 'SUCCESS',
        closeServiredStatus: 'SUCCESS',
        closeDailyPeriodStatus: 'SUCCESS',
        closeZonePeriodsStatus: 'SUCCESS',
        openDailyPeriodStatus: 'SUCCESS',
        openServiredStatus: 'SUCCESS',
        openMultiredStatus: 'SUCCESS',
        finalValidationStatus: 'SUCCESS',
        screenshotPath,
      };
    },
  };

  const fakeMailer = {
    async sendCashClosingReportEmail({ openDateDisplay, recipients }) {
      mailCalls += 1;
      if (failMail) {
        return { ok: false, error: 'HTTP 500 simulado desde GAS' };
      }
      return { ok: true, recipientsCount: recipients.length, openDateDisplay };
    },
  };

  const fakeCfg = {
    screenshotsDir: tmpDir,
    appsScriptUrl: 'https://script.google.com/macros/s/test/exec',
    appsScriptToken: 'tok-test',
    emailRecipients: ['uno@test.com', 'dos@test.com'],
    zones: {
      MULTIRED: { code: '39627', name: 'MULTIRED' },
      SERVIRED: { code: '39628', name: 'SERVIRED' },
    },
  };

  // 1) Falla envío de correo -> BusinessNET queda guardado, email FAILED, overall PARTIAL_EMAIL_FAILED
  const r1 = await cashClosingService.executeCashClosing({
    now: new Date('2026-12-15T11:30:00Z'),
    triggeredBy: 'test',
    deps: { repo, automation: fakeAutomation, emailClient: fakeMailer, config: fakeCfg },
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.overallStatus, 'PARTIAL_EMAIL_FAILED');
  assert.equal(r1.failedStage, 'EMAIL_SEND');
  assert.equal(automationCalls, 1);
  assert.equal(mailCalls, 1);

  // 2) No vuelve a ejecutar BusinessNET en el mismo día si ya está PARTIAL_EMAIL_FAILED/SUCCESS
  const rDup = await cashClosingService.executeCashClosing({
    now: new Date('2026-12-15T11:45:00Z'),
    triggeredBy: 'scheduler',
    deps: { repo, automation: fakeAutomation, emailClient: fakeMailer, config: fakeCfg },
  });
  assert.equal(rDup.skippedDuplicate, true);
  assert.equal(automationCalls, 1);

  // 3) Reenviar únicamente correo actualiza a SUCCESS sin volver a abrir/cerrar cajas
  failMail = false;
  const rResend = await cashClosingService.resendReportEmail(r1.executionId, {
    deps: { repo, emailClient: fakeMailer, config: fakeCfg },
  });
  assert.equal(rResend.ok, true);
  assert.equal(rResend.overallStatus, 'SUCCESS');
  assert.equal(automationCalls, 1);
  assert.equal(mailCalls, 2);

  const row = repo.getCashClosingExecutionById(r1.executionId);
  assert.equal(row.overall_status, 'SUCCESS');
  assert.equal(row.email_status, 'SUCCESS');
  assert.equal(row.email_recipients_count, 2);
});

test('executeCashClosing detiene correo si falla BusinessNET en etapa de cierre', async () => {
  let mailCalled = false;
  const fakeAutomation = {
    async executeCashClosingFlow() {
      return {
        ok: false,
        closeMultiredStatus: 'SUCCESS',
        closeServiredStatus: 'FAILED',
        closeDailyPeriodStatus: 'PENDING',
        closeZonePeriodsStatus: 'PENDING',
        openDailyPeriodStatus: 'PENDING',
        openServiredStatus: 'PENDING',
        openMultiredStatus: 'PENDING',
        finalValidationStatus: 'PENDING',
        screenshotPath: null,
        failedStage: 'CLOSE_SERVIRED',
        error: 'Error simulado en SERVIRED',
      };
    },
  };
  const fakeMailer = {
    async sendCashClosingReportEmail() {
      mailCalled = true;
      return { ok: true };
    },
  };

  const out = await cashClosingService.executeCashClosing({
    now: new Date('2026-12-16T11:30:00Z'),
    triggeredBy: 'test',
    deps: {
      repo,
      automation: fakeAutomation,
      emailClient: fakeMailer,
      config: { screenshotsDir: tmpDir, emailRecipients: ['a@test.com'], zones: {} },
    },
  });
  assert.equal(out.ok, false);
  assert.equal(out.failedStage, 'CLOSE_SERVIRED');
  assert.equal(mailCalled, false);
  const row = repo.getCashClosingExecutionById(out.executionId);
  assert.equal(row.email_status, 'SKIPPED');
  assert.equal(row.overall_status, 'FAILED');
});

test('cashClosingScheduler respeta horario 06:30 COT, interruptor en BD y no duplica', async () => {
  // 06:15 COT = 11:15 UTC -> antes de 06:30
  const early = await cashClosingScheduler.runTickOnce({
    now: new Date('2026-12-17T11:15:00Z'),
    stateRepo: repo,
    options: { enabled: true, schedulerTime: '06:30' },
  });
  assert.equal(early.skipped, true);
  assert.equal(early.reason, 'before_schedule_time');

  // Interruptor desactivado en BD
  repo.setAppSetting('cash_closing_auto_enabled', '0', 'admin');
  const disabledRes = await cashClosingScheduler.runTickOnce({
    now: new Date('2026-12-17T11:35:00Z'),
    stateRepo: repo,
    options: { schedulerTime: '06:30' },
  });
  assert.equal(disabledRes.skipped, true);
  assert.equal(disabledRes.reason, 'disabled');

  // Reactivar y ejecutar a las 06:35 COT
  repo.setAppSetting('cash_closing_auto_enabled', '1', 'admin');
  let called = 0;
  const fakeService = {
    getColombiaIsoDate: cashClosingService.getColombiaIsoDate,
    async executeCashClosing() {
      called += 1;
      return { ok: true };
    },
  };
  const okRes = await cashClosingScheduler.runTickOnce({
    now: new Date('2026-12-17T11:35:00Z'),
    stateRepo: repo,
    service: fakeService,
    options: { schedulerTime: '06:30' },
  });
  assert.equal(okRes.skipped, false);
  assert.equal(called, 1);
});

test('cashClosingEmailClient envía payload JSON con imagen Base64 y asunto esperado', async () => {
  const shotPath = path.join(tmpDir, 'sample.png');
  fs.writeFileSync(shotPath, Buffer.from('PNGDATA'));

  let captured = null;
  const fakeFetch = async (url, init) => {
    captured = { url, method: init.method, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ ok: true, recipientsCount: 11 });
      },
    };
  };

  const res = await emailClient.sendCashClosingReportEmail({
    closeDateDisplay: '02/12/2026',
    openDateDisplay: '03/12/2026',
    executionDateIso: '2026-12-03',
    screenshotPath: shotPath,
    recipients: ['a@test.com', 'b@test.com'],
    appsScriptUrl: 'https://script.google.com/macros/s/demo/exec',
    appsScriptToken: 'secret-tok',
    fetchImpl: fakeFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(captured.body.token, 'secret-tok');
  assert.equal(captured.body.subject, 'Reporte diario de cierre y apertura de cajas - 03/12/2026');
  assert.equal(captured.body.closeDateDisplay, '02/12/2026');
  assert.equal(captured.body.openDateDisplay, '03/12/2026');
  assert.deepEqual(captured.body.to, ['a@test.com', 'b@test.com']);
  assert.equal(captured.body.imageBase64, Buffer.from('PNGDATA').toString('base64'));
});

test('API /api/cash-closing/* valida roles, interruptor y listados', async () => {
  const adminHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  const { hash, salt } = auth.hashPassword('schedpass1');
  repo.createUser({
    username: 'sched.cajas',
    password_hash: hash,
    password_salt: salt,
    role: 'scheduler',
    display_name: 'Programador',
    enabled: 1,
    created_by: 'admin',
  });
  const schedHeader = 'Basic ' + Buffer.from('sched.cajas:schedpass1').toString('base64');

  const rForbidden = await dispatch(app, 'GET', '/api/cash-closing/settings', {
    headers: { authorization: schedHeader },
  });
  assert.equal(rForbidden.status, 403);

  const rBad = await dispatch(app, 'PUT', '/api/cash-closing/settings', {
    headers: { authorization: adminHeader },
    rawBody: { autoEnabled: 'yes' },
  });
  assert.equal(rBad.status, 400);

  const rOff = await dispatch(app, 'PUT', '/api/cash-closing/settings', {
    headers: { authorization: adminHeader },
    rawBody: { autoEnabled: false },
  });
  assert.equal(rOff.status, 200);
  assert.equal(rOff.body.autoEnabled, false);

  const rSettings = await dispatch(app, 'GET', '/api/cash-closing/settings', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rSettings.status, 200);
  assert.equal(rSettings.body.autoEnabled, false);
  assert.equal(rSettings.body.schedulerTime, '06:30');
  assert.equal(rSettings.body.recipientsCount, 15);

  const rExecs = await dispatch(app, 'GET', '/api/cash-closing/executions', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rExecs.status, 200);
  assert.equal(Array.isArray(rExecs.body.items), true);
});

test('executeCashClosing envía confirmación WhatsApp en orden secuencial tras éxito de correo y tolera fallos', async () => {
  const sentLog = [];
  let failEmail = true;
  let failFirstPhone = false;

  const fakeAutomation = {
    async executeCashClosingFlow({ screenshotPath }) {
      fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
      fs.writeFileSync(screenshotPath, Buffer.from('fake-png-content'));
      return {
        ok: true,
        closeMultiredStatus: 'SUCCESS',
        closeServiredStatus: 'SUCCESS',
        closeDailyPeriodStatus: 'SUCCESS',
        closeZonePeriodsStatus: 'SUCCESS',
        openDailyPeriodStatus: 'SUCCESS',
        openServiredStatus: 'SUCCESS',
        openMultiredStatus: 'SUCCESS',
        finalValidationStatus: 'SUCCESS',
        screenshotPath,
      };
    },
  };

  const fakeMailer = {
    async sendCashClosingReportEmail({ recipients }) {
      if (failEmail) return { ok: false, error: 'Fallo correo' };
      return { ok: true, recipientsCount: recipients.length };
    },
  };

  const fakeWhatsappNotifier = async (phone, text) => {
    if (failFirstPhone && phone === '573174420518') {
      throw new Error('Error simulado en primer número');
    }
    sentLog.push({ phone, text });
  };

  const fakeCfg = {
    screenshotsDir: tmpDir,
    appsScriptUrl: 'https://script.google.com/macros/s/test/exec',
    appsScriptToken: 'tok-test',
    emailRecipients: ['a@test.com', 'b@test.com'],
    whatsappNotifyPhones: ['3174420518', '3183663283'],
    zones: {
      MULTIRED: { code: '39627', name: 'MULTIRED' },
      SERVIRED: { code: '39628', name: 'SERVIRED' },
    },
  };

  // 1) Si falla el correo, NO envía confirmación por WhatsApp
  const resFailMail = await cashClosingService.executeCashClosing({
    now: new Date('2026-12-17T11:30:00Z'),
    triggeredBy: 'test',
    deps: {
      repo,
      automation: fakeAutomation,
      emailClient: fakeMailer,
      whatsappNotifier: fakeWhatsappNotifier,
      config: fakeCfg,
    },
  });
  assert.equal(resFailMail.ok, false);
  assert.equal(sentLog.length, 0);

  // 2) Al reenviar el correo con éxito, envía WhatsApp en el orden exacto: 3174420518 -> 3183663283
  failEmail = false;
  const resResend = await cashClosingService.resendReportEmail(resFailMail.executionId, {
    deps: {
      repo,
      emailClient: fakeMailer,
      whatsappNotifier: fakeWhatsappNotifier,
      config: fakeCfg,
    },
  });
  assert.equal(resResend.ok, true);
  assert.deepEqual(
    sentLog.map((x) => x.phone),
    ['573174420518', '573183663283']
  );
  assert.match(sentLog[0].text, /16\/12\/2026/);
  assert.match(sentLog[0].text, /17\/12\/2026/);
  assert.match(sentLog[0].text, /2 destinatarios/);

  // 3) Si falla el envío al primer número, igual intenta el segundo y el flujo sigue en SUCCESS
  sentLog.length = 0;
  failFirstPhone = true;
  const resFull = await cashClosingService.executeCashClosing({
    now: new Date('2026-12-18T11:30:00Z'),
    triggeredBy: 'scheduler',
    deps: {
      repo,
      automation: fakeAutomation,
      emailClient: fakeMailer,
      whatsappNotifier: fakeWhatsappNotifier,
      config: fakeCfg,
    },
  });
  assert.equal(resFull.ok, true);
  assert.equal(resFull.overallStatus, 'SUCCESS');
  assert.equal(resFull.emailStatus, 'SUCCESS');
  assert.deepEqual(
    sentLog.map((x) => x.phone),
    ['573183663283']
  );
});

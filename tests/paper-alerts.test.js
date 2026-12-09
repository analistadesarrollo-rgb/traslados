'use strict';

process.env.DB_FILE = ':memory:';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const inventoryCalculator = require('../src/superflex/inventoryCalculator');
const paperAlertService = require('../src/services/paperAlertService');
const paperInventoryMonitor = require('../src/services/paperInventoryMonitor');
const papeleriaService = require('../src/services/papeleriaService');

before(() => {
  migrate();
  repo.addAllowedNumber('573001112233', 'Emilse Perlaza - SERVIRED');
  repo.addAllowedNumber('573009998877', 'Juan David Garzón - MULTIRED');
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM paper_inventory_alert_logs');
  db.exec('DELETE FROM paper_inventory_alert_state');
});

after(() => {
  closeDb();
});

test('inventoryCalculator calcula rollos de ROLLO, CAJA (por rango y fallback) y suma múltiples registros', () => {
  assert.equal(
    inventoryCalculator.computeRecordRolls({
      unitDetected: 'ROLLO',
      availableQuantity: '148',
    }),
    148
  );

  // CAJA con rango exacto 0005352501..0005452500 = 100,000 tiquetes / 500 = 200 rollos
  assert.equal(
    inventoryCalculator.computeRecordRolls({
      unitDetected: 'CAJA',
      availableQuantity: '1',
      numeroInicial: '0005352501',
      numeroFinal: '0005452500',
    }),
    200
  );

  // CAJA sin rango válido usa fallback rollsPerBox
  assert.equal(
    inventoryCalculator.computeRecordRolls(
      { unitDetected: 'CAJA', availableQuantity: '1' },
      { rollsPerBox: 180 }
    ),
    180
  );

  const summary = inventoryCalculator.summarizeInventory([
    {
      unitDetected: 'CAJA',
      availableQuantity: '1',
      numeroInicial: '0005352501',
      numeroFinal: '0005452500',
    },
    { unitDetected: 'ROLLO', availableQuantity: '7' },
  ]);
  assert.equal(summary.totalRolls, 207);
  assert.equal(summary.rowCount, 2);
  assert.equal(inventoryCalculator.computePostAssignmentRolls(25, 5), 20);
  assert.equal(inventoryCalculator.computePostAssignmentRolls(3, 5), 0);
});

test('Escenarios 1 y 2: normal (>20) no alerta; llegar a <=20 envía secuencialmente 1 vez en orden exacto', async () => {
  const events = [];
  const baseOpts = {
    sendDelayMs: 5000,
    retryDelayMs: 1000,
    sleep: async (ms) => {
      events.push(`sleep:${ms}`);
    },
  };
  const sendToPhone = async (phone, text) => {
    events.push(`send:${phone}`);
    assert.match(text, /SERVIRED/);
    assert.match(text, /20 rollos disponibles/);
  };

  // Escenario 1: 100 rollos -> sin alerta
  const normal = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 100,
    confirmed: true,
    sendToPhone,
    options: baseOpts,
  });
  assert.equal(normal.action, 'normal');
  assert.equal(events.length, 0);

  // Escenario 2: baja a 20 rollos -> alerta única secuencial
  const low = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 20,
    confirmed: true,
    sendToPhone,
    options: baseOpts,
  });
  assert.equal(low.action, 'alert_queued');
  assert.equal(low.alertType, 'LOW_INVENTORY');
  await low.deliveryPromise;

  assert.deepEqual(events, [
    'send:573174420518',
    'sleep:5000',
    'send:573183663283',
    'sleep:5000',
    'send:573102422464',
  ]);

  // Solicitud siguiente baja a 15 -> NO repite alerta
  const repeat = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 15,
    confirmed: true,
    sendToPhone,
    options: baseOpts,
  });
  assert.equal(repeat.action, 'duplicate_suppressed');

  const logs = repo.listPaperAlertLogs({ company: 'SERVIRED' });
  assert.equal(logs.length, 3);
  assert.ok(logs.every((l) => l.status === 'SENT' && l.available_rolls === 20));
});

test('Escenarios 3, 4 y 5: agotamiento único en 10 solicitudes, independencia entre empresas y recuperación', async () => {
  const sent = [];
  const opts = { sendDelayMs: 10, retryDelayMs: 10, sleep: async () => {} };
  const sendToPhone = async (phone, text) => {
    sent.push({ phone, text });
  };

  // 10 solicitudes consecutivas con MULTIRED agotada -> 1 sola alerta (3 mensajes)
  for (let i = 0; i < 10; i += 1) {
    const res = await paperAlertService.evaluateAndNotify({
      company: 'MULTIRED',
      availableRolls: 0,
      confirmed: true,
      sendToPhone,
      options: opts,
    });
    if (res.deliveryPromise) await res.deliveryPromise;
  }
  assert.equal(sent.length, 3);
  assert.ok(sent.every((m) => m.text.includes('MULTIRED') && m.text.includes('PAPELERÍA AGOTADA')));

  // SERVIRED independiente: sigue normal y luego cae a 10 -> dispara alerta SERVIRED
  const srv = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 10,
    confirmed: true,
    sendToPhone,
    options: opts,
  });
  await srv.deliveryPromise;
  assert.equal(sent.length, 6);

  // Recuperación de MULTIRED > 20 -> restablece banderas para un nuevo ciclo
  const rec = await paperAlertService.evaluateAndNotify({
    company: 'MULTIRED',
    availableRolls: 50,
    confirmed: true,
    sendToPhone,
    options: opts,
  });
  assert.equal(rec.action, 'recovered');

  const nextLow = await paperAlertService.evaluateAndNotify({
    company: 'MULTIRED',
    availableRolls: 18,
    confirmed: true,
    sendToPhone,
    options: opts,
  });
  assert.equal(nextLow.action, 'alert_queued');
  await nextLow.deliveryPromise;
  assert.equal(sent.length, 9);
});

test('Caída directa >20 a 0 envía únicamente EXHAUSTED y reintento parcial no duplica exitosos', async () => {
  let failOnceForSecond = true;
  const attemptsByPhone = {};
  const opts = { sendDelayMs: 5, retryDelayMs: 5, maxRetries: 3, sleep: async () => {} };

  const res = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 0,
    confirmed: true,
    sendToPhone: async (phone) => {
      attemptsByPhone[phone] = (attemptsByPhone[phone] || 0) + 1;
      if (phone === '573183663283' && failOnceForSecond) {
        failOnceForSecond = false;
        throw new Error('Timeout WhatsApp temporal');
      }
    },
    options: opts,
  });
  assert.equal(res.alertType, 'EXHAUSTED');
  await res.deliveryPromise;

  // 1ero y 3ero solo 1 intento; 2do 2 intentos (reintento controlado)
  assert.equal(attemptsByPhone['573174420518'], 1);
  assert.equal(attemptsByPhone['573183663283'], 2);
  assert.equal(attemptsByPhone['573102422464'], 1);

  // Si luego vuelve con <= 20 antes de recuperarse (>20), sigue sin disparar doble
  const logs = repo.listPaperAlertLogsByEvent(res.alertEventId);
  assert.ok(logs.every((l) => l.status === 'SENT'));
});

test('Errores de conexión/sesión no disparan alertas ni afectan papeleriaService', async () => {
  const unconfirmed = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 0,
    confirmed: false,
    sendToPhone: async () => {
      throw new Error('No debe enviarse');
    },
  });
  assert.equal(unconfirmed.action, 'ignored');

  const alertsTriggered = [];
  const fakeAlertService = {
    async evaluateAndNotify(args) {
      alertsTriggered.push(args);
      return { action: 'alert_queued', deliveryPromise: Promise.resolve() };
    },
  };

  // Falla de red -> NO evalúa alertas
  const netFail = await papeleriaService.handleIncoming({
    messageId: 'PA-NET-FAIL',
    phoneNumber: '573001112233',
    rawMessage: 'asignar papeleria\n38668841',
    client: {
      async assignPapeleria() {
        return { ok: false, errorCode: 'SUPERFLEX_UNREACHABLE', error: 'timeout' };
      },
    },
    alertService: fakeAlertService,
  });
  await netFail.completionPromise;
  assert.equal(alertsTriggered.length, 0);

  // Éxito con inventario <= 20 -> sí evalúa alerta con valor exacto
  const okLow = await papeleriaService.handleIncoming({
    messageId: 'PA-OK-LOW',
    phoneNumber: '573001112233',
    rawMessage: 'asignar papeleria\n38668841',
    client: {
      async assignPapeleria() {
        return {
          ok: true,
          company: 'SERVIRED',
          document: '38668841',
          mac: '02:42:AC:19:01:01',
          paper: { unitDetected: 'ROLLO', quantityAssigned: 5 },
          inventory: { confirmed: true, beforeRolls: 25, availableRolls: 20, rowCount: 1 },
        };
      },
    },
    alertService: fakeAlertService,
  });
  await okLow.completionPromise;
  assert.equal(alertsTriggered.length, 1);
  assert.equal(alertsTriggered[0].availableRolls, 20);
  assert.equal(alertsTriggered[0].confirmed, true);

  // Agotamiento confirmado -> sí evalúa alerta con 0
  const noPaper = await papeleriaService.handleIncoming({
    messageId: 'PA-NO-PAPER',
    phoneNumber: '573009998877',
    rawMessage: 'asignar papeleria\n29583747',
    client: {
      async assignPapeleria() {
        return {
          ok: false,
          errorCode: 'NO_PAPER_AVAILABLE',
          error: 'No hay papelería disponible para asignar.',
          inventory: { confirmed: true, availableRolls: 0, rowCount: 0 },
        };
      },
    },
    alertService: fakeAlertService,
  });
  await noPaper.completionPromise;
  assert.equal(alertsTriggered.length, 2);
  assert.equal(alertsTriggered[1].company, 'MULTIRED');
  assert.equal(alertsTriggered[1].availableRolls, 0);
});

test('si fallan todos los envíos de alerta por WhatsApp, revierte low_alert_sent a 0 para reintentar', async () => {
  const baseOpts = {
    sendDelayMs: 0,
    retryDelayMs: 0,
    sleep: async () => {},
  };

  let shouldFail = true;
  const sendToPhone = async () => {
    if (shouldFail) {
      throw new Error('WhatsApp desconectado temporalmente');
    }
  };

  const first = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 15,
    confirmed: true,
    sendToPhone,
    options: baseOpts,
  });
  assert.equal(first.action, 'alert_queued');
  await first.deliveryPromise;
  const stateAfterFail = repo.getPaperAlertState('SERVIRED');
  assert.equal(stateAfterFail.low_alert_sent, 0);

  shouldFail = false;
  const second = await paperAlertService.evaluateAndNotify({
    company: 'SERVIRED',
    availableRolls: 14,
    confirmed: true,
    sendToPhone,
    options: baseOpts,
  });
  assert.equal(second.action, 'alert_queued');
  const delivery2 = await second.deliveryPromise;
  assert.ok(delivery2 && delivery2.sentCount > 0);
  const stateAfterOk = repo.getPaperAlertState('SERVIRED');
  assert.equal(stateAfterOk.low_alert_sent, 1);
});

test('paperInventoryMonitor dispara alerta oportuna al llegar a <= 20 rollos sin solicitud WhatsApp y suprime duplicados', async () => {
  const sent = [];
  const opts = { enabled: true, monitorEnabled: true, sendDelayMs: 0, retryDelayMs: 0, sleep: async () => {} };
  let serviredRolls = 20;

  const fakeClient = {
    async checkInventory(company) {
      return {
        ok: true,
        company,
        inventory: { confirmed: true, availableRolls: company === 'SERVIRED' ? serviredRolls : 100, rowCount: 1 },
      };
    },
  };

  const r1 = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED', 'MULTIRED'],
    isReady: () => true,
    client: fakeClient,
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });

  assert.equal(r1.skipped, false);
  assert.equal(r1.results[0].alertAction, 'alert_queued');
  assert.equal(sent.length, 3);
  assert.match(sent[0].text, /20 rollos disponibles/);

  // Siguiente ciclo con 15 rollos no duplica
  serviredRolls = 15;
  const r2 = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: fakeClient,
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(r2.results[0].alertAction, 'duplicate_suppressed');
  assert.equal(sent.length, 3);
});

test('paperInventoryMonitor ignora fallos parciales (ok:false) y omite si WhatsApp no está listo', async () => {
  const skipped = await paperInventoryMonitor.runCheckOnce({
    isReady: () => false,
    options: { enabled: true, monitorEnabled: true },
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'whatsapp_not_ready');

  const sent = [];
  const res = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED', 'MULTIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        if (company === 'SERVIRED') {
          return { ok: false, errorCode: 'SUPERFLEX_TIMEOUT', inventory: { confirmed: false, availableRolls: null, rowCount: 0 } };
        }
        return { ok: true, company, inventory: { confirmed: true, availableRolls: 18, rowCount: 1 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: { enabled: true, monitorEnabled: true, sendDelayMs: 0, retryDelayMs: 0, sleep: async () => {} },
  });

  assert.equal(res.results[0].ok, false);
  assert.equal(res.results[1].ok, true);
  assert.equal(res.results[1].alertAction, 'alert_queued');
  assert.equal(sent.length, 3);
  assert.match(sent[0].text, /MULTIRED/);
  assert.match(sent[0].text, /18 rollos disponibles/);
});

test('paperInventoryMonitor: doble verificación suprime falso agotamiento (0 -> 32) y fallos en re-consulta', async () => {
  const sent = [];
  const opts = {
    enabled: true,
    monitorEnabled: true,
    confirmDelayMs: 1,
    sendDelayMs: 0,
    retryDelayMs: 0,
    sleep: async () => {},
  };

  // Escenario A: 1ra lectura da 0 (anómalo), 2da lectura confirma 32 -> NO alerta y actualiza a 32
  let seqA = [0, 32];
  const rA = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        const rolls = seqA.shift();
        return { ok: true, company, inventory: { confirmed: true, availableRolls: rolls, rowCount: rolls > 0 ? 1 : 0 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(rA.results[0].ok, true);
  assert.equal(rA.results[0].availableRolls, 32);
  assert.equal(rA.results[0].alertAction, 'normal');
  assert.equal(sent.length, 0);
  assert.equal(repo.getPaperAlertState('SERVIRED').last_available_rolls, 32);

  // Escenario B: 1ra lectura da 0, 2da lectura falla -> suprime alerta (recheck_failed)
  let callsB = 0;
  const rB = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        callsB += 1;
        if (callsB === 1) {
          return { ok: true, company, inventory: { confirmed: true, availableRolls: 0, rowCount: 0 } };
        }
        return { ok: false, errorCode: 'SUPERFLEX_TIMEOUT', inventory: { confirmed: false, availableRolls: null, rowCount: 0 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(rB.results[0].ok, false);
  assert.equal(rB.results[0].errorCode, 'RECHECK_NOT_CONFIRMED');
  assert.equal(rB.results[0].alertAction, 'recheck_failed');
  assert.equal(sent.length, 0);

  // Escenario C: 1ra lectura da 0, 2da confirma 15 -> envía LOW_INVENTORY (15), NO EXHAUSTED
  let seqC = [0, 15];
  const rC = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        const rolls = seqC.shift();
        return { ok: true, company, inventory: { confirmed: true, availableRolls: rolls, rowCount: rolls > 0 ? 1 : 0 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(rC.results[0].ok, true);
  assert.equal(rC.results[0].availableRolls, 15);
  assert.equal(rC.results[0].alertAction, 'alert_queued');
  assert.equal(sent.length, 3);
  assert.match(sent[0].text, /15 rollos disponibles/);
  assert.doesNotMatch(sent[0].text, /PAPELERÍA AGOTADA/);

  // Si ya se envió LOW_INVENTORY (low_alert_sent=1) y lee 14, NO hace doble consulta innecesaria
  let callsLowRepeat = 0;
  const rLowRepeat = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        callsLowRepeat += 1;
        return { ok: true, company, inventory: { confirmed: true, availableRolls: 14, rowCount: 1 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(callsLowRepeat, 1);
  assert.equal(rLowRepeat.results[0].alertAction, 'duplicate_suppressed');

  // Escenario D: Ambas lecturas confirman 0 -> envía EXHAUSTED 1 sola vez
  let callsD = 0;
  const rD = await paperInventoryMonitor.runCheckOnce({
    companies: ['SERVIRED'],
    isReady: () => true,
    client: {
      async checkInventory(company) {
        callsD += 1;
        return { ok: true, company, inventory: { confirmed: true, availableRolls: 0, rowCount: 0 } };
      },
    },
    sendToPhone: async (phone, text) => {
      sent.push({ phone, text });
    },
    options: opts,
  });
  assert.equal(callsD, 2);
  assert.equal(rD.results[0].ok, true);
  assert.equal(rD.results[0].availableRolls, 0);
  assert.equal(rD.results[0].alertAction, 'alert_queued');
  assert.equal(sent.length, 6);
  assert.match(sent[3].text, /PAPELERÍA AGOTADA/);
});

test('checkAvailableInventory (https): exige respuesta HTTP 200 de consultar-papeleria y reautentica ante 401', async () => {
  const { EventEmitter } = require('node:events');
  const { checkAvailableInventory } = require('../src/superflex/assignment');

  function makeMockPage(onSelectMovement) {
    const p = new EventEmitter();
    p.url = () =>
      'https://prod-superflex-admin.codesa.com.co/sf-admin-web-comunes/admin/papeleria/asignar-papeleria';
    p.waitForFunction = async () => true;
    p.goto = async () => {};
    p.evaluate = async (_fn, ...args) => {
      if (args.length === 1 && args[0] === 'crear') return true;
      if (args.length === 1 && typeof args[0] === 'string' && args[0].includes('crear')) return true;
      if (args.length === 2 && args[1] === 'OFICINA - USUARIO') {
        await onSelectMovement(p);
        return { foundSelect: true, ok: true, selectedText: 'OFICINA - USUARIO' };
      }
      if (args.length === 3 && Array.isArray(args[0]) && typeof args[2] === 'string') {
        return { found: false, reason: 'empty', explicitEmpty: true, allRecords: [] };
      }
      if (args.length === 3 && Array.isArray(args[0]) && typeof args[2] === 'object') {
        return { alerts: [], successAlerts: [], toastTexts: [], hasSuccess: false, matchedNotFound: null, bodyText: '' };
      }
      return 0;
    };
    return p;
  }

  const fakeTray = { async getMacInfo() { return { reachable: true, mac: '02:42:AC:19:01:01' }; } };
  const fakeWorkerCfg = { company: 'SERVIRED', user: '123456', password: 'secret', timeoutMs: 5000 };
  const baseBrowser = (page) => ({
    async getPage() { return page; },
    async waitMs() {},
    async settle() {},
    async closeBrowser() {},
  });

  // 1) DOM vacío sin respuesta de consultar-papeleria -> INVENTORY_NOT_CONFIRMED (NUNCA confirma 0)
  const pNoResp = makeMockPage(() => {});
  const resNoResp = await checkAvailableInventory({
    deps: {
      url: 'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
      workerCfg: fakeWorkerCfg,
      trayClient: fakeTray,
      browser: baseBrowser(pNoResp),
      session: {
        async ensureLoggedIn() { return { ok: true }; },
        async isLoginPage() { return false; },
        resetSessionState() {},
      },
      responseTimeoutMs: 20,
    },
  });
  assert.equal(resNoResp.ok, false);
  assert.equal(resNoResp.errorCode, 'INVENTORY_NOT_CONFIRMED');
  assert.equal(resNoResp.inventory.confirmed, false);

  // 2) consultar-papeleria HTTP 500 -> INVENTORY_API_ERROR
  const p500 = makeMockPage((p) => {
    setTimeout(() => {
      p.emit('response', {
        url: () => 'https://prod-superflex-admin.codesa.com.co/api/consultar-papeleria',
        status: () => 500,
        json: async () => ({ mensaje: 'Error interno' }),
      });
    }, 5);
  });
  const res500 = await checkAvailableInventory({
    deps: {
      url: 'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
      workerCfg: fakeWorkerCfg,
      trayClient: fakeTray,
      browser: baseBrowser(p500),
      session: {
        async ensureLoggedIn() { return { ok: true }; },
        async isLoginPage() { return false; },
        resetSessionState() {},
      },
      responseTimeoutMs: 500,
    },
  });
  assert.equal(res500.ok, false);
  assert.equal(res500.errorCode, 'INVENTORY_API_ERROR');
  assert.equal(res500.inventory.confirmed, false);

  // 3) consultar-papeleria HTTP 401 -> reautentica con force:true y el 2do intento HTTP 200 devuelve 32 rollos
  let movCalls = 0;
  let forceReauthSeen = false;
  const p401Then200 = makeMockPage((p) => {
    movCalls += 1;
    const step = movCalls;
    setTimeout(() => {
      if (step === 1) {
        p.emit('response', {
          url: () => 'https://prod-superflex-admin.codesa.com.co/api/consultar-papeleria',
          status: () => 401,
          json: async () => ({ mensaje: 'No autorizado' }),
        });
      } else {
        p.emit('response', {
          url: () => 'https://prod-superflex-admin.codesa.com.co/api/consultar-papeleria',
          status: () => 200,
          json: async () => ({
            listado: [{ unidadMedida: { nombre: 'ROLLO' }, cantidad: 32 }],
            totalRegistros: 1,
          }),
        });
      }
    }, 5);
  });
  const res401 = await checkAvailableInventory({
    deps: {
      url: 'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
      workerCfg: fakeWorkerCfg,
      trayClient: fakeTray,
      browser: baseBrowser(p401Then200),
      session: {
        async ensureLoggedIn(_p, opts) {
          if (opts && opts.force) forceReauthSeen = true;
          return { ok: true };
        },
        async isLoginPage() { return false; },
        resetSessionState() {},
      },
      responseTimeoutMs: 500,
    },
  });
  assert.equal(forceReauthSeen, true);
  assert.equal(res401.ok, true);
  assert.equal(res401.inventory.confirmed, true);
  assert.equal(res401.inventory.availableRolls, 32);
  assert.equal(res401.inventory.source, 'api');
  assert.equal(res401.inventory.httpStatus, 200);

  // 4) consultar-papeleria HTTP 200 con listado: [] -> sí confirma 0 rollos
  const pEmpty200 = makeMockPage((p) => {
    setTimeout(() => {
      p.emit('response', {
        url: () => 'https://prod-superflex-admin.codesa.com.co/api/consultar-papeleria',
        status: () => 200,
        json: async () => ({ listado: [], totalRegistros: 0 }),
      });
    }, 5);
  });
  const resEmpty200 = await checkAvailableInventory({
    deps: {
      url: 'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
      workerCfg: fakeWorkerCfg,
      trayClient: fakeTray,
      browser: baseBrowser(pEmpty200),
      session: {
        async ensureLoggedIn() { return { ok: true }; },
        async isLoginPage() { return false; },
        resetSessionState() {},
      },
      responseTimeoutMs: 500,
    },
  });
  assert.equal(resEmpty200.ok, true);
  assert.equal(resEmpty200.inventory.confirmed, true);
  assert.equal(resEmpty200.inventory.availableRolls, 0);

  // 5) consultar-papeleria HTTP 200 con totalRegistros > listado.length -> INVENTORY_INCOMPLETE_PAGINATION
  const pPaginated = makeMockPage((p) => {
    setTimeout(() => {
      p.emit('response', {
        url: () => 'https://prod-superflex-admin.codesa.com.co/api/consultar-papeleria',
        status: () => 200,
        json: async () => ({
          listado: [{ unidadMedida: { nombre: 'ROLLO' }, cantidad: 10 }],
          totalRegistros: 5,
        }),
      });
    }, 5);
  });
  const resPaginated = await checkAvailableInventory({
    deps: {
      url: 'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
      workerCfg: fakeWorkerCfg,
      trayClient: fakeTray,
      browser: baseBrowser(pPaginated),
      session: {
        async ensureLoggedIn() { return { ok: true }; },
        async isLoginPage() { return false; },
        resetSessionState() {},
      },
      responseTimeoutMs: 500,
    },
  });
  assert.equal(resPaginated.ok, false);
  assert.equal(resPaginated.errorCode, 'INVENTORY_INCOMPLETE_PAGINATION');
  assert.equal(resPaginated.inventory.confirmed, false);
});

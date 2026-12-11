'use strict';

process.env.DB_FILE = ':memory:';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const validation = require('../src/services/posResourceValidation');
const posResourceService = require('../src/services/posResourceService');
const { handleIncomingMessage } = require('../src/whatsapp/handlers');
const { createApp } = require('../src/app');
const { createWorkerApp } = require('../src/superflex/workerServer');
const { findComponentRow, findPrincipalRow, samePosPrefix } = require('../src/superflex/posResource');

before(() => {
  migrate();
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM pos_resource_requests');
  db.exec('DELETE FROM activity_logs');
  db.exec('DELETE FROM job_queue');
  db.exec('DELETE FROM transfer_requests');
  db.exec('DELETE FROM allowed_numbers');
  posResourceService._activePosKeys.clear();
});

after(() => {
  closeDb();
});

test('parsePosResourceCommand valida cambio a modem/radio/claro/movistar/tigo y rechaza ambiguos', () => {
  assert.equal(validation.isPosResourceCommand('cambio a modem\n17445'), true);
  assert.equal(validation.isPosResourceCommand('CAMBIO A MÓDEM 17445'), true);
  assert.equal(validation.isPosResourceCommand('cambio a radio\n19996'), true);
  assert.equal(validation.isPosResourceCommand('cambio a claro\n17445'), true);
  assert.equal(validation.isPosResourceCommand('cambio a movistar\n19996'), true);
  assert.equal(validation.isPosResourceCommand('cambio a tigo\n17445'), true);
  assert.equal(validation.isPosResourceCommand('TRASLADO\n12345\nSUR'), false);

  const m1 = validation.parsePosResourceCommand('cambio a modem\n\n  17445  ');
  assert.deepEqual(m1, { ok: true, operation: 'MODEM', posId: '17445' });

  const m2 = validation.parsePosResourceCommand('CAMBIO A MÓDEM\nPDV: 19996');
  assert.deepEqual(m2, { ok: true, operation: 'MODEM', posId: '19996' });

  const r1 = validation.parsePosResourceCommand('  Cambio a Radio  \n 17445. ');
  assert.deepEqual(r1, { ok: true, operation: 'RADIO', posId: '17445' });

  assert.deepEqual(validation.parsePosResourceCommand('cambio a claro\n17445'), {
    ok: true,
    operation: 'CLARO',
    posId: '17445',
  });
  assert.deepEqual(validation.parsePosResourceCommand('CAMBIO A MOVISTAR\n19996'), {
    ok: true,
    operation: 'MOVISTAR',
    posId: '19996',
  });
  assert.deepEqual(validation.parsePosResourceCommand('cambio a tigo\n17445'), {
    ok: true,
    operation: 'TIGO',
    posId: '17445',
  });

  assert.equal(validation.parsePosResourceCommand('cambio a modem').ok, false);
  assert.equal(validation.parsePosResourceCommand('cambio a claro').ok, false);
  assert.equal(validation.parsePosResourceCommand('cambio a radio\nabc').ok, false);
  assert.equal(validation.parsePosResourceCommand('cambio a modem\n0').ok, false);
  assert.equal(validation.parsePosResourceCommand('cambio a modem 17445 urgente').ok, false);
  assert.equal(validation.parsePosResourceCommand('cambio a claro 17445 jamundi').ok, false);
});

test('validateTiAuthorization exige token independiente TI y empresa única', () => {
  assert.deepEqual(
    validation.validateTiAuthorization({ label: 'Brayan Rojas - SERVIRED TI' }),
    { ok: true, company: 'SERVIRED', label: 'Brayan Rojas - SERVIRED TI' }
  );
  assert.deepEqual(
    validation.validateTiAuthorization({ label: 'Cebastian - MULTIRED TI' }),
    { ok: true, company: 'MULTIRED', label: 'Cebastian - MULTIRED TI' }
  );
  assert.deepEqual(
    validation.validateTiAuthorization({ label: 'TI SERVIRED - Soporte' }),
    { ok: true, company: 'SERVIRED', label: 'TI SERVIRED - Soporte' }
  );

  // "MULTIRED" y "MARTINES" contienen "TI" como subcadena: no debe hacer falso positivo
  const noTiMultired = validation.validateTiAuthorization({ label: 'CEBASTIAN PONTON - MULTIRED' });
  assert.equal(noTiMultired.ok, false);
  assert.equal(noTiMultired.reason, 'missing_ti');

  const noTiMartines = validation.validateTiAuthorization({ label: 'Julian Martines - SERVIRED' });
  assert.equal(noTiMartines.ok, false);
  assert.equal(noTiMartines.reason, 'missing_ti');

  const noCompany = validation.validateTiAuthorization({ label: 'Soporte TI' });
  assert.equal(noCompany.ok, false);
  assert.equal(noCompany.reason, 'missing_company');

  const ambiguous = validation.validateTiAuthorization({ label: 'Soporte TI - SERVIRED - MULTIRED' });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.reason, 'ambiguous_company');

  const empty = validation.validateTiAuthorization({ label: '' });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'missing_label');
});

test('computeTargetAccessUrl maneja SERVIRED (:44332) y MULTIRED (:44330) sin duplicar puertos', () => {
  const base = 'https://prod-superflex-pos.codesa.com.co';

  const srModem = validation.computeTargetAccessUrl(base, 'SERVIRED', 'MODEM');
  assert.deepEqual(srModem, {
    ok: true,
    previousUrl: base,
    targetUrl: `${base}:44332`,
    alreadyConfigured: false,
    port: '44332',
  });

  const srModemDup = validation.computeTargetAccessUrl(`${base}:44332`, 'SERVIRED', 'MODEM');
  assert.equal(srModemDup.ok, true);
  assert.equal(srModemDup.alreadyConfigured, true);
  assert.equal(srModemDup.targetUrl, `${base}:44332`);

  const mrModem = validation.computeTargetAccessUrl(base, 'MULTIRED', 'MODEM');
  assert.equal(mrModem.ok, true);
  assert.equal(mrModem.targetUrl, `${base}:44330`);

  const srRadio = validation.computeTargetAccessUrl(`${base}:44332`, 'SERVIRED', 'RADIO');
  assert.equal(srRadio.ok, true);
  assert.equal(srRadio.alreadyConfigured, false);
  assert.equal(srRadio.targetUrl, base);

  const mrRadioDup = validation.computeTargetAccessUrl(base, 'MULTIRED', 'RADIO');
  assert.equal(mrRadioDup.ok, true);
  assert.equal(mrRadioDup.alreadyConfigured, true);
  assert.equal(mrRadioDup.targetUrl, base);

  const wrongPort = validation.computeTargetAccessUrl(`${base}:44330`, 'SERVIRED', 'RADIO');
  assert.equal(wrongPort.ok, false);
  assert.equal(wrongPort.errorCode, 'UNEXPECTED_URL');

  const otherUrl = validation.computeTargetAccessUrl(`${base}:30575`, 'SERVIRED', 'MODEM');
  assert.equal(otherUrl.ok, false);
  assert.equal(otherUrl.errorCode, 'UNEXPECTED_URL');
});

test('computeTargetUrlsPlan resuelve la matriz completa de operadores (Claro, Movistar, Tigo) para SERVIRED y MULTIRED', () => {
  const base = 'https://prod-superflex-pos.codesa.com.co';

  const expectedMatrix = [
    ['SERVIRED', 'CLARO', 'http://172.19.12.251:45332', 'http://172.19.12.251:32575', `${base}:30575`],
    ['SERVIRED', 'MOVISTAR', 'http://10.81.15.148:45332', 'http://10.81.15.148:32575', `${base}:30575`],
    ['SERVIRED', 'TIGO', 'http://172.19.12.201:45332', 'http://172.19.12.201:32575', `${base}:30575`],
    ['MULTIRED', 'CLARO', 'http://192.168.41.19:45330', 'http://192.168.41.19:32570', `${base}:30570`],
    ['MULTIRED', 'MOVISTAR', 'http://10.81.15.147:45330', 'http://10.81.15.147:32570', `${base}:30570`],
    ['MULTIRED', 'TIGO', 'http://172.19.12.201:45330', 'http://172.19.12.201:32570', `${base}:30570`],
  ];

  for (const [company, operation, pTarget, sTarget, stdSec] of expectedMatrix) {
    const plan = validation.computeTargetUrlsPlan({
      company,
      operation,
      principalUrl: base,
      secondaryUrl: stdSec,
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.alreadyConfigured, false);
    assert.equal(plan.targets.length, 2);
    assert.equal(plan.targets[0].componentName, 'MF-URL-PRINCIPAL');
    assert.equal(plan.targets[0].targetUrl, pTarget);
    assert.equal(plan.targets[1].componentName, 'MF-URL-SECUNDARIA');
    assert.equal(plan.targets[1].targetUrl, sTarget);

    // Repetir el mismo operador -> no-op
    const planDup = validation.computeTargetUrlsPlan({
      company,
      operation,
      principalUrl: pTarget,
      secondaryUrl: sTarget,
    });
    assert.equal(planDup.ok, true);
    assert.equal(planDup.alreadyConfigured, true);

    // Volver de operador a MODEM restaura ambos componentes
    const modemPort = company === 'SERVIRED' ? '44332' : '44330';
    const backModem = validation.computeTargetUrlsPlan({
      company,
      operation: 'MODEM',
      principalUrl: pTarget,
      secondaryUrl: sTarget,
    });
    assert.equal(backModem.ok, true);
    assert.equal(backModem.alreadyConfigured, false);
    assert.equal(backModem.targets.length, 2);
    assert.equal(backModem.targets[0].targetUrl, `${base}:${modemPort}`);
    assert.equal(backModem.targets[1].targetUrl, stdSec);
  }

  // Modo RADIO normal cuando MF-URL-SECUNDARIA ya es estándar solo toca MF-URL-PRINCIPAL
  const radioStd = validation.computeTargetUrlsPlan({
    company: 'SERVIRED',
    operation: 'RADIO',
    principalUrl: `${base}:44332`,
    secondaryUrl: `${base}:30575`,
  });
  assert.equal(radioStd.ok, true);
  assert.equal(radioStd.targets.length, 1);
  assert.equal(radioStd.targets[0].componentName, 'MF-URL-PRINCIPAL');

  // Rechazar URL inesperada
  const bad = validation.computeTargetUrlsPlan({
    company: 'SERVIRED',
    operation: 'CLARO',
    principalUrl: 'https://otro-dominio.com',
    secondaryUrl: `${base}:30575`,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCode, 'UNEXPECTED_URL');
});

test('findPrincipalRow selecciona únicamente MF-URL-PRINCIPAL del POS exacto', () => {
  assert.equal(samePosPrefix('17445-LA HACIENDA', '17445'), true);
  assert.equal(samePosPrefix('174450-OTRO', '17445'), false);

  const rows = [
    { i: 0, hasRadio: true, cells: ['', '17445-LA HACIENDA', 'MF-URL-SECUNDARIA', 'https://x:30575'] },
    { i: 1, hasRadio: true, cells: ['', '17445-LA HACIENDA', 'MF-URL-PRINCIPAL', 'https://prod-superflex-pos.codesa.com.co'] },
  ];
  const hit = findPrincipalRow(rows, '17445');
  assert.equal(hit.i, 1);
  assert.equal(findComponentRow(rows, '17445', 'MF-URL-SECUNDARIA').i, 0);
  assert.equal(findPrincipalRow(rows, '1744'), undefined);
});

test('posResourceService rechaza no autorizados, sin TI y empresa ambigua sin tocar SuperFlex', async () => {
  let called = 0;
  const mockClient = {
    async changePosResource() {
      called += 1;
      return { ok: true };
    },
  };

  // 1) Número no autorizado
  const unauth = await posResourceService.handleIncoming({
    messageId: 'POS-UNAUTH',
    phoneNumber: '573999999999',
    chatId: '573999999999@c.us',
    rawMessage: 'cambio a modem\n17445',
    client: mockClient,
  });
  assert.equal(unauth.type, 'unauthorized');
  assert.equal(called, 0);

  // 2) Autorizado pero sin TI (aunque diga MULTIRED y apellido Martines)
  repo.addAllowedNumber('3001112233', 'Julian Martines - MULTIRED');
  const noTi = await posResourceService.handleIncoming({
    messageId: 'POS-NOTI',
    phoneNumber: '573001112233',
    chatId: '573001112233@c.us',
    rawMessage: 'cambio a modem\n17445',
    client: mockClient,
  });
  assert.equal(noTi.type, 'ti-unauthorized');
  assert.equal(called, 0);
  const recNoTi = repo.findPosResourceRequestByMessageId('POS-NOTI');
  assert.equal(recNoTi.error_code, 'TI_AUTHORIZATION_REQUIRED');

  // 3) Autorizado con TI pero ambas empresas (ambiguo)
  repo.addAllowedNumber('3004445566', 'Admin TI - SERVIRED - MULTIRED');
  const ambig = await posResourceService.handleIncoming({
    messageId: 'POS-AMBIG',
    phoneNumber: '573004445566',
    chatId: '573004445566@c.us',
    rawMessage: 'cambio a radio\n17445',
    client: mockClient,
  });
  assert.equal(ambig.type, 'ti-unauthorized');
  assert.equal(called, 0);
  assert.equal(repo.findPosResourceRequestByMessageId('POS-AMBIG').error_code, 'AMBIGUOUS_COMPANY');
});

test('posResourceService ejecuta cambio SERVIRED/MULTIRED, audita en BD, evita duplicados y concurrencia', async () => {
  repo.addAllowedNumber('3152859925', 'Brayan Rojas - SERVIRED TI');
  repo.addAllowedNumber('3189476198', 'Cebastian - MULTIRED TI');

  const sentReplies = [];
  let releaseBlocker;
  const blockerPromise = new Promise((r) => {
    releaseBlocker = r;
  });

  const clientCalls = [];
  const mockClient = {
    async changePosResource(company, payload) {
      clientCalls.push({ company, ...payload });
      if (payload.messageId === 'POS-SR-1') {
        await blockerPromise;
        return {
          ok: true,
          alreadyConfigured: false,
          company: 'SERVIRED',
          posId: payload.posId,
          operation: payload.operation,
          previousUrl: 'https://prod-superflex-pos.codesa.com.co',
          newUrl: 'https://prod-superflex-pos.codesa.com.co:44332',
          firstSaveStatus: 'CLICKED',
          confirmSaveStatus: 'HTTP_200',
        };
      }
      return {
        ok: true,
        alreadyConfigured: false,
        company,
        posId: payload.posId,
        operation: payload.operation,
        previousUrl: 'https://prod-superflex-pos.codesa.com.co:44330',
        newUrl: 'https://prod-superflex-pos.codesa.com.co',
        firstSaveStatus: 'CLICKED',
        confirmSaveStatus: 'HTTP_200',
      };
    },
  };

  const first = await posResourceService.handleIncoming({
    messageId: 'POS-SR-1',
    phoneNumber: '573152859925',
    chatId: '573152859925@c.us',
    rawMessage: 'cambio a modem\n17445',
    client: mockClient,
    sendReply: async (t) => sentReplies.push(t),
  });
  assert.equal(first.type, 'processing');
  assert.match(first.text, /MÓDEM/);
  assert.match(first.text, /SERVIRED/);
  assert.match(first.text, /17445/);

  // Solicitud concurrente para el mismo PDV mientras el primero sigue en vuelo
  const concurrent = await posResourceService.handleIncoming({
    messageId: 'POS-SR-CONC',
    phoneNumber: '573152859925',
    chatId: '573152859925@c.us',
    rawMessage: 'cambio a radio\n17445',
    client: mockClient,
  });
  assert.equal(concurrent.type, 'concurrent-rejected');

  releaseBlocker();
  await first.completionPromise;

  const savedSr = repo.findPosResourceRequestByMessageId('POS-SR-1');
  assert.equal(savedSr.status, 'SUCCESS');
  assert.equal(savedSr.company, 'SERVIRED');
  assert.equal(savedSr.operation, 'MODEM');
  assert.equal(savedSr.pos_id, '17445');
  assert.equal(savedSr.new_url, 'https://prod-superflex-pos.codesa.com.co:44332');
  assert.equal(savedSr.confirm_save_status, 'HTTP_200');
  assert.equal(sentReplies.length, 1);
  assert.match(sentReplies[0], /Cambio a MÓDEM realizado correctamente/);

  // Idempotencia por messageId
  const dup = await posResourceService.handleIncoming({
    messageId: 'POS-SR-1',
    phoneNumber: '573152859925',
    chatId: '573152859925@c.us',
    rawMessage: 'cambio a modem\n17445',
    client: mockClient,
  });
  assert.equal(dup.type, 'duplicate-success');

  // MULTIRED radio
  const mrRes = await posResourceService.handleIncoming({
    messageId: 'POS-MR-1',
    phoneNumber: '573189476198',
    chatId: '573189476198@c.us',
    rawMessage: 'cambio a radio\n19996',
    client: mockClient,
    sendReply: async (t) => sentReplies.push(t),
  });
  assert.equal(mrRes.type, 'processing');
  await mrRes.completionPromise;

  const savedMr = repo.findPosResourceRequestByMessageId('POS-MR-1');
  assert.equal(savedMr.status, 'SUCCESS');
  assert.equal(savedMr.company, 'MULTIRED');
  assert.equal(savedMr.operation, 'RADIO');
  assert.equal(savedMr.new_url, 'https://prod-superflex-pos.codesa.com.co');
  assert.equal(clientCalls.length, 2);
});

test('handlers enruta cambio a modem/radio y mantiene TRASLADO funcionando normal', async () => {
  repo.addAllowedNumber('3007778899', 'Operador Normal - SERVIRED');
  const sent = [];
  const waClient = {
    async sendMessage(chatId, text) {
      sent.push({ chatId, text });
    },
  };

  // Usuario sin TI envía cambio a modem -> rechazado sin tocar SuperFlex
  await handleIncomingMessage(
    {
      fromMe: false,
      from: '573007778899@c.us',
      type: 'chat',
      body: 'cambio a modem\n17445',
      id: { id: 'H-POS-NOTI' },
      async getContact() {
        return { number: '573007778899', id: { _serialized: '573007778899@c.us' } };
      },
    },
    waClient,
    {}
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /No estás habilitado/);

  // Usuario normal sigue pudiendo encolar TRASLADO sin alteración
  await handleIncomingMessage(
    {
      fromMe: false,
      from: '573007778899@c.us',
      type: 'chat',
      body: 'TRASLADO\n12345678\nNORTE',
      id: { id: 'H-TR-1' },
      async getContact() {
        return { number: '573007778899', id: { _serialized: '573007778899@c.us' } };
      },
    },
    waClient,
    {}
  );
  assert.equal(repo.countTransferRequests(), 1);
});

test('workerServer expone POST /pos-resource/change protegido por x-internal-token', async () => {
  let receivedOpts = null;
  const app = createWorkerApp({
    company: 'SERVIRED',
    internalToken: 'tok-pos-test',
    posResourceExecutor: async (opts) => {
      receivedOpts = opts;
      return {
        ok: true,
        company: 'SERVIRED',
        posId: opts.posId,
        operation: opts.operation,
        previousUrl: 'https://prod-superflex-pos.codesa.com.co',
        newUrl: 'https://prod-superflex-pos.codesa.com.co:44332',
      };
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const rUnauth = await fetch(`http://127.0.0.1:${port}/pos-resource/change`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ posId: '17445', operation: 'MODEM' }),
    });
    assert.equal(rUnauth.status, 401);

    const rBad = await fetch(`http://127.0.0.1:${port}/pos-resource/change`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': 'tok-pos-test',
      },
      body: JSON.stringify({ posId: 'abc', operation: 'MODEM' }),
    });
    assert.equal(rBad.status, 400);

    const rOk = await fetch(`http://127.0.0.1:${port}/pos-resource/change`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-token': 'tok-pos-test',
      },
      body: JSON.stringify({ posId: '17445', operation: 'CLARO', messageId: 'W-POS-1' }),
    });
    assert.equal(rOk.status, 200);
    const json = await rOk.json();
    assert.equal(json.ok, true);
    assert.equal(receivedOpts.posId, '17445');
    assert.equal(receivedOpts.operation, 'CLARO');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('API GET /api/pos-resources expone solicitante, PDV y cambio realizado solo para admin', async () => {
  repo.addAllowedNumber('3152859925', 'Brayan Rojas - SERVIRED TI');
  repo.createPosResourceRequest({
    message_id: 'API-POS-1',
    phone_number: '573152859925',
    contact_label: 'Brayan Rojas - SERVIRED TI',
    company: 'SERVIRED',
    operation: 'CLARO',
    pos_id: '17445',
    component_name: 'MF-URL-PRINCIPAL + MF-URL-SECUNDARIA',
    previous_url: 'MF-URL-PRINCIPAL=https://prod-superflex-pos.codesa.com.co:44332',
    new_url: 'MF-URL-PRINCIPAL=http://172.19.12.251:45332',
    status: 'SUCCESS',
    confirm_save_status: 'HTTP_200 | HTTP_200',
  });
  repo.createPosResourceRequest({
    message_id: 'API-POS-2',
    phone_number: '573189476198',
    contact_label: 'Cebastian - MULTIRED TI',
    company: 'MULTIRED',
    operation: 'MODEM',
    pos_id: '19996',
    status: 'FAILED',
    error_code: 'UNEXPECTED_URL',
    error_message: 'URL inesperada',
  });

  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const authHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  try {
    const rUnauth = await fetch(`http://127.0.0.1:${port}/api/pos-resources`);
    assert.equal(rUnauth.status, 401);

    const rAll = await fetch(`http://127.0.0.1:${port}/api/pos-resources`, {
      headers: { Authorization: authHeader },
    });
    assert.equal(rAll.status, 200);
    const jAll = await rAll.json();
    assert.equal(jAll.total, 2);
    assert.equal(jAll.items.length, 2);

    const rFilt = await fetch(
      `http://127.0.0.1:${port}/api/pos-resources?company=SERVIRED&operation=CLARO&pos_id=17445`,
      { headers: { Authorization: authHeader } }
    );
    assert.equal(rFilt.status, 200);
    const jFilt = await rFilt.json();
    assert.equal(jFilt.total, 1);
    assert.equal(jFilt.items[0].caller_label, 'Brayan Rojas - SERVIRED TI');
    assert.equal(jFilt.items[0].pos_id, '17445');
    assert.match(jFilt.items[0].new_url, /172\.19\.12\.251:45332/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('mensaje de comando desconocido muestra opción 4 Recursos POS solo a usuarios con etiqueta TI', async () => {
  repo.addAllowedNumber('3152859925', 'Brayan Rojas - SERVIRED TI');
  repo.addAllowedNumber('3007778899', 'Operador Normal - SERVIRED');

  const sent = [];
  const waClient = {
    async sendMessage(chatId, text) {
      sent.push({ chatId, text });
    },
  };

  await handleIncomingMessage(
    {
      fromMe: false,
      from: '573152859925@c.us',
      type: 'chat',
      body: 'hola buenas tardes',
      id: { id: 'UNK-TI-1' },
      async getContact() {
        return { number: '573152859925', id: { _serialized: '573152859925@c.us' } };
      },
    },
    waClient,
    {}
  );

  await handleIncomingMessage(
    {
      fromMe: false,
      from: '573007778899@c.us',
      type: 'chat',
      body: 'hola buenas tardes',
      id: { id: 'UNK-NOTI-1' },
      async getContact() {
        return { number: '573007778899', id: { _serialized: '573007778899@c.us' } };
      },
    },
    waClient,
    {}
  );

  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /⚠️ Comando no reconocido\./);
  assert.match(sent[0].text, /4️⃣ Cambios en Recursos POS \(TI\):/);
  assert.match(sent[0].text, /CAMBIO A MODEM/);
  assert.match(sent[0].text, /CAMBIO A CLARO/);

  assert.match(sent[1].text, /⚠️ Comando no reconocido\./);
  assert.doesNotMatch(sent[1].text, /4️⃣ Cambios en Recursos POS/);
});

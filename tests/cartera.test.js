'use strict';

process.env.DB_FILE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';
process.env.SUPERFLEX_INTERNAL_TOKEN = 'internal-secret-cartera-test';

const { Duplex } = require('node:stream');
const http = require('node:http');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const { createApp } = require('../src/app');
const carteraOracleClient = require('../src/services/carteraOracleClient');
const carteraService = require('../src/services/carteraService');
const carteraSyncService = require('../src/services/carteraSyncService');
const passwordResetService = require('../src/services/passwordResetService');
const { createWorkerApp } = require('../src/superflex/workerServer');
const { renderCartera, renderUsers } = require('../src/views');

let app;

function dispatch(expressApp, method, url, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const raw = body !== null ? JSON.stringify(body) : null;
    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    socket.remoteAddress = '127.0.0.1';

    const req = new http.IncomingMessage(socket);
    req.url = url;
    req.method = method;
    req.headers = { host: 'localhost:3000' };
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    if (raw !== null) {
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(raw));
      req.push(raw);
    }
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      return origWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      const text = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch (_) {
        parsed = null;
      }
      resolve({ status: res.statusCode, headers: res.getHeaders(), text, body: parsed });
      return origEnd(chunk, encoding, cb);
    };

    expressApp.handle(req, res, reject);
  });
}

function basicHeader(user, pass) {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

before(() => {
  migrate();
  app = createApp();
  repo.addAllowedNumber('573001112233', 'Soporte - SERVIRED');
  repo.addAllowedNumber('573004445566', 'Soporte - MULTIRED');
  repo.addAllowedNumber('573008887766', 'Monitoreo - SERVIRED - MULTIRED');
});

after(() => {
  closeDb();
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM cartera_operation_logs;');
  db.exec('DELETE FROM cartera_user_blocks;');
  db.exec('DELETE FROM password_reset_requests;');
  db.exec("DELETE FROM app_settings WHERE key = 'cartera_auto_sync_enabled';");
  db.exec('DELETE FROM users;');
});

test('admin crea usuario cartera con acceso exclusivo a /cartera y lectura/sync sin permisos admin ni schedules', async () => {
  const adminAuth = { authorization: basicHeader('admin', 'adminpass-test') };

  // Admin sí puede crear rol cartera
  const created = await dispatch(app, 'POST', '/api/users', {
    headers: adminAuth,
    body: {
      username: 'ana.cartera',
      display_name: 'Ana Cartera',
      role: 'cartera',
      password: 'Password123!',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.item.role, 'cartera');

  const carteraAuth = { authorization: basicHeader('ana.cartera', 'Password123!') };

  // Cartera sí puede leer estado, bloqueos e historial
  const me = await dispatch(app, 'GET', '/api/me', { headers: carteraAuth });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'cartera');

  const carteraSettings = await dispatch(app, 'GET', '/api/cartera/settings', { headers: carteraAuth });
  assert.equal(carteraSettings.status, 200);
  const carteraBlocks = await dispatch(app, 'GET', '/api/cartera/blocks', { headers: carteraAuth });
  assert.equal(carteraBlocks.status, 200);
  const carteraHistory = await dispatch(app, 'GET', '/api/cartera/history', { headers: carteraAuth });
  assert.equal(carteraHistory.status, 200);

  // Cartera NO puede apagar el sincronizador automático ni entrar a admin ni schedules
  for (const [method, forbiddenUrl, payload] of [
    ['PUT', '/api/cartera/settings', { autoSyncEnabled: false }],
    ['GET', '/api/users', null],
    ['GET', '/api/dashboard', null],
    ['GET', '/api/schedules', null],
  ]) {
    const res = await dispatch(app, method, forbiddenUrl, { headers: carteraAuth, body: payload });
    assert.equal(res.status, 403, `cartera no debería acceder a ${method} ${forbiddenUrl}`);
  }

  // Admin sí puede consultar y configurar CARTERA
  const settings = await dispatch(app, 'GET', '/api/cartera/settings', { headers: adminAuth });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.autoSyncEnabled, true);

  const off = await dispatch(app, 'PUT', '/api/cartera/settings', {
    headers: adminAuth,
    body: { autoSyncEnabled: false },
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.autoSyncEnabled, false);

  // Scheduler NO puede acceder a /api/cartera/*
  await dispatch(app, 'POST', '/api/users', {
    headers: adminAuth,
    body: {
      username: 'sched.user',
      display_name: 'Programador',
      role: 'scheduler',
      password: 'Password123!',
    },
  });
  const schedAuth = { authorization: basicHeader('sched.user', 'Password123!') };
  const schedRes = await dispatch(app, 'GET', '/api/cartera/blocks', { headers: schedAuth });
  assert.equal(schedRes.status, 403);
  const schedSettings = await dispatch(app, 'GET', '/api/cartera/settings', { headers: schedAuth });
  assert.equal(schedSettings.status, 403);
});

test('carteraOracleClient.normalizeRows mapea 39627->MULTIRED, 39628->SERVIRED, filtra y deduplica', () => {
  const rows = carteraOracleClient.normalizeRows([
    { LOGINUSR: 'CV1002133873', DOCUMENTO: '1002133873', ESTADO: 'B', EMPRESA: '39627' },
    { LOGINUSR: 'CV1002840037', DOCUMENTO: '1002840037', ESTADO: 'B', EMPRESA: '39628' },
    { LOGINUSR: 'CV1002133873', DOCUMENTO: '1002133873', ESTADO: 'B', EMPRESA: '39627' }, // dup
    { LOGINUSR: 'CV99999999', DOCUMENTO: '99999999', ESTADO: 'A', EMPRESA: '39628' }, // activo
    { LOGINUSR: 'CV88888888', DOCUMENTO: '88888888', ESTADO: 'B', EMPRESA: 'NO REGISTRADO' }, // invalido
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    loginUsr: 'CV1002133873',
    document: '1002133873',
    estado: 'B',
    companyCode: '39627',
    company: 'MULTIRED',
  });
  assert.deepEqual(rows[1], {
    loginUsr: 'CV1002840037',
    document: '1002840037',
    estado: 'B',
    companyCode: '39628',
    company: 'SERVIRED',
  });
});

test('carteraSyncService sincroniza bloqueos/desbloqueos desde Oracle, respeta maxActions, cooldown y fallo Oracle', async () => {
  const sfCalls = [];
  let oracleRows = [
    { loginUsr: 'CV1002133873', document: '1002133873', estado: 'B', companyCode: '39627', company: 'MULTIRED' },
    { loginUsr: 'CV1112470841', document: '1112470841', estado: 'B', companyCode: '39628', company: 'SERVIRED' },
    { loginUsr: 'CV55555555', document: '55555555', estado: 'B', companyCode: '39628', company: 'SERVIRED' },
  ];
  let failOracle = false;

  const fakeOracle = {
    async fetchBlockedUsers() {
      if (failOracle) throw new Error('ORA-12541 simulado');
      return oracleRows;
    },
  };

  const fakeSf = {
    async setUserActiveStatus(company, { document, active, adoptIfAlreadyInactive }) {
      sfCalls.push({ company, document, active, adoptIfAlreadyInactive });
      if (document === '55555555' && active === false) {
        return { ok: false, company, document, errorCode: 'DOCUMENT_NOT_FOUND', error: 'No existe en SuperFlex' };
      }
      return {
        ok: true,
        company,
        document,
        userFullName: `USER ${document}`,
        active,
        mac: company === 'SERVIRED' ? '02:42:AC:19:01:01' : '02:42:AC:19:02:02',
        confirmationMessage:
          document === '1002133873' && active === false && adoptIfAlreadyInactive
            ? 'Usuario ya inactivo en SuperFlex (sincronizado desde Oracle BNET).'
            : 'El registro se ha actualizado correctamente',
      };
    },
  };

  const fakeCfg = {
    user: 'APLICACIONESAPYUMBO',
    password: 'secret-test',
    maxActionsPerRun: 2,
    notFoundCooldownMs: 6 * 60 * 60 * 1000,
  };

  // 1) Primera corrida: maxActionsPerRun=2 -> bloquea 2, difiere 1
  const s1 = await carteraSyncService.syncFromOracle({
    triggeredBy: 'test',
    now: new Date('2026-12-23T19:00:00Z'),
    deps: { repo, oracleClient: fakeOracle, superflexClient: fakeSf, config: fakeCfg },
  });
  assert.equal(s1.ok, true);
  assert.equal(s1.oracleTotal, 3);
  assert.equal(s1.blockedCount, 2);
  assert.equal(s1.deferredCount, 1);
  assert.equal(sfCalls.every((c) => c.adoptIfAlreadyInactive === true), true);
  assert.equal(repo.listActiveCarteraBlocks({}).length, 2);

  // 2) Segunda corrida: 2 ya bloqueados, intenta 55555555 -> DOCUMENT_NOT_FOUND
  const s2 = await carteraSyncService.syncFromOracle({
    triggeredBy: 'test',
    now: new Date('2026-12-23T19:05:00Z'),
    deps: { repo, oracleClient: fakeOracle, superflexClient: fakeSf, config: fakeCfg },
  });
  assert.equal(s2.alreadyBlockedCount, 2);
  assert.equal(s2.failedCount, 1);

  // 3) Tercera corrida dentro del cooldown: omite 55555555 sin volver a llamar a SuperFlex
  const callsBeforeCooldown = sfCalls.length;
  const s3 = await carteraSyncService.syncFromOracle({
    triggeredBy: 'test',
    now: new Date('2026-12-23T19:10:00Z'),
    deps: { repo, oracleClient: fakeOracle, superflexClient: fakeSf, config: fakeCfg },
  });
  assert.equal(s3.skippedCooldownCount, 1);
  assert.equal(sfCalls.length, callsBeforeCooldown);

  // 4) Si Oracle falla, NO desbloquea a nadie
  failOracle = true;
  const sErr = await carteraSyncService.syncFromOracle({
    triggeredBy: 'test',
    now: new Date('2026-12-23T19:15:00Z'),
    deps: { repo, oracleClient: fakeOracle, superflexClient: fakeSf, config: fakeCfg },
  });
  assert.equal(sErr.ok, false);
  assert.equal(repo.listActiveCarteraBlocks({}).length, 2);

  // 5) Cuando 1112470841 sale de ESTADO='B' en Oracle -> desbloqueo automático conservando historial
  failOracle = false;
  oracleRows = [
    { loginUsr: 'CV1002133873', document: '1002133873', estado: 'B', companyCode: '39627', company: 'MULTIRED' },
  ];
  const s4 = await carteraSyncService.syncFromOracle({
    triggeredBy: 'test',
    now: new Date('2026-12-23T19:20:00Z'),
    deps: { repo, oracleClient: fakeOracle, superflexClient: fakeSf, config: fakeCfg },
  });
  assert.equal(s4.ok, true);
  assert.equal(s4.unblockedCount, 1);
  assert.equal(repo.listActiveCarteraBlocks({ company: 'SERVIRED' }).length, 0);
  assert.equal(repo.listActiveCarteraBlocks({ company: 'MULTIRED' }).length, 1);
  const servHist = repo.listCarteraHistory({ company: 'SERVIRED' });
  assert.equal(servHist.length, 1);
  assert.equal(servHist[0].status, 'UNBLOCKED');
  assert.equal(servHist[0].unblocked_by, 'oracle-sync');
});

test('WhatsApp REINICIAR USUARIO bloquea si existe bloqueo activo de CARTERA en la empresa y permite los no bloqueados', async () => {
  repo.createCarteraBlock({
    document: '1112470841',
    company: 'SERVIRED',
    blocked_by: 'oracle-sync',
    block_message: 'Sincronizado desde Oracle BNET',
  });

  const resetCalls = [];
  const fakeResetClient = {
    async resetPassword(company, { document }) {
      resetCalls.push({ company, document });
      if (company === 'MULTIRED' && document === '1112470841') {
        return { ok: false, errorCode: 'DOCUMENT_NOT_FOUND', error: 'No existe' };
      }
      return { ok: true, company, document, mac: '02:42:AC:19:01:01' };
    },
  };

  // 1) SERVIRED bloqueado -> NO llama SuperFlex, referencia al documento consultado
  const rBlocked = await passwordResetService.handleIncoming({
    messageId: 'WA-CART-1',
    phoneNumber: '573001112233',
    chatId: '573001112233@c.us',
    rawMessage: 'REINICIAR USUARIO\n1112470841',
    client: fakeResetClient,
  });
  assert.equal(rBlocked.type, 'blocked-by-cartera');
  assert.match(rBlocked.text, /El usuario con documento 1112470841 se encuentra bloqueado por el área de CARTERA/i);
  assert.doesNotMatch(rBlocked.text, /Su usuario/i);
  assert.equal(resetCalls.length, 0);

  // 2) Mismo documento en MULTIRED (no bloqueado allí) -> continúa flujo normal
  const rOtherCompany = await passwordResetService.handleIncoming({
    messageId: 'WA-CART-2',
    phoneNumber: '573004445566',
    chatId: '573004445566@c.us',
    rawMessage: 'REINICIAR USUARIO\n1112470841',
    client: fakeResetClient,
  });
  assert.equal(rOtherCompany.type, 'queued');
  await rOtherCompany.completionPromise;
  assert.equal(resetCalls.length, 1);

  // 3) Contacto dual: SERVIRED bloqueado y no existe en MULTIRED -> responde bloqueo CARTERA
  const repliesDual = [];
  const rDual = await passwordResetService.handleIncoming({
    messageId: 'WA-CART-3',
    phoneNumber: '573008887766',
    chatId: '573008887766@c.us',
    rawMessage: 'REINICIAR USUARIO\n1112470841',
    sendReply: async (t) => repliesDual.push(t),
    client: fakeResetClient,
  });
  assert.equal(rDual.type, 'queued');
  await rDual.completionPromise;
  assert.match(repliesDual[0], /El usuario con documento 1112470841 se encuentra bloqueado por el área de CARTERA/i);

  // 4) Usuario NO bloqueado -> flujo normal intacto
  const rOk = await passwordResetService.handleIncoming({
    messageId: 'WA-CART-4',
    phoneNumber: '573001112233',
    chatId: '573001112233@c.us',
    rawMessage: 'REINICIAR USUARIO\n29583747',
    client: fakeResetClient,
  });
  assert.equal(rOk.type, 'queued');
  await rOk.completionPromise;
  assert.equal(repo.getPasswordResetRequestById(rOk.requestId).status, 'SUCCESS');
});

test('workerServer expone POST /user-status con adoptIfAlreadyInactive protegido por x-internal-token', async () => {
  let received = null;
  const workerApp = createWorkerApp({
    company: 'SERVIRED',
    internalToken: 'tok-us',
    userStatusExecutor: async (args) => {
      received = args;
      return { ok: true, company: 'SERVIRED', document: args.document, active: args.active, mac: '02:42:AC:19:01:01' };
    },
  });

  const unauth = await dispatch(workerApp, 'POST', '/user-status', {
    body: { document: '1112470841', active: false },
  });
  assert.equal(unauth.status, 401);

  const ok = await dispatch(workerApp, 'POST', '/user-status', {
    headers: { 'x-internal-token': 'tok-us' },
    body: { document: '1112470841', active: false, adoptIfAlreadyInactive: true },
  });
  assert.equal(ok.status, 200);
  assert.equal(received.adoptIfAlreadyInactive, true);
});

test('vistas renderCartera y renderUsers soportan rol cartera aislado con sync automática y tienen JS válido', () => {
  const htmlCarteraAdmin = renderCartera({ username: 'admin', role: 'admin' });
  assert.match(htmlCarteraAdmin, /Sincronizar ahora con Oracle/);
  assert.match(htmlCarteraAdmin, /ct-toggle-btn/);
  assert.match(htmlCarteraAdmin, /Usuarios bloqueados actualmente por CARTERA/);

  const htmlCarteraUser = renderCartera({ username: 'ana.cartera', role: 'cartera' });
  assert.match(htmlCarteraUser, /Sincronizar ahora con Oracle/);
  assert.doesNotMatch(htmlCarteraUser, /id="ct-toggle-btn"/);
  assert.doesNotMatch(htmlCarteraUser, /href="\/users"/);
  assert.doesNotMatch(htmlCarteraUser, /href="\/superflex"/);
  assert.doesNotMatch(htmlCarteraUser, /href="\/schedules"/);

  const htmlUsers = renderUsers({ username: 'admin', role: 'admin' });
  assert.match(htmlUsers, /value="cartera"/);

  for (const html of [htmlCarteraAdmin, htmlCarteraUser, htmlUsers]) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length > 0);
    for (const m of scripts) {
      assert.doesNotThrow(() => new vm.Script(m[1]));
    }
  }
});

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
const carteraService = require('../src/services/carteraService');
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
  db.exec('DELETE FROM users;');
});

test('admin crea usuario cartera, cartera solo accede a /cartera y /api/cartera/* y no a admin ni schedules', async () => {
  const adminAuth = { authorization: basicHeader('admin', 'adminpass-test') };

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

  // Permitido para cartera
  const me = await dispatch(app, 'GET', '/api/me', { headers: carteraAuth });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'cartera');

  const blocks = await dispatch(app, 'GET', '/api/cartera/blocks', { headers: carteraAuth });
  assert.equal(blocks.status, 200);
  assert.deepEqual(blocks.body.items, []);

  // Denegado para cartera (admin y scheduler)
  for (const forbiddenUrl of ['/api/users', '/api/dashboard', '/api/schedules', '/api/cash-closing/settings']) {
    const res = await dispatch(app, 'GET', forbiddenUrl, { headers: carteraAuth });
    assert.equal(res.status, 403, `cartera no debería acceder a ${forbiddenUrl}`);
  }

  // Scheduler no puede acceder a CARTERA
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
  const schedCartera = await dispatch(app, 'GET', '/api/cartera/blocks', { headers: schedAuth });
  assert.equal(schedCartera.status, 403);
});

test('carteraService bloquea/desbloquea en SERVIRED y MULTIRED, evita duplicados e inactivos externos y conserva historial', async () => {
  const sfCalls = [];
  const fakeClient = {
    async setUserActiveStatus(company, { document, active }) {
      sfCalls.push({ company, document, active });
      if (document === '55555555' && active === false) {
        return {
          ok: false,
          company,
          document,
          errorCode: 'ALREADY_INACTIVE_EXTERNAL',
          error: 'El usuario ya se encuentra inactivo en SuperFlex por una causa externa al módulo CARTERA.',
        };
      }
      if (document === '77777777' && active === false) {
        return {
          ok: false,
          company,
          document,
          errorCode: 'SUPERFLEX_UNREACHABLE',
          error: 'No hay conexión con SuperFlex.',
        };
      }
      return {
        ok: true,
        company,
        document,
        userFullName: company === 'SERVIRED' ? 'INDIRA DIAZ' : 'CARLOS PEREZ',
        active,
        mac: company === 'SERVIRED' ? '02:42:AC:19:01:01' : '02:42:AC:19:02:02',
        confirmationMessage: 'El registro se ha actualizado correctamente',
      };
    },
  };

  // 1) Bloquear en SERVIRED
  const bServ = await carteraService.blockUser({
    document: '1112470841',
    company: 'SERVIRED',
    actor: 'ana.cartera',
    client: fakeClient,
  });
  assert.equal(bServ.ok, true);
  assert.equal(bServ.item.company, 'SERVIRED');
  assert.equal(bServ.item.status, 'BLOCKED');

  // 2) Mismo documento en MULTIRED se gestiona por separado
  const bMult = await carteraService.blockUser({
    document: '1112470841',
    company: 'MULTIRED',
    actor: 'ana.cartera',
    client: fakeClient,
  });
  assert.equal(bMult.ok, true);
  assert.equal(bMult.item.company, 'MULTIRED');

  // 3) No permite bloquear dos veces en la misma empresa
  const callsBeforeDup = sfCalls.length;
  const dup = await carteraService.blockUser({
    document: '1112470841',
    company: 'SERVIRED',
    actor: 'ana.cartera',
    client: fakeClient,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.errorCode, 'ALREADY_BLOCKED_BY_CARTERA');
  assert.equal(sfCalls.length, callsBeforeDup);

  // 4) Usuario previamente inactivo por causa externa NO se registra como bloqueado por CARTERA
  const ext = await carteraService.blockUser({
    document: '55555555',
    company: 'SERVIRED',
    actor: 'ana.cartera',
    client: fakeClient,
  });
  assert.equal(ext.ok, false);
  assert.equal(ext.errorCode, 'ALREADY_INACTIVE_EXTERNAL');
  assert.equal(repo.findActiveCarteraBlock('55555555', 'SERVIRED'), null);

  // 5) Error de conexión en SuperFlex NO registra bloqueo exitoso
  const errConn = await carteraService.blockUser({
    document: '77777777',
    company: 'MULTIRED',
    actor: 'ana.cartera',
    client: fakeClient,
  });
  assert.equal(errConn.ok, false);
  assert.equal(errConn.errorCode, 'SUPERFLEX_UNREACHABLE');
  assert.equal(repo.findActiveCarteraBlock('77777777', 'MULTIRED'), null);

  // 6) Filtros en listado activo
  assert.equal(repo.listActiveCarteraBlocks({}).length, 2);
  assert.equal(repo.listActiveCarteraBlocks({ company: 'SERVIRED' }).length, 1);
  assert.equal(repo.listActiveCarteraBlocks({ document: '111247' }).length, 2);

  // 7) Si falla el desbloqueo en SuperFlex, sigue en el listado activo
  const failingUnblockClient = {
    async setUserActiveStatus() {
      return { ok: false, errorCode: 'SUPERFLEX_TIMEOUT', error: 'Timeout' };
    },
  };
  const failUnblock = await carteraService.unblockUser({
    blockId: bServ.item.id,
    actor: 'ana.cartera',
    client: failingUnblockClient,
  });
  assert.equal(failUnblock.ok, false);
  assert.equal(repo.findActiveCarteraBlock('1112470841', 'SERVIRED').status, 'BLOCKED');

  // 8) Desbloquear en SERVIRED lo quita del listado activo pero conserva historial
  const unbServ = await carteraService.unblockUser({
    blockId: bServ.item.id,
    actor: 'luis.cartera',
    client: fakeClient,
  });
  assert.equal(unbServ.ok, true);
  assert.equal(unbServ.item.status, 'UNBLOCKED');
  assert.equal(unbServ.item.unblocked_by, 'luis.cartera');
  assert.equal(repo.listActiveCarteraBlocks({ company: 'SERVIRED' }).length, 0);
  assert.equal(repo.listActiveCarteraBlocks({ company: 'MULTIRED' }).length, 1);
  assert.equal(repo.listCarteraHistory({ company: 'SERVIRED' }).length, 1);
  assert.equal(repo.listCarteraHistory({ company: 'SERVIRED' })[0].status, 'UNBLOCKED');
  assert.ok(repo.listCarteraOperationLogs({ document: '1112470841' }).length >= 4);
});

test('WhatsApp REINICIAR USUARIO bloquea si existe bloqueo activo de CARTERA en la empresa y permite los no bloqueados', async () => {
  repo.createCarteraBlock({
    document: '1112470841',
    company: 'SERVIRED',
    blocked_by: 'ana.cartera',
    block_message: 'Mora',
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

  // 1) SERVIRED bloqueado -> NO llama SuperFlex, devuelve mensaje oficial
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
  assert.equal(repo.getPasswordResetRequestById(rBlocked.requestId).error_code, 'BLOCKED_BY_CARTERA');

  // 2) Mismo documento en MULTIRED (NO bloqueado en MULTIRED) -> sí continúa flujo normal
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
  assert.equal(resetCalls[0].company, 'MULTIRED');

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
  assert.deepEqual(rDual.companies, ['MULTIRED']);
  await rDual.completionPromise;
  assert.match(repliesDual[0], /El usuario con documento 1112470841 se encuentra bloqueado por el área de CARTERA/i);
  assert.doesNotMatch(repliesDual[0], /Su usuario/i);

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

test('workerServer expone POST /user-status protegido por x-internal-token', async () => {
  const workerApp = createWorkerApp({
    company: 'SERVIRED',
    internalToken: 'tok-us',
    userStatusExecutor: async ({ document, active }) => ({
      ok: true,
      company: 'SERVIRED',
      document,
      active,
      mac: '02:42:AC:19:01:01',
    }),
  });

  const unauth = await dispatch(workerApp, 'POST', '/user-status', {
    body: { document: '1112470841', active: false },
  });
  assert.equal(unauth.status, 401);

  const bad = await dispatch(workerApp, 'POST', '/user-status', {
    headers: { 'x-internal-token': 'tok-us' },
    body: { document: 'abc', active: 'no' },
  });
  assert.equal(bad.status, 400);

  const ok = await dispatch(workerApp, 'POST', '/user-status', {
    headers: { 'x-internal-token': 'tok-us' },
    body: { document: '1112470841', active: false },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.active, false);
});

test('vistas renderCartera y renderUsers muestran el módulo y tienen JS inline válido', () => {
  const htmlCartera = renderCartera({ username: 'ana.cartera', role: 'cartera' });
  assert.match(htmlCartera, /BLOQUEAR USUARIO/);
  assert.match(htmlCartera, /Usuarios bloqueados por CARTERA/);
  assert.doesNotMatch(htmlCartera, /href="\/users"/);
  assert.doesNotMatch(htmlCartera, /href="\/superflex"/);

  const htmlUsers = renderUsers({ username: 'admin', role: 'admin' });
  assert.match(htmlUsers, /value="cartera"/);

  for (const html of [htmlCartera, htmlUsers]) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length > 0);
    for (const m of scripts) {
      assert.doesNotThrow(() => new vm.Script(m[1]));
    }
  }
});

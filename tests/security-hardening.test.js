'use strict';

process.env.DB_FILE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const { Duplex } = require('node:stream');
const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const auth = require('../src/auth');
const views = require('../src/views');
const { createApp } = require('../src/app');
const { createWorkerApp } = require('../src/superflex/workerServer');

let app = null;

function dispatch(expressApp, method, url, { headers = {}, rawBody = null, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr =
      rawBody === null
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
    req.method = method;
    req.headers = { host: 'localhost:3000' };
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    if (bodyStr !== null) {
      req.headers['content-type'] = contentType;
      req.headers['content-length'] = String(Buffer.byteLength(bodyStr));
      req.push(bodyStr);
    }
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      return origWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch (_) {
        json = null;
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: json,
        text,
      });
      return origEnd(chunk, encoding, cb);
    };

    expressApp(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

before(() => {
  migrate();
  app = createApp();
});

after(() => {
  closeDb();
});

test('XSS escaping en vistas renderDashboard, renderDetail y renderNumbers', () => {
  const dashHtml = views.renderDashboard({
    username: '<script>alert(1)</script>',
    role: 'admin',
  });
  assert.doesNotMatch(dashHtml, /<script>alert\(1\)<\/script>/);
  assert.match(dashHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(dashHtml, /esc\(e\.message\)/);
  assert.match(dashHtml, /\^data:image\\\/png;base64,/);

  const detailHtml = views.renderDetail('</script><script>alert(1)</script>', {
    username: 'admin',
    role: 'admin',
  });
  assert.doesNotMatch(detailHtml, /<\/script><script>alert\(1\)<\/script>/);
  assert.match(detailHtml, /encodeURIComponent\(HISTORY_ID\)/);

  const numHtml = views.renderNumbers({ username: 'admin', role: 'admin' });
  assert.doesNotMatch(numHtml, /onclick="openEdit/);
  assert.match(numHtml, /data-action="edit"/);
});

test('cookies malformadas o prototype-pollution no rompen el servidor', async () => {
  const r = await dispatch(app, 'GET', '/api/dashboard', {
    headers: {
      cookie: '__proto__=polluted; bad=%E0%A4%A; ' + auth.SESSION_COOKIE + '=invalid',
    },
  });
  assert.equal(r.status, 401);
});

test('POST /logout y cambio de contraseña invalidan el token de sesión vía token_version', async () => {
  const { hash, salt } = auth.hashPassword('claveSegura123');
  const createdId = repo.createUser({
    username: 'sec.user',
    password_hash: hash,
    password_salt: salt,
    role: 'scheduler',
    display_name: 'Sec User',
    enabled: 1,
    created_by: 'admin',
  });

  const loginRes = await dispatch(app, 'POST', '/login', {
    rawBody: 'username=sec.user&password=' + encodeURIComponent('claveSegura123'),
    contentType: 'application/x-www-form-urlencoded',
  });
  assert.equal(loginRes.status, 302);
  const setCookie = String(loginRes.headers['set-cookie'] || '');
  const m = setCookie.match(new RegExp(auth.SESSION_COOKIE + '=([^;]+)'));
  assert.ok(m && m[1], 'Debe emitir cookie de sesión');
  const cookieHeader = `${auth.SESSION_COOKIE}=${m[1]}`;

  // Token funciona inicialmente
  const rOk = await dispatch(app, 'GET', '/api/schedules', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(rOk.status, 200);

  // Logout invalida token_version
  const logoutRes = await dispatch(app, 'POST', '/logout', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(logoutRes.status, 302);

  const rAfterLogout = await dispatch(app, 'GET', '/api/schedules', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(rAfterLogout.status, 401);

  // Nuevo login -> cambiar contraseña invalida la sesión anterior
  const loginRes2 = await dispatch(app, 'POST', '/login', {
    rawBody: 'username=sec.user&password=' + encodeURIComponent('claveSegura123'),
    contentType: 'application/x-www-form-urlencoded',
  });
  const m2 = String(loginRes2.headers['set-cookie'] || '').match(
    new RegExp(auth.SESSION_COOKIE + '=([^;]+)')
  );
  const cookie2 = `${auth.SESSION_COOKIE}=${m2[1]}`;
  const nextCreds = auth.hashPassword('claveNueva999');
  repo.updateUser(createdId, {
    password_hash: nextCreds.hash,
    password_salt: nextCreds.salt,
  });

  const rAfterPassChange = await dispatch(app, 'GET', '/api/schedules', {
    headers: { cookie: cookie2 },
  });
  assert.equal(rAfterPassChange.status, 401);
});

test('defensa CSRF Origin, validación :id y 404 JSON para /api/*', async () => {
  const adminHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  const rCsrf = await dispatch(app, 'POST', '/api/allowed-numbers', {
    headers: {
      authorization: adminHeader,
      host: 'localhost:3000',
      origin: 'https://evil.example',
    },
    rawBody: { phone: '3001112233', label: 'X' },
  });
  assert.equal(rCsrf.status, 403);

  const rBadId = await dispatch(app, 'GET', '/history/abc', {
    headers: { authorization: adminHeader },
  });
  // /history/:id con auth básica no tiene cookie de sesión web -> redirige o valida; probemos en API
  assert.ok(rBadId.status === 302 || rBadId.status === 400);

  const rBadApiId = await dispatch(app, 'GET', '/api/history/not-a-number', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rBadApiId.status, 400);

  const rNotFound = await dispatch(app, 'GET', '/api/nonexistent-endpoint', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rNotFound.status, 404);
  assert.equal(typeof rNotFound.body, 'object');
  assert.ok(rNotFound.body.error);
});

test('workerServer falla cerrado (503) cuando internalToken está vacío', async () => {
  const workerApp = createWorkerApp({
    company: 'SERVIRED',
    internalToken: '',
  });
  const rMac = await dispatch(workerApp, 'GET', '/mac');
  assert.equal(rMac.status, 503);
  assert.equal(rMac.body.errorCode, 'INTERNAL_TOKEN_NOT_CONFIGURED');

  const rAssign = await dispatch(workerApp, 'POST', '/assign', {
    rawBody: { document: '12345678' },
  });
  assert.equal(rAssign.status, 503);
});

test('mantenimiento de arranque: recoverStaleSuperflexRequests y pruneOldActivityLogs funcionan sin error', () => {
  const { getDb } = require('../src/database');
  const db = getDb();
  db.prepare(
    `INSERT INTO activity_logs (level, component, message, created_at) VALUES (?, ?, ?, ?)`
  ).run('info', 'test', 'log viejo', '2020-01-01 00:00:00');
  db.prepare(
    `INSERT INTO activity_logs (level, component, message, created_at) VALUES (?, ?, ?, ?)`
  ).run('info', 'test', 'log reciente', '2099-01-01 00:00:00');

  const recovered = repo.recoverStaleSuperflexRequests();
  assert.equal(typeof recovered.papeleriaRecovered, 'number');
  assert.equal(typeof recovered.passwordResetRecovered, 'number');

  const pruned = repo.pruneOldActivityLogs(30);
  assert.ok(pruned >= 1);
  const rem = db.prepare(`SELECT message FROM activity_logs WHERE component = 'test'`).all();
  assert.deepEqual(
    rem.map((r) => r.message),
    ['log reciente']
  );
});

test('defensa CSRF permite POST mismo origen con puerto personalizado y x-forwarded-host', async () => {
  const adminHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  const rSamePort = await dispatch(app, 'POST', '/api/allowed-numbers', {
    headers: {
      authorization: adminHeader,
      host: 'transfer-bot:3000',
      'x-forwarded-host': '10.98.98.116:8080',
      origin: 'http://10.98.98.116:8080',
    },
    rawBody: { phone_number: '3005556677', label: 'Prueba Puerto' },
  });
  assert.notEqual(rSamePort.status, 403);
  assert.equal(rSamePort.status, 201);

  const rCross = await dispatch(app, 'POST', '/api/allowed-numbers', {
    headers: {
      authorization: adminHeader,
      host: '10.98.98.116:8080',
      origin: 'http://10.98.98.116:9999',
    },
    rawBody: { phone: '3005556678', label: 'Bloqueado' },
  });
  assert.equal(rCross.status, 403);
});

test('POST /logout revoca también la sesión del administrador principal (.env)', async () => {
  const loginRes = await dispatch(app, 'POST', '/login', {
    rawBody: 'username=admin&password=' + encodeURIComponent('adminpass-test'),
    contentType: 'application/x-www-form-urlencoded',
  });
  assert.equal(loginRes.status, 302);
  const m = String(loginRes.headers['set-cookie'] || '').match(
    new RegExp(auth.SESSION_COOKIE + '=([^;]+)')
  );
  assert.ok(m && m[1]);
  const cookieHeader = `${auth.SESSION_COOKIE}=${m[1]}`;

  const rBefore = await dispatch(app, 'GET', '/api/dashboard', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(rBefore.status, 200);

  const rLogout = await dispatch(app, 'POST', '/logout', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(rLogout.status, 302);

  const rAfter = await dispatch(app, 'GET', '/api/dashboard', {
    headers: { cookie: cookieHeader },
  });
  assert.equal(rAfter.status, 401);
});

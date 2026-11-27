'use strict';

process.env.DB_FILE = ':memory:';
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
const { createApp } = require('../src/app');

let app = null;
const adminAuthHeader =
  'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');
let schedulerAuthHeader = '';

function dispatch(method, url, { headers = {}, body = null } = {}) {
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
    req.headers = {};
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    if (raw !== null) {
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(raw));
    }
    if (raw !== null) req.push(raw);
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
      resolve({ status: res.statusCode, body: json, text });
      return origEnd(chunk, encoding, cb);
    };

    app(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

before(() => {
  migrate();
  const { hash, salt } = auth.hashPassword('schedpass123');
  repo.createUser({
    username: 'prog.test',
    password_hash: hash,
    password_salt: salt,
    role: 'scheduler',
    display_name: 'Programador Test',
    enabled: 1,
    created_by: 'admin',
  });
  schedulerAuthHeader =
    'Basic ' + Buffer.from('prog.test:schedpass123').toString('base64');
  app = createApp();
});

after(() => {
  closeDb();
});

test('repo: editar solo etiqueta mantiene número y created_at', () => {
  repo.addAllowedNumber('573001112233', 'Inicial');
  const beforeRow = repo
    .listAllowedNumbers()
    .find((n) => n.phone_number === '3001112233');
  assert.ok(beforeRow);

  const res = repo.updateAllowedNumber('3001112233', { label: 'Editado' });
  assert.equal(res.ok, true);
  assert.equal(res.item.phone_number, '3001112233');
  assert.equal(res.item.label, 'Editado');
  assert.equal(res.item.created_at, beforeRow.created_at);
  assert.equal(repo.getNumberLabel('573001112233'), 'Editado');
});

test('repo: editar número normaliza a últimos 10 dígitos y actualiza autorización', () => {
  repo.addAllowedNumber('3002223344', 'Colocador');
  assert.equal(repo.isAllowedNumber('3002223344'), true);

  const res = repo.updateAllowedNumber('3002223344', {
    phone_number: '573009876543',
  });
  assert.equal(res.ok, true);
  assert.equal(res.item.phone_number, '3009876543');
  assert.equal(res.item.label, 'Colocador');
  assert.equal(repo.isAllowedNumber('3002223344'), false);
  assert.equal(repo.isAllowedNumber('3009876543'), true);
  assert.equal(repo.isAllowedNumber('573009876543'), true);
});

test('repo: editar con mismo número normalizado actualiza etiqueta sin conflicto', () => {
  const res = repo.updateAllowedNumber('3009876543', {
    phone_number: '573009876543',
    label: 'Mismo numero',
  });
  assert.equal(res.ok, true);
  assert.equal(res.item.phone_number, '3009876543');
  assert.equal(res.item.label, 'Mismo numero');
});

test('repo: limpiar etiqueta la guarda como null', () => {
  const res = repo.updateAllowedNumber('3009876543', { label: '   ' });
  assert.equal(res.ok, true);
  assert.equal(res.item.label, null);
  assert.equal(repo.getNumberLabel('3009876543'), null);
});

test('repo: editar número inexistente retorna not_found', () => {
  const res = repo.updateAllowedNumber('3999999999', { label: 'Nada' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'not_found');
});

test('repo: cambiar número a otro ya registrado retorna conflict sin modificar ninguno', () => {
  repo.addAllowedNumber('3004445566', 'Numero A');
  repo.addAllowedNumber('3005556677', 'Numero B');

  const res = repo.updateAllowedNumber('3004445566', {
    phone_number: '573005556677',
    label: 'Intento conflicto',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'conflict');
  assert.equal(repo.getNumberLabel('3004445566'), 'Numero A');
  assert.equal(repo.getNumberLabel('3005556677'), 'Numero B');
});

test('API PATCH /api/allowed-numbers/:phone actualiza número y etiqueta con auth admin', async () => {
  repo.addAllowedNumber('3111112233', 'Antes');

  const r = await dispatch('PATCH', '/api/allowed-numbers/3111112233', {
    headers: { Authorization: adminAuthHeader },
    body: { phone_number: '573114445566', label: 'Despues' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.normalizedKey, '3114445566');
  assert.equal(r.body.item.phone_number, '3114445566');
  assert.equal(r.body.item.label, 'Despues');
  assert.ok(Array.isArray(r.body.items));
  assert.equal(repo.isAllowedNumber('3111112233'), false);
  assert.equal(repo.isAllowedNumber('3114445566'), true);
});

test('API PATCH /api/allowed-numbers/:phone valida errores 400, 401, 403, 404 y 409', async () => {
  const rShort = await dispatch('PATCH', '/api/allowed-numbers/3114445566', {
    headers: { Authorization: adminAuthHeader },
    body: { phone_number: '12345' },
  });
  assert.equal(rShort.status, 400);

  const rEmpty = await dispatch('PATCH', '/api/allowed-numbers/3114445566', {
    headers: { Authorization: adminAuthHeader },
    body: {},
  });
  assert.equal(rEmpty.status, 400);

  const rNotFound = await dispatch('PATCH', '/api/allowed-numbers/3888888888', {
    headers: { Authorization: adminAuthHeader },
    body: { label: 'No existe' },
  });
  assert.equal(rNotFound.status, 404);

  repo.addAllowedNumber('3117778899', 'Otro');
  const rConflict = await dispatch('PATCH', '/api/allowed-numbers/3114445566', {
    headers: { Authorization: adminAuthHeader },
    body: { phone_number: '3117778899' },
  });
  assert.equal(rConflict.status, 409);

  const rForbidden = await dispatch('PATCH', '/api/allowed-numbers/3114445566', {
    headers: { Authorization: schedulerAuthHeader },
    body: { label: 'Sin permiso' },
  });
  assert.equal(rForbidden.status, 403);

  const rUnauth = await dispatch('PATCH', '/api/allowed-numbers/3114445566', {
    body: { label: 'Anon' },
  });
  assert.equal(rUnauth.status, 401);
});

'use strict';

process.env.DB_FILE = ':memory:';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';
process.env.SUPERFLEX_INTERNAL_TOKEN = 'internal-secret-test';

const { Duplex } = require('node:stream');
const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const auth = require('../src/auth');
const { createApp } = require('../src/app');
const superflexClient = require('../src/services/superflexClient');
const { createWorkerApp } = require('../src/superflex/workerServer');
const { parseMacList } = require('../src/superflex/trayClient');

let app = null;
const adminAuthHeader =
  'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');
let schedulerAuthHeader = '';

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
    req.headers = {};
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

    expressApp(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

before(() => {
  migrate();
  const { hash, salt } = auth.hashPassword('schedpass123');
  repo.createUser({
    username: 'prog.sf',
    password_hash: hash,
    password_salt: salt,
    role: 'scheduler',
    display_name: 'Programador SF',
    enabled: 1,
    created_by: 'admin',
  });
  schedulerAuthHeader =
    'Basic ' + Buffer.from('prog.sf:schedpass123').toString('base64');

  repo.createPapeleriaRequest({
    message_id: 'API-PAP-1',
    phone_number: '573001112233',
    contact_label: 'Emilse Perlaza - SERVIRED',
    company: 'SERVIRED',
    document: '38668841',
    status: 'SUCCESS',
    unit_detected: 'ROLLO',
    quantity_assigned: 5,
    worker_mac: '02:42:AC:19:01:01',
    raw_message: 'asignar papeleria\n38668841.',
  });

  app = createApp();
});

after(() => {
  closeDb();
});

test('parseMacList extrae MACs válidas del JSON de superflex-tray-icon.jar', () => {
  assert.deepEqual(
    parseMacList('["02:42:ac:19:01:01","invalid","00:11:22:33:44:55"]'),
    ['02:42:AC:19:01:01', '00:11:22:33:44:55']
  );
  assert.deepEqual(parseMacList('[]'), []);
  assert.deepEqual(parseMacList('no-json'), []);
});

test('API admin /api/superflex/macs y /api/papeleria respetan autenticación y roles', async () => {
  const origGetAll = superflexClient.getAllCompaniesStatus;
  superflexClient.getAllCompaniesStatus = async () => ({
    items: [
      {
        company: 'SERVIRED',
        ok: true,
        mac: '02:42:AC:19:01:01',
        macs: ['02:42:AC:19:01:01'],
        trayReachable: true,
        sessionActive: true,
        user: '123456',
      },
      {
        company: 'MULTIRED',
        ok: true,
        mac: '02:42:AC:19:02:02',
        macs: ['02:42:AC:19:02:02'],
        trayReachable: true,
        sessionActive: false,
        user: '1234567',
      },
    ],
    macsDistinct: true,
    updatedAt: new Date().toISOString(),
  });

  try {
    const rUnauth = await dispatch(app, 'GET', '/api/superflex/macs');
    assert.equal(rUnauth.status, 401);

    const rSched = await dispatch(app, 'GET', '/api/superflex/macs', {
      headers: { Authorization: schedulerAuthHeader },
    });
    assert.equal(rSched.status, 403);

    const rAdmin = await dispatch(app, 'GET', '/api/superflex/macs', {
      headers: { Authorization: adminAuthHeader },
    });
    assert.equal(rAdmin.status, 200);
    assert.equal(rAdmin.body.macsDistinct, true);
    assert.equal(rAdmin.body.items[0].mac, '02:42:AC:19:01:01');
    assert.equal(rAdmin.body.items[1].mac, '02:42:AC:19:02:02');

    const rHist = await dispatch(app, 'GET', '/api/papeleria?company=SERVIRED', {
      headers: { Authorization: adminAuthHeader },
    });
    assert.equal(rHist.status, 200);
    assert.equal(rHist.body.total, 1);
    assert.equal(rHist.body.items[0].document, '38668841');
  } finally {
    superflexClient.getAllCompaniesStatus = origGetAll;
  }
});

test('workerServer expone /health, /mac y /assign protegido por token interno', async () => {
  const workerApp = createWorkerApp({
    company: 'SERVIRED',
    user: '123456',
    internalToken: 'tok-123',
    trayClient: {
      async getMacInfo() {
        return {
          reachable: true,
          mac: '02:42:AC:19:01:01',
          macs: ['02:42:AC:19:01:01'],
          estado: 'ok',
        };
      },
    },
    session: {
      getSessionState() {
        return { sessionActive: true };
      },
    },
    executor: async ({ document }) => ({
      ok: true,
      company: 'SERVIRED',
      document,
      mac: '02:42:AC:19:01:01',
      paper: { unitDetected: 'ROLLO', quantityAssigned: 5 },
    }),
    inventoryChecker: async () => ({
      ok: true,
      company: 'SERVIRED',
      mac: '02:42:AC:19:01:01',
      inventory: { confirmed: true, availableRolls: 20, rowCount: 1 },
    }),
  });

  const rHealth = await dispatch(workerApp, 'GET', '/health');
  assert.equal(rHealth.status, 200);
  assert.equal(rHealth.body.company, 'SERVIRED');

  const rInvNoTok = await dispatch(workerApp, 'GET', '/inventory');
  assert.equal(rInvNoTok.status, 401);

  const rInv = await dispatch(workerApp, 'GET', '/inventory', {
    headers: { 'x-internal-token': 'tok-123' },
  });
  assert.equal(rInv.status, 200);
  assert.equal(rInv.body.ok, true);
  assert.equal(rInv.body.inventory.availableRolls, 20);

  const rMacNoTok = await dispatch(workerApp, 'GET', '/mac');
  assert.equal(rMacNoTok.status, 401);

  const rMac = await dispatch(workerApp, 'GET', '/mac', {
    headers: { 'x-internal-token': 'tok-123' },
  });
  assert.equal(rMac.status, 200);
  assert.equal(rMac.body.mac, '02:42:AC:19:01:01');
  assert.equal(rMac.body.sessionActive, true);

  const rBadDoc = await dispatch(workerApp, 'POST', '/assign', {
    headers: { 'x-internal-token': 'tok-123' },
    body: { document: 'abc' },
  });
  assert.equal(rBadDoc.status, 400);

  const rAssign = await dispatch(workerApp, 'POST', '/assign', {
    headers: { 'x-internal-token': 'tok-123' },
    body: { document: '38668841', requestId: 10 },
  });
  assert.equal(rAssign.status, 200);
  assert.equal(rAssign.body.ok, true);
  assert.equal(rAssign.body.mac, '02:42:AC:19:01:01');
  assert.equal(rAssign.body.paper.quantityAssigned, 5);
});

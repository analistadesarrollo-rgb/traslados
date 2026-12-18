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
const {
  isPasswordResetCommand,
  parsePasswordResetCommand,
} = require('../src/services/passwordResetValidation');
const passwordResetService = require('../src/services/passwordResetService');
const { createWorkerApp } = require('../src/superflex/workerServer');
const { isSessionExpiredResponse } = require('../src/superflex/passwordReset');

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
  repo.addAllowedNumber('573001112233', 'Emilse Perlaza - SERVIRED');
  repo.addAllowedNumber('573009998877', 'Juan David Garzón');
  repo.addAllowedNumber('573007776655', 'Usuario Sin Empresa');
  repo.addAllowedNumber('573008887766', 'Monitoreo - SERVIRED - MULTIRED');
});

after(() => {
  closeDb();
});

test('isPasswordResetCommand y parsePasswordResetCommand reconocen variantes válidas y rechazan inválidas', () => {
  assert.equal(isPasswordResetCommand('Reiniciar usuario\n\n29583747'), true);
  assert.equal(isPasswordResetCommand('  reiniciar   usuario  1112483634. '), true);
  assert.equal(isPasswordResetCommand('asignar papeleria\n38668841.'), false);
  assert.equal(isPasswordResetCommand('TRASLADO\n123456\nCENTRO'), false);

  const p1 = parsePasswordResetCommand('Reiniciar usuario\n\n29583747');
  assert.equal(p1.ok, true);
  assert.equal(p1.document, '29583747');

  const p2 = parsePasswordResetCommand('Reiniciar usuario\nDocumento: 1112483634.');
  assert.equal(p2.ok, true);
  assert.equal(p2.document, '1112483634');

  assert.equal(parsePasswordResetCommand('Reiniciar usuario').ok, false);
  assert.equal(parsePasswordResetCommand('Reiniciar usuario\nabc').ok, false);
  assert.equal(parsePasswordResetCommand('Reiniciar usuario\n123').ok, false);
});

test('passwordResetService enruta SERVIRED desde allowed_numbers, persiste y evita duplicados', async () => {
  const replies = [];
  let calls = 0;
  const fakeClient = {
    async resetPassword(company, payload) {
      calls += 1;
      assert.equal(company, 'SERVIRED');
      assert.equal(payload.document, '1112483634');
      return {
        ok: true,
        company: 'SERVIRED',
        document: '1112483634',
        mac: '02:42:AC:19:01:01',
        confirmationMessage: 'Contraseña restablecida correctamente.',
      };
    },
  };

  const res = await passwordResetService.handleIncoming({
    messageId: 'MSG-PWD-SR-1',
    phoneNumber: '573001112233',
    chatId: '573001112233@c.us',
    rawMessage: 'Reiniciar usuario\n\n1112483634',
    contactInfo: { contactName: 'Ignorado MULTIRED' },
    sendReply: async (t) => replies.push(t),
    client: fakeClient,
  });

  assert.equal(res.type, 'queued');
  assert.match(res.text, /Empresa: SERVIRED/);
  assert.match(res.text, /Documento: 1112483634/);
  await res.completionPromise;

  assert.equal(calls, 1);
  assert.equal(
    replies[0],
    'El restablecimiento de contraseña del usuario con documento 1112483634 se realizó correctamente.'
  );

  const row = repo.getPasswordResetRequestById(res.requestId);
  assert.equal(row.status, 'SUCCESS');
  assert.equal(row.company, 'SERVIRED');
  assert.equal(row.worker_mac, '02:42:AC:19:01:01');

  // Duplicado idempotente por message_id
  const dup = await passwordResetService.handleIncoming({
    messageId: 'MSG-PWD-SR-1',
    phoneNumber: '573001112233',
    chatId: '573001112233@c.us',
    rawMessage: 'Reiniciar usuario\n\n1112483634',
    sendReply: async (t) => replies.push(t),
    client: fakeClient,
  });
  assert.equal(dup.type, 'duplicate-success');
  assert.equal(calls, 1);
});

test('passwordResetService enruta MULTIRED por contacto WhatsApp y reporta fallos sin confirmar éxito', async () => {
  const replies = [];
  const res = await passwordResetService.handleIncoming({
    messageId: 'MSG-PWD-MR-1',
    phoneNumber: '573009998877',
    chatId: '573009998877@c.us',
    rawMessage: 'Reiniciar usuario\n29583747.',
    contactInfo: { contactName: 'Juan David Garzón - MULTIRED' },
    sendReply: async (t) => replies.push(t),
    client: {
      async resetPassword(company, payload) {
        assert.equal(company, 'MULTIRED');
        assert.equal(payload.document, '29583747');
        return {
          ok: false,
          company: 'MULTIRED',
          mac: '02:42:AC:19:02:02',
          errorCode: 'RESET_NOT_CONFIRMED',
          error: 'SuperFlex no confirmó el restablecimiento de la contraseña.',
        };
      },
    },
  });

  assert.equal(res.type, 'queued');
  await res.completionPromise;
  assert.match(replies[0], /No fue posible restablecer la contraseña/);
  assert.doesNotMatch(replies[0], /se realizó correctamente/);
  const row = repo.getPasswordResetRequestById(res.requestId);
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'RESET_NOT_CONFIRMED');
});

test('passwordResetService rechaza no autorizados y contactos sin empresa', async () => {
  let called = false;
  const fakeClient = {
    async resetPassword() {
      called = true;
      return { ok: true };
    },
  };

  const unauth = await passwordResetService.handleIncoming({
    messageId: 'MSG-PWD-UNAUTH',
    phoneNumber: '573999999999',
    chatId: '573999999999@c.us',
    rawMessage: 'Reiniciar usuario\n29583747',
    client: fakeClient,
  });
  assert.equal(unauth.type, 'unauthorized');

  const noComp = await passwordResetService.handleIncoming({
    messageId: 'MSG-PWD-NOCOMP',
    phoneNumber: '573007776655',
    chatId: '573007776655@c.us',
    rawMessage: 'Reiniciar usuario\n29583747',
    contactInfo: { contactName: 'Sin Empresa' },
    client: fakeClient,
  });
  assert.equal(noComp.type, 'company-not-identified');
  assert.equal(called, false);
});

test('passwordResetService serializa por empresa y permite concurrencia entre empresas distintas', async () => {
  const events = [];
  const fakeClient = {
    async resetPassword(company, { document }) {
      events.push(`start:${company}:${document}`);
      await new Promise((r) => setTimeout(r, company === 'SERVIRED' ? 40 : 15));
      events.push(`end:${company}:${document}`);
      return { ok: true, company, document, mac: '02:42:AC:19:01:01' };
    },
  };

  const r1 = await passwordResetService.handleIncoming({
    messageId: 'CONC-PWD-S1',
    phoneNumber: '573001112233',
    rawMessage: 'Reiniciar usuario\n1112483634',
    client: fakeClient,
  });
  const r2 = await passwordResetService.handleIncoming({
    messageId: 'CONC-PWD-S2',
    phoneNumber: '573001112233',
    rawMessage: 'Reiniciar usuario\n1112483635',
    client: fakeClient,
  });
  const r3 = await passwordResetService.handleIncoming({
    messageId: 'CONC-PWD-M1',
    phoneNumber: '573009998877',
    rawMessage: 'Reiniciar usuario\n29583747',
    contactInfo: { contactName: 'MULTIRED' },
    client: fakeClient,
  });

  await Promise.all([r1.completionPromise, r2.completionPromise, r3.completionPromise]);
  assert.ok(events.indexOf('end:SERVIRED:1112483634') < events.indexOf('start:SERVIRED:1112483635'));
  assert.ok(events.indexOf('end:MULTIRED:29583747') < events.indexOf('end:SERVIRED:1112483635'));
});

test('workerServer expone POST /reset-password protegido por token interno', async () => {
  const workerApp = createWorkerApp({
    company: 'SERVIRED',
    internalToken: 'tok-pwd',
    passwordResetExecutor: async ({ document }) => ({
      ok: true,
      company: 'SERVIRED',
      document,
      mac: '02:42:AC:19:01:01',
    }),
  });

  const unauth = await dispatch(workerApp, 'POST', '/reset-password', {
    body: { document: '1112483634' },
  });
  assert.equal(unauth.status, 401);

  const badDoc = await dispatch(workerApp, 'POST', '/reset-password', {
    headers: { 'x-internal-token': 'tok-pwd' },
    body: { document: 'abc' },
  });
  assert.equal(badDoc.status, 400);

  const ok = await dispatch(workerApp, 'POST', '/reset-password', {
    headers: { 'x-internal-token': 'tok-pwd' },
    body: { document: '1112483634', requestId: 5 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.document, '1112483634');
});

test('passwordResetService soporta etiqueta dual Monitoreo - SERVIRED - MULTIRED con fallback solo si DOCUMENT_NOT_FOUND', async () => {
  // 1) Existe en SERVIRED
  const calls1 = [];
  const replies1 = [];
  const r1 = await passwordResetService.handleIncoming({
    messageId: 'PWD-DUAL-1',
    phoneNumber: '573008887766',
    rawMessage: 'Reiniciar usuario\n1112483634',
    sendReply: async (t) => replies1.push(t),
    client: {
      async resetPassword(company, { document }) {
        calls1.push(company);
        return { ok: true, company, document, mac: '02:42:AC:19:01:01' };
      },
    },
  });
  await r1.completionPromise;
  assert.deepEqual(calls1, ['SERVIRED']);
  assert.match(replies1[0], /se realizó correctamente/);

  // 2) DOCUMENT_NOT_FOUND en SERVIRED -> continúa en MULTIRED
  const calls2 = [];
  const replies2 = [];
  const r2 = await passwordResetService.handleIncoming({
    messageId: 'PWD-DUAL-2',
    phoneNumber: '573008887766',
    rawMessage: 'Reiniciar usuario\n29583747',
    sendReply: async (t) => replies2.push(t),
    client: {
      async resetPassword(company, { document }) {
        calls2.push(company);
        if (company === 'SERVIRED') {
          return { ok: false, errorCode: 'DOCUMENT_NOT_FOUND', error: 'No encontrado' };
        }
        return { ok: true, company, document, mac: '02:42:AC:19:02:02' };
      },
    },
  });
  await r2.completionPromise;
  assert.deepEqual(calls2, ['SERVIRED', 'MULTIRED']);
  assert.match(replies2[0], /29583747 se realizó correctamente/);
  assert.equal(repo.getPasswordResetRequestById(r2.requestId).company, 'MULTIRED');

  // 3) No encontrado en ninguna de las dos
  const calls3 = [];
  const replies3 = [];
  const r3 = await passwordResetService.handleIncoming({
    messageId: 'PWD-DUAL-3',
    phoneNumber: '573008887766',
    rawMessage: 'Reiniciar usuario\n99999999',
    sendReply: async (t) => replies3.push(t),
    client: {
      async resetPassword(company) {
        calls3.push(company);
        return { ok: false, errorCode: 'DOCUMENT_NOT_FOUND', error: 'No existe' };
      },
    },
  });
  await r3.completionPromise;
  assert.deepEqual(calls3, ['SERVIRED', 'MULTIRED']);
  assert.match(replies3[0], /SERVIRED ni en MULTIRED/);

  // 4) Error distinto de DOCUMENT_NOT_FOUND en SERVIRED -> NO intenta MULTIRED
  const calls4 = [];
  const r4 = await passwordResetService.handleIncoming({
    messageId: 'PWD-DUAL-4',
    phoneNumber: '573008887766',
    rawMessage: 'Reiniciar usuario\n1112483634',
    client: {
      async resetPassword(company) {
        calls4.push(company);
        return { ok: false, errorCode: 'RESET_FAILED', error: 'Error interno' };
      },
    },
  });
  await r4.completionPromise;
  assert.deepEqual(calls4, ['SERVIRED']);
});

test('isSessionExpiredResponse detecta HTTP 401/403 y mensajes de sesión expirada (incluyendo mojibake)', () => {
  assert.equal(isSessionExpiredResponse(401, ''), true);
  assert.equal(isSessionExpiredResponse(403, ''), true);
  assert.equal(isSessionExpiredResponse(200, 'La sesión ha expirado, vuelva a iniciar sesión'), true);
  assert.equal(isSessionExpiredResponse(400, 'La sesiÃ³n ha expirado, vuelva a iniciar sesiÃ³n'), true);
  assert.equal(isSessionExpiredResponse(200, 'No se encuentra información.'), false);
  assert.equal(isSessionExpiredResponse(404, 'No se encuentra información.'), false);
  assert.equal(isSessionExpiredResponse(200, ''), false);
});

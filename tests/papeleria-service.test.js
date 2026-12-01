'use strict';

process.env.DB_FILE = ':memory:';
process.env.LOG_LEVEL = 'error';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const papeleriaService = require('../src/services/papeleriaService');

before(() => {
  migrate();
  repo.addAllowedNumber('573001111111', 'Emilse Perlaza - SERVIRED');
  repo.addAllowedNumber('573002222222', 'Juan David Garzón');
  repo.addAllowedNumber('573003333333', 'Contacto Sin Empresa');
  repo.addAllowedNumber('573004444444', 'Monitoreo - SERVIRED - MULTIRED');
});

after(() => closeDb());

test('enruta SERVIRED usando etiqueta de allowed_numbers, persiste y evita duplicados', async () => {
  const replies = [];
  const calls = [];
  const mockClient = {
    async assignPapeleria(company, args) {
      calls.push({ company, ...args });
      return {
        ok: true,
        company,
        mac: '02:42:AC:19:01:01',
        paper: {
          unitDetected: 'CAJA',
          targetUnit: 'ROLLO',
          quantityAssigned: 5,
          serieAlf: 'G1S',
          numeroInicial: '0005204501',
          numeroFinal: '0005300000',
        },
      };
    },
  };

  const res = await papeleriaService.handleIncoming({
    messageId: 'PAP-MSG-1',
    phoneNumber: '573001111111',
    chatId: '573001111111@c.us',
    rawMessage: 'asignar papeleria\n\n38668841.',
    contactInfo: {},
    sendReply: async (txt) => replies.push(txt),
    client: mockClient,
  });

  assert.equal(res.type, 'processing');
  assert.equal(res.company, 'SERVIRED');
  assert.match(res.text, /SERVIRED/);
  assert.match(res.text, /38668841/);

  await res.completionPromise;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].company, 'SERVIRED');
  assert.equal(calls[0].document, '38668841');
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Asignación de papelería realizada correctamente/);
  assert.match(replies[0], /5 ROLLOS/);

  const row = repo.getPapeleriaRequestById(res.requestId);
  assert.equal(row.status, 'SUCCESS');
  assert.equal(row.company, 'SERVIRED');
  assert.equal(row.unit_detected, 'CAJA');
  assert.equal(row.quantity_assigned, 5);
  assert.equal(row.worker_mac, '02:42:AC:19:01:01');

  // Idempotencia: mismo messageId no vuelve a ejecutar
  const dup = await papeleriaService.handleIncoming({
    messageId: 'PAP-MSG-1',
    phoneNumber: '573001111111',
    chatId: '573001111111@c.us',
    rawMessage: 'asignar papeleria\n\n38668841.',
    client: mockClient,
  });
  assert.equal(dup.type, 'duplicate-success');
  assert.equal(calls.length, 1);
});

test('enruta MULTIRED usando nombre del contacto WhatsApp como fallback', async () => {
  const replies = [];
  const mockClient = {
    async assignPapeleria(company) {
      return {
        ok: true,
        company,
        mac: '02:42:AC:19:02:02',
        paper: { unitDetected: 'ROLLO', quantityAssigned: 5 },
      };
    },
  };

  const res = await papeleriaService.handleIncoming({
    messageId: 'PAP-MSG-2',
    phoneNumber: '573002222222',
    chatId: '573002222222@c.us',
    rawMessage: 'asignar papeleria\n38668841.',
    contactInfo: { contactName: 'Juan David Garzón - MULTIRED' },
    sendReply: async (txt) => replies.push(txt),
    client: mockClient,
  });

  assert.equal(res.type, 'processing');
  assert.equal(res.company, 'MULTIRED');
  await res.completionPromise;
  const row = repo.getPapeleriaRequestById(res.requestId);
  assert.equal(row.status, 'SUCCESS');
  assert.equal(row.worker_mac, '02:42:AC:19:02:02');
});

test('rechaza número no autorizado y contacto sin empresa identificable sin llamar SuperFlex', async () => {
  let called = false;
  const mockClient = {
    async assignPapeleria() {
      called = true;
      return { ok: true };
    },
  };

  const unauth = await papeleriaService.handleIncoming({
    messageId: 'PAP-UNAUTH',
    phoneNumber: '573999999999',
    rawMessage: 'asignar papeleria\n38668841.',
    client: mockClient,
  });
  assert.equal(unauth.type, 'unauthorized');

  const noComp = await papeleriaService.handleIncoming({
    messageId: 'PAP-NOCOMP',
    phoneNumber: '573003333333',
    rawMessage: 'asignar papeleria\n38668841.',
    contactInfo: { contactName: 'Contacto Sin Empresa' },
    client: mockClient,
  });
  assert.equal(noComp.type, 'company-not-identified');
  assert.match(noComp.text, /No fue posible determinar a qué empresa/);
  const row = repo.getPapeleriaRequestById(noComp.requestId);
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'COMPANY_NOT_IDENTIFIED');
  assert.equal(called, false);
});

test('registra error cuando SuperFlex reporta unidad no soportada o sin papelería', async () => {
  const replies = [];
  const mockClient = {
    async assignPapeleria() {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_UNIT',
        mac: '02:42:AC:19:01:01',
        error: 'Unidad PAQUETE requiere revisión.',
      };
    },
  };

  const res = await papeleriaService.handleIncoming({
    messageId: 'PAP-ERR-UNIT',
    phoneNumber: '573001111111',
    rawMessage: 'asignar papeleria\n38668841.',
    sendReply: async (txt) => replies.push(txt),
    client: mockClient,
  });

  await res.completionPromise;
  const row = repo.getPapeleriaRequestById(res.requestId);
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'UNSUPPORTED_UNIT');
  assert.match(replies[0], /No fue posible realizar la asignación/);
  assert.match(replies[0], /PAQUETE/);
});

test('notifica por WhatsApp cuando no hay papelería disponible para asignar (sin registros o cantidad < 5)', async () => {
  const replies = [];
  const mockClient = {
    async assignPapeleria() {
      return {
        ok: false,
        errorCode: 'NO_PAPER_AVAILABLE',
        mac: '02:42:AC:19:01:01',
        error: 'No hay papelería disponible para asignar.',
      };
    },
  };

  const res = await papeleriaService.handleIncoming({
    messageId: 'PAP-ERR-NO-PAPER',
    phoneNumber: '573001111111',
    rawMessage: 'asignar papeleria\n38668841.',
    sendReply: async (txt) => replies.push(txt),
    client: mockClient,
  });

  await res.completionPromise;
  const row = repo.getPapeleriaRequestById(res.requestId);
  assert.equal(row.status, 'FAILED');
  assert.equal(row.error_code, 'NO_PAPER_AVAILABLE');
  assert.match(replies[0], /No hay papelería disponible para asignar/);
});

test('serializa solicitudes de la misma empresa y permite concurrencia entre empresas distintas', async () => {
  const timeline = [];
  let serviredActive = 0;
  let serviredMaxConcurrent = 0;

  const mockClient = {
    async assignPapeleria(company, { document }) {
      timeline.push(`start:${company}:${document}`);
      if (company === 'SERVIRED') {
        serviredActive += 1;
        serviredMaxConcurrent = Math.max(serviredMaxConcurrent, serviredActive);
      }
      await new Promise((r) => setTimeout(r, company === 'SERVIRED' ? 40 : 10));
      if (company === 'SERVIRED') serviredActive -= 1;
      timeline.push(`end:${company}:${document}`);
      return {
        ok: true,
        company,
        mac: company === 'SERVIRED' ? '02:42:AC:19:01:01' : '02:42:AC:19:02:02',
        paper: { unitDetected: 'ROLLO', quantityAssigned: 5 },
      };
    },
  };

  const r1 = await papeleriaService.handleIncoming({
    messageId: 'PAP-CONC-1',
    phoneNumber: '573001111111',
    rawMessage: 'asignar papeleria\n11111111',
    client: mockClient,
  });
  const r2 = await papeleriaService.handleIncoming({
    messageId: 'PAP-CONC-2',
    phoneNumber: '573001111111',
    rawMessage: 'asignar papeleria\n22222222',
    client: mockClient,
  });
  const r3 = await papeleriaService.handleIncoming({
    messageId: 'PAP-CONC-3',
    phoneNumber: '573002222222',
    contactInfo: { contactName: 'Juan - MULTIRED' },
    rawMessage: 'asignar papeleria\n33333333',
    client: mockClient,
  });

  await Promise.all([
    r1.completionPromise,
    r2.completionPromise,
    r3.completionPromise,
  ]);

  assert.equal(serviredMaxConcurrent, 1);
  assert.ok(timeline.indexOf('end:SERVIRED:11111111') < timeline.indexOf('start:SERVIRED:22222222'));
  assert.ok(timeline.indexOf('end:MULTIRED:33333333') < timeline.indexOf('end:SERVIRED:22222222'));
});

test('etiqueta dual Monitoreo - SERVIRED - MULTIRED prueba SERVIRED y hace fallback a MULTIRED solo si DOCUMENT_NOT_FOUND', async () => {
  // Caso 1: existe en SERVIRED -> solo llama SERVIRED
  const calls1 = [];
  const replies1 = [];
  const r1 = await papeleriaService.handleIncoming({
    messageId: 'PAP-DUAL-1',
    phoneNumber: '573004444444',
    rawMessage: 'asignar papeleria\n38668841',
    sendReply: async (t) => replies1.push(t),
    client: {
      async assignPapeleria(company) {
        calls1.push(company);
        return {
          ok: true,
          company,
          mac: '02:42:AC:19:01:01',
          paper: { unitDetected: 'ROLLO', quantityAssigned: 5 },
        };
      },
    },
  });
  await r1.completionPromise;
  assert.deepEqual(calls1, ['SERVIRED']);
  assert.match(replies1[0], /Empresa: SERVIRED/);

  // Caso 2: DOCUMENT_NOT_FOUND en SERVIRED -> fallback a MULTIRED con éxito
  const calls2 = [];
  const replies2 = [];
  const r2 = await papeleriaService.handleIncoming({
    messageId: 'PAP-DUAL-2',
    phoneNumber: '573004444444',
    rawMessage: 'asignar papeleria\n29583747',
    sendReply: async (t) => replies2.push(t),
    client: {
      async assignPapeleria(company) {
        calls2.push(company);
        if (company === 'SERVIRED') {
          return {
            ok: false,
            errorCode: 'DOCUMENT_NOT_FOUND',
            mac: '02:42:AC:19:01:01',
            error: 'No encontrado en SERVIRED',
          };
        }
        return {
          ok: true,
          company,
          mac: '02:42:AC:19:02:02',
          paper: { unitDetected: 'CAJA', quantityAssigned: 5 },
        };
      },
    },
  });
  await r2.completionPromise;
  assert.deepEqual(calls2, ['SERVIRED', 'MULTIRED']);
  assert.match(replies2[0], /Empresa: MULTIRED/);
  assert.equal(repo.getPapeleriaRequestById(r2.requestId).company, 'MULTIRED');
  assert.equal(repo.getPapeleriaRequestById(r2.requestId).status, 'SUCCESS');

  // Caso 3: DOCUMENT_NOT_FOUND en ambas -> reporta SERVIRED / MULTIRED
  const calls3 = [];
  const replies3 = [];
  const r3 = await papeleriaService.handleIncoming({
    messageId: 'PAP-DUAL-3',
    phoneNumber: '573004444444',
    rawMessage: 'asignar papeleria\n99999999',
    sendReply: async (t) => replies3.push(t),
    client: {
      async assignPapeleria(company) {
        calls3.push(company);
        return { ok: false, errorCode: 'DOCUMENT_NOT_FOUND', error: 'No existe' };
      },
    },
  });
  await r3.completionPromise;
  assert.deepEqual(calls3, ['SERVIRED', 'MULTIRED']);
  assert.match(replies3[0], /no existe o no fue encontrado en SERVIRED ni en MULTIRED/i);

  // Caso 4: NO_PAPER_AVAILABLE en SERVIRED -> NO intenta MULTIRED
  const calls4 = [];
  const r4 = await papeleriaService.handleIncoming({
    messageId: 'PAP-DUAL-4',
    phoneNumber: '573004444444',
    rawMessage: 'asignar papeleria\n38668841',
    client: {
      async assignPapeleria(company) {
        calls4.push(company);
        return { ok: false, errorCode: 'NO_PAPER_AVAILABLE', error: 'Agotada' };
      },
    },
  });
  await r4.completionPromise;
  assert.deepEqual(calls4, ['SERVIRED']);
});

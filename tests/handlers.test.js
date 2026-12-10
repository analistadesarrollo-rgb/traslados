'use strict';

process.env.DB_FILE = ':memory:';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const { handleIncomingMessage } = require('../src/whatsapp/handlers');

before(() => {
  migrate();
  repo.addAllowedNumber('3001112233', 'Usuario Autorizado');
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM job_queue');
  db.exec('DELETE FROM transfer_requests');
});

after(() => {
  closeDb();
});

test('handlers ignora status@broadcast, grupos, broadcast, newsletter y mensajes no chat', async () => {
  const sent = [];
  const waClient = {
    async sendMessage(chatId, text) {
      sent.push({ chatId, text });
    },
  };

  const ignoredMsgs = [
    { fromMe: true, from: '573001112233@c.us', type: 'chat', body: 'TRASLADO\n123456\nSUR', id: { id: 'M1' } },
    { fromMe: false, from: 'status@broadcast', type: 'chat', body: 'TRASLADO\n123456\nSUR', id: { id: 'M2' } },
    { fromMe: false, from: '120363000111@g.us', type: 'chat', body: 'TRASLADO\n123456\nSUR', id: { id: 'M3' } },
    { fromMe: false, from: '120363000222@newsletter', type: 'chat', body: 'TRASLADO\n123456\nSUR', id: { id: 'M4' } },
    { fromMe: false, from: '573001112233@c.us', type: 'image', body: 'TRASLADO\n123456\nSUR', id: { id: 'M5' } },
  ];

  for (const m of ignoredMsgs) {
    await handleIncomingMessage(m, waClient, {});
  }

  assert.equal(sent.length, 0);
  assert.equal(repo.countTransferRequests(), 0);
});

test('handlers responde aviso a número no autorizado antes de escribir en BD', async () => {
  const sent = [];
  const waClient = {
    async sendMessage(chatId, text) {
      sent.push({ chatId, text });
    },
  };

  await handleIncomingMessage(
    {
      fromMe: false,
      from: '573999999999@c.us',
      type: 'chat',
      body: 'hola buenas tardes',
      id: { id: 'UNAUTH-1' },
      async getContact() {
        return { number: '573999999999', id: { _serialized: '573999999999@c.us' } };
      },
    },
    waClient,
    {}
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '573999999999@c.us');
  assert.match(sent[0].text, /No estás autorizado/i);
  assert.equal(repo.countTransferRequests(), 0);
});

test('handlers resuelve @lid con una sola llamada a getContact y encola traslado autorizado', async () => {
  let contactCalls = 0;
  const sent = [];
  const waClient = {
    async sendMessage(chatId, text) {
      sent.push({ chatId, text });
    },
  };

  await handleIncomingMessage(
    {
      fromMe: false,
      from: '99887766554433@lid',
      type: 'chat',
      body: 'TRASLADO\n12345678\nNORTE',
      id: { id: 'AUTH-LID-1' },
      async getContact() {
        contactCalls += 1;
        return {
          number: '573001112233',
          id: { _serialized: '99887766554433@lid' },
          pushname: 'Operador',
        };
      },
    },
    waClient,
    {}
  );

  assert.equal(contactCalls, 1);
  assert.equal(repo.countTransferRequests(), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '99887766554433@lid');
});

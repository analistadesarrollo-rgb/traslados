'use strict';

process.env.DB_FILE = ':memory:';
process.env.NODE_ENV = 'test';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const recovery = require('../src/services/waOutageRecoveryService');

before(() => {
  migrate();
});

after(() => {
  closeDb();
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM wa_outage_notifications;');
  db.exec("DELETE FROM app_settings WHERE key = 'wa_last_online_at';");
});

function mkChat({ id, isGroup = false, timestampSec, unreadCount = 0, messages = [] }) {
  return {
    id: { _serialized: id },
    isGroup,
    timestamp: timestampSec,
    unreadCount,
    async fetchMessages() {
      return messages;
    },
  };
}

test('primer arranque sin wa_last_online_at no notifica chats viejos y guarda línea base', async () => {
  const nowMs = Date.parse('2026-12-15T12:00:00Z');
  let fetchCalled = false;
  const waClient = {
    async getChats() {
      fetchCalled = true;
      return [];
    },
  };

  const res = await recovery.scanAndEnqueueUnattendedChats({
    waClient,
    lastOnlineMs: null,
    recoveredMs: nowMs,
    stateRepo: repo,
  });

  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'initial_baseline');
  assert.equal(fetchCalled, false);
  assert.equal(repo.getWaLastOnlineAt(), nowMs);
});

test('detecta solo chats DM sin respuesta durante la caída, ignorando grupos, broadcast, viejos y ya respondidos', async () => {
  const lastOnlineMs = Date.parse('2026-12-15T10:00:00Z');
  const recoveredMs = Date.parse('2026-12-15T11:30:00Z');
  const tDuring1 = Math.floor(Date.parse('2026-12-15T10:20:00Z') / 1000);
  const tDuring2 = Math.floor(Date.parse('2026-12-15T10:25:00Z') / 1000);
  const tBefore = Math.floor(Date.parse('2026-12-15T08:00:00Z') / 1000);

  const chats = [
    // 1) Afectado real: escribió durante la caída y no tiene respuesta posterior
    mkChat({
      id: '573001112233@c.us',
      timestampSec: tDuring1,
      unreadCount: 1,
      messages: [
        { id: { _serialized: 'm-old' }, fromMe: true, timestamp: tBefore },
        { id: { _serialized: 'm-unattended-1' }, fromMe: false, timestamp: tDuring1 },
      ],
    }),
    // 2) Afectado real @lid: escribió 2 mensajes durante la caída sin respuesta
    mkChat({
      id: '9988776655@lid',
      timestampSec: tDuring2,
      unreadCount: 2,
      messages: [
        { id: { _serialized: 'm-lid-1' }, fromMe: false, timestamp: tDuring1 },
        { id: { _serialized: 'm-lid-2' }, fromMe: false, timestamp: tDuring2 },
      ],
    }),
    // 3) Atendido manualmente durante/tras la caída (tiene mensaje fromMe posterior) -> NO notificar
    mkChat({
      id: '573004445566@c.us',
      timestampSec: tDuring2,
      messages: [
        { id: { _serialized: 'm-in' }, fromMe: false, timestamp: tDuring1 },
        { id: { _serialized: 'm-reply' }, fromMe: true, timestamp: tDuring2 },
      ],
    }),
    // 4) Grupo activo durante la caída -> NO notificar
    mkChat({
      id: '120363000000@g.us',
      isGroup: true,
      timestampSec: tDuring1,
      messages: [{ id: { _serialized: 'm-grp' }, fromMe: false, timestamp: tDuring1 }],
    }),
    // 5) status@broadcast -> NO notificar
    mkChat({
      id: 'status@broadcast',
      timestampSec: tDuring1,
      messages: [{ id: { _serialized: 'm-st' }, fromMe: false, timestamp: tDuring1 }],
    }),
    // 6) Mensaje antiguo antes de la caída sin respuesta -> fuera de ventana, NO notificar
    mkChat({
      id: '573007778899@c.us',
      timestampSec: tBefore,
      messages: [{ id: { _serialized: 'm-very-old' }, fromMe: false, timestamp: tBefore }],
    }),
  ];

  const sentTo = [];
  const waClient = {
    async getChats() {
      return chats;
    },
    async sendMessage(chatId, text) {
      sentTo.push({ chatId, text });
    },
  };

  const scanRes = await recovery.scanAndEnqueueUnattendedChats({
    waClient,
    lastOnlineMs,
    recoveredMs,
    stateRepo: repo,
  });

  assert.equal(scanRes.skipped, false);
  assert.equal(scanRes.enqueued, 2);

  const sendRes = await recovery.processPendingNotifications({
    waClient,
    stateRepo: repo,
    cfg: { sendDelayMs: 0 },
  });

  assert.equal(sendRes.sent, 2);
  assert.equal(sendRes.failed, 0);
  assert.deepEqual(
    sentTo.map((x) => x.chatId).sort(),
    ['573001112233@c.us', '9988776655@lid']
  );
  assert.ok(sentTo[0].text.includes('servicio de atención por WhatsApp ya se encuentra disponible nuevamente'));

  // Simular reinicios repetidos posteriores sobre el mismo mensaje no atendido -> 0 duplicados
  const rescanRes = await recovery.scanAndEnqueueUnattendedChats({
    waClient,
    lastOnlineMs: Date.parse('2026-12-15T10:15:00Z'),
    recoveredMs: Date.parse('2026-12-15T11:35:00Z'),
    stateRepo: repo,
  });
  assert.equal(rescanRes.enqueued, 0);

  const resendRes = await recovery.processPendingNotifications({
    waClient,
    stateRepo: repo,
    cfg: { sendDelayMs: 0 },
  });
  assert.equal(resendRes.sent, 0);
  assert.equal(sentTo.length, 2);
});

test('resiliencia ante caída a mitad de envío: reintenta solo los faltantes al reconectar', async () => {
  const lastOnlineMs = Date.parse('2026-12-15T10:00:00Z');
  const recoveredMs = Date.parse('2026-12-15T11:00:00Z');
  const tDuring = Math.floor(Date.parse('2026-12-15T10:30:00Z') / 1000);

  const chats = [
    mkChat({
      id: '573111111111@c.us',
      timestampSec: tDuring,
      messages: [{ id: { _serialized: 'msg-a' }, fromMe: false, timestamp: tDuring }],
    }),
    mkChat({
      id: '573222222222@c.us',
      timestampSec: tDuring,
      messages: [{ id: { _serialized: 'msg-b' }, fromMe: false, timestamp: tDuring }],
    }),
  ];

  const sentHistory = [];
  let failSecond = true;
  const waClient = {
    async getChats() {
      return chats;
    },
    async sendMessage(chatId) {
      if (failSecond && chatId === '573222222222@c.us') {
        throw new Error('Socket cerrado temporalmente');
      }
      sentHistory.push(chatId);
    },
  };

  await recovery.scanAndEnqueueUnattendedChats({
    waClient,
    lastOnlineMs,
    recoveredMs,
    stateRepo: repo,
  });

  const pass1 = await recovery.processPendingNotifications({
    waClient,
    stateRepo: repo,
    cfg: { sendDelayMs: 0, maxAttempts: 3 },
  });
  assert.equal(pass1.sent, 1);
  assert.equal(pass1.failed, 1);
  assert.deepEqual(sentHistory, ['573111111111@c.us']);

  // Reconexión exitosa -> solo envía al segundo contacto sin duplicar el primero
  failSecond = false;
  const pass2 = await recovery.processPendingNotifications({
    waClient,
    stateRepo: repo,
    cfg: { sendDelayMs: 0, maxAttempts: 3 },
  });
  assert.equal(pass2.sent, 1);
  assert.equal(pass2.failed, 0);
  assert.deepEqual(sentHistory, ['573111111111@c.us', '573222222222@c.us']);
});

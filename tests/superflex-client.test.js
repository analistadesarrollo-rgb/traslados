'use strict';

process.env.DB_FILE = ':memory:';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';
process.env.SUPERFLEX_SERVIRED_URL = 'http://superflex-servired.local:3001';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const superflexClient = require('../src/services/superflexClient');
const inventoryCalculator = require('../src/superflex/inventoryCalculator');

test('superflexClient mapea HTTP 401 -> INTERNAL_AUTH_FAILED, 500 -> SUPERFLEX_WORKER_ERROR y Timeout -> SUPERFLEX_TIMEOUT', async () => {
  const origFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      async json() {
        return { error: 'Token interno inválido' };
      },
    });
    const r401 = await superflexClient.assignPapeleria('SERVIRED', { document: '12345678', requestId: 1 });
    assert.equal(r401.ok, false);
    assert.equal(r401.errorCode, 'INTERNAL_AUTH_FAILED');

    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      async json() {
        return { error: 'Fallo interno' };
      },
    });
    const r500 = await superflexClient.assignPapeleria('SERVIRED', { document: '12345678', requestId: 2 });
    assert.equal(r500.ok, false);
    assert.equal(r500.errorCode, 'SUPERFLEX_WORKER_ERROR');

    globalThis.fetch = async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };
    const rTimeout = await superflexClient.assignPapeleria('SERVIRED', { document: '12345678', requestId: 3 });
    assert.equal(rTimeout.ok, false);
    assert.equal(rTimeout.errorCode, 'SUPERFLEX_TIMEOUT');

    const rResetTimeout = await superflexClient.resetPassword('SERVIRED', { document: '12345678', requestId: 4 });
    assert.equal(rResetTimeout.ok, false);
    assert.equal(rResetTimeout.errorCode, 'SUPERFLEX_TIMEOUT');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('inventoryCalculator devuelve 0 (y nunca 200) para una CAJA con rango menor a 500 tiquetes', () => {
  const rolls = inventoryCalculator.computeRecordRolls({
    unitDetected: 'CAJA',
    availableQuantity: '1',
    numeroInicial: '000001',
    numeroFinal: '000100',
  });
  assert.equal(rolls, 0);
});

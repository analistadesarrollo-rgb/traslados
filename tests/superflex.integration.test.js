'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const tempProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mock-profile-'));
process.env.SUPERFLEX_PROFILE_DIR = tempProfileDir;

const { executeAssignment } = require('../src/superflex/assignment');
const browser = require('../src/superflex/browser');
const session = require('../src/superflex/session');

const mockUrl =
  'file://' +
  path.resolve(__dirname, 'mock', 'superflex-mock.html').replace(/\\/g, '/');

const workerCfg = {
  company: 'SERVIRED',
  user: '123456',
  password: 'secret',
  timeoutMs: 15000,
};

const fakeTray = {
  async getMacInfo() {
    return {
      reachable: true,
      mac: '02:42:AC:19:01:01',
      macs: ['02:42:AC:19:01:01'],
      estado: 'ok',
    };
  },
};

after(async () => {
  await browser.closeBrowser();
  session.resetSessionState();
  fs.rmSync(tempProfileDir, { recursive: true, force: true });
});

test('e2e SuperFlex mock: asignación con unidad ROLLO y cantidad 5', async () => {
  const res = await executeAssignment({
    document: '38668841',
    requestId: 1,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, true);
  assert.equal(res.mac, '02:42:AC:19:01:01');
  assert.equal(res.paper.unitDetected, 'ROLLO');
  assert.equal(res.paper.targetUnit, 'ROLLO');
  assert.equal(res.paper.quantityAssigned, 5);
});

test('e2e SuperFlex mock: unidad CAJA cambia a ROLLO con cantidad 5 reutilizando sesión', async () => {
  const res = await executeAssignment({
    document: '44556677',
    requestId: 2,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, true);
  assert.equal(res.paper.unitDetected, 'CAJA');
  assert.equal(res.paper.targetUnit, 'ROLLO');
  assert.equal(res.paper.quantityAssigned, 5);
});

test('e2e SuperFlex mock: unidad no soportada (PAQUETE) detiene y reporta UNSUPPORTED_UNIT', async () => {
  const res = await executeAssignment({
    document: '88888888',
    requestId: 3,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'UNSUPPORTED_UNIT');
});

test('e2e SuperFlex mock: documento inexistente reporta DOCUMENT_NOT_FOUND', async () => {
  const res = await executeAssignment({
    document: '99999999',
    requestId: 4,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'DOCUMENT_NOT_FOUND');
});

test('e2e SuperFlex mock: tabla vacía reporta NO_PAPER_AVAILABLE', async () => {
  const res = await executeAssignment({
    document: '77777777',
    requestId: 5,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'NO_PAPER_AVAILABLE');
});

test('e2e SuperFlex mock: cantidad menor a 5 reporta NO_PAPER_AVAILABLE', async () => {
  const res = await executeAssignment({
    document: '66666666',
    requestId: 6,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'NO_PAPER_AVAILABLE');
});

test('e2e SuperFlex mock: asignación completa aunque otra pestaña (securityPage) haya quedado en primer plano', async () => {
  const secPage = await browser.getSecurityPage();
  await secPage.setContent('<html><body><h1>Security tab</h1></body></html>');
  const res = await executeAssignment({
    document: '38668841',
    requestId: 7,
    deps: { url: mockUrl, workerCfg, trayClient: fakeTray },
  });
  assert.equal(res.ok, true);
  assert.equal(res.paper.quantityAssigned, 5);
});

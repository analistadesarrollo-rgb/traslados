'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const {
  renderLogin,
  renderDashboard,
  renderHistory,
  renderDetail,
  renderNumbers,
  renderUsers,
  renderSchedules,
  renderScheduleNew,
  renderSuperflex,
  renderRaffleLotteries,
} = require('../src/views');

const admin = { username: 'admin', role: 'admin' };

test('renderScheduleNew incluye selector de calendario y de hora', () => {
  const html = renderScheduleNew(admin);
  assert.match(html, /id="p-date" type="text" placeholder="AAAA-MM-DD"/);
  assert.match(html, /id="p-time" type="text" placeholder="HH:MM"/);
  assert.match(html, /TransferPicker\.date\(document\.getElementById\('p-date'\)\)/);
  assert.match(html, /TransferPicker\.time\(document\.getElementById\('p-time'\)\)/);
  assert.match(html, /href="\/picker\.css"/);
  assert.match(html, /src="\/picker\.js"/);
});

test('renderSchedules incluye selector de calendario y de hora al editar', () => {
  const html = renderSchedules(admin);
  assert.match(html, /id="e-date" type="text" placeholder="AAAA-MM-DD"/);
  assert.match(html, /id="e-time" type="text" placeholder="HH:MM"/);
  assert.match(html, /TransferPicker\.date\(document\.getElementById\('e-date'\)\)/);
  assert.match(html, /TransferPicker\.time\(document\.getElementById\('e-time'\)\)/);
  assert.match(html, /syncEditMin\(\)/);
});

test('renderNumbers incluye controles de edición inline y petición PATCH', () => {
  const html = renderNumbers(admin);
  assert.match(html, /data-action="edit"/);
  assert.match(html, /openEdit\(phone\)/);
  assert.match(html, /id="n-edit-box"/);
  assert.match(html, /id="ne-phone"/);
  assert.match(html, /id="ne-label"/);
  assert.match(html, /fetch\('\/api\/allowed-numbers\/'\s*\+\s*encodeURIComponent\(originalPhone\)/);
  assert.match(html, /method:\s*'PATCH'/);
});

test('renderDashboard y renderSuperflex muestran direcciones MAC e historial de papelería', () => {
  const dash = renderDashboard(admin);
  assert.match(dash, /Direcciones MAC SuperFlex/);
  assert.match(dash, /id="tbl-sf-macs"/);
  assert.match(dash, /\/api\/superflex\/macs/);

  const sf = renderSuperflex(admin);
  assert.match(sf, /Direcciones MAC configuradas por empresa/);
  assert.match(sf, /id="tbl-macs"/);
  assert.match(sf, /id="tbl-pap"/);
  assert.match(sf, /id="tbl-pos-res"/);
  assert.match(sf, /\/api\/superflex\/macs/);
  assert.match(sf, /\/api\/papeleria/);
  assert.match(sf, /\/api\/pos-resources/);
});

test('todos los scripts inline de las vistas tienen sintaxis JS válida y regex de QR correcto', () => {
  const views = [
    ['renderLogin', () => renderLogin()],
    ['renderDashboard', () => renderDashboard(admin)],
    ['renderHistory', () => renderHistory(admin)],
    ['renderDetail', () => renderDetail(1, admin)],
    ['renderNumbers', () => renderNumbers(admin)],
    ['renderUsers', () => renderUsers(admin)],
    ['renderSchedules', () => renderSchedules(admin)],
    ['renderScheduleNew', () => renderScheduleNew(admin)],
    ['renderSuperflex', () => renderSuperflex(admin)],
    ['renderRaffleLotteries', () => renderRaffleLotteries(admin)],
  ];

  for (const [name, renderFn] of views) {
    const html = renderFn();
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    scripts.forEach((code, idx) => {
      assert.doesNotThrow(() => new vm.Script(code), `${name} script #${idx} tiene sintaxis inválida`);
    });
  }

  const dashHtml = renderDashboard(admin);
  assert.ok(
    dashHtml.includes('/^data:image\\/png;base64,[A-Za-z0-9+/=]+$/.test(qrUrl)'),
    'renderDashboard debe renderizar el regex de QR con slash escapado'
  );
  assert.ok(
    dashHtml.includes('.replace(/^whatsapp\\./,\'\')'),
    'renderDashboard debe renderizar el regex de whatsapp. con punto escapado'
  );

  const rafflesHtml = renderRaffleLotteries(admin);
  assert.ok(
    rafflesHtml.includes('function esc('),
    'renderRaffleLotteries debe definir function esc() para renderizar tablas y resumen'
  );
});

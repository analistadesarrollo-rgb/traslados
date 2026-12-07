'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { renderScheduleNew, renderSchedules, renderNumbers, renderDashboard, renderSuperflex } = require('../src/views');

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
  assert.match(sf, /\/api\/superflex\/macs/);
  assert.match(sf, /\/api\/papeleria/);
});

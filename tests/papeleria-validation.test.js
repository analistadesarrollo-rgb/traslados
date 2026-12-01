'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isPapeleriaCommand,
  parsePapeleriaCommand,
  resolveCompany,
} = require('../src/services/papeleriaValidation');
const {
  determineAssignmentConfig,
  parseAvailableQuantity,
  hasSufficientPaperQuantity,
} = require('../src/superflex/assignment');

test('isPapeleriaCommand reconoce variantes y no confunde con TRASLADO', () => {
  assert.equal(isPapeleriaCommand('asignar papeleria\n\n38668841.'), true);
  assert.equal(isPapeleriaCommand('  ASIGNAR PAPELERÍA\n38668841  '), true);
  assert.equal(isPapeleriaCommand('TRASLADO\nDocumento: 38668841\nSucursal: 123'), false);
  assert.equal(isPapeleriaCommand('hola buenas tardes'), false);
});

test('parsePapeleriaCommand extrae documento con saltos, espacios y punto final', () => {
  const r1 = parsePapeleriaCommand('asignar papeleria\n\n38668841.');
  assert.equal(r1.ok, true);
  assert.equal(r1.document, '38668841');

  const r2 = parsePapeleriaCommand('  Asignar   Papelería   \n   Documento: 1020304050.  ');
  assert.equal(r2.ok, true);
  assert.equal(r2.document, '1020304050');

  const r3 = parsePapeleriaCommand('asignar papeleria 123456');
  assert.equal(r3.ok, true);
  assert.equal(r3.document, '123456');
});

test('parsePapeleriaCommand rechaza mensajes sin documento o con documento inválido', () => {
  assert.equal(parsePapeleriaCommand('asignar papeleria').ok, false);
  assert.equal(parsePapeleriaCommand('asignar papeleria\n\n123.').ok, false);
  assert.equal(parsePapeleriaCommand('asignar papeleria\nabcdef').ok, false);
});

test('resolveCompany prioriza allowed_numbers.label y hace fallback al contacto WhatsApp', () => {
  const rPanel = resolveCompany({
    allowedLabel: 'Emilse Perlaza - SERVIRED',
    contactName: 'Otra cosa MULTIRED',
  });
  assert.equal(rPanel.ok, true);
  assert.equal(rPanel.company, 'SERVIRED');
  assert.equal(rPanel.source, 'allowed_numbers');

  const rWa = resolveCompany({
    allowedLabel: 'Juan David Garzón',
    contactName: 'Juan David Garzón - MULTIRED',
  });
  assert.equal(rWa.ok, true);
  assert.equal(rWa.company, 'MULTIRED');
  assert.equal(rWa.source, 'whatsapp_name');

  const rPush = resolveCompany({
    allowedLabel: null,
    contactName: '',
    shortName: '',
    pushName: 'Emilse Perlaza - servired',
  });
  assert.equal(rPush.ok, true);
  assert.equal(rPush.company, 'SERVIRED');
  assert.equal(rPush.source, 'whatsapp_pushname');
});

test('resolveCompany soporta etiqueta dual SERVIRED - MULTIRED y rechaza sin empresa', () => {
  const rDual = resolveCompany({
    allowedLabel: 'Monitoreo - SERVIRED - MULTIRED',
  });
  assert.equal(rDual.ok, true);
  assert.equal(rDual.company, 'SERVIRED');
  assert.deepEqual(rDual.companies, ['SERVIRED', 'MULTIRED']);
  assert.equal(rDual.dualCompany, true);

  const rNone = resolveCompany({
    allowedLabel: 'Juan Pérez',
    contactName: 'Juan Pérez',
    pushName: 'Juan',
  });
  assert.equal(rNone.ok, false);
  assert.equal(rNone.reason, 'not_found');
});

test('determineAssignmentConfig aplica regla ROLLO/CAJA -> 5 ROLLOS y rechaza otras unidades', () => {
  const rRollo = determineAssignmentConfig('ROLLO', 5);
  assert.deepEqual(rRollo, {
    ok: true,
    sourceUnit: 'ROLLO',
    shouldChangeUnit: false,
    targetUnit: 'ROLLO',
    quantity: 5,
  });

  const rCaja = determineAssignmentConfig('caja', 5);
  assert.deepEqual(rCaja, {
    ok: true,
    sourceUnit: 'CAJA',
    shouldChangeUnit: true,
    targetUnit: 'ROLLO',
    quantity: 5,
  });

  const rOther = determineAssignmentConfig('PAQUETE', 5);
  assert.equal(rOther.ok, false);
  assert.equal(rOther.errorCode, 'UNSUPPORTED_UNIT');
});

test('parseAvailableQuantity y hasSufficientPaperQuantity validan cantidad mínima (>= 5)', () => {
  assert.equal(parseAvailableQuantity('191'), 191);
  assert.equal(parseAvailableQuantity('1.500'), 1500);
  assert.equal(parseAvailableQuantity('4,5'), 4.5);
  assert.equal(parseAvailableQuantity('0'), 0);
  assert.equal(parseAvailableQuantity(''), null);

  assert.equal(hasSufficientPaperQuantity('5', 5).ok, true);
  assert.equal(hasSufficientPaperQuantity('191', 5).ok, true);
  assert.equal(hasSufficientPaperQuantity('1.500', 5).ok, true);
  assert.equal(hasSufficientPaperQuantity('4', 5).ok, false);
  assert.equal(hasSufficientPaperQuantity('4,5', 5).ok, false);
  assert.equal(hasSufficientPaperQuantity('0', 5).ok, false);
  assert.equal(hasSufficientPaperQuantity('', 5).ok, false);
});

test('hasSufficientPaperQuantity acepta 1 CAJA (contiene varios rollos) y exige 5 ROLLOS', () => {
  assert.equal(hasSufficientPaperQuantity('1', 5, 'CAJA').ok, true);
  assert.equal(hasSufficientPaperQuantity('1', 5, 'caja').requiredQuantity, 1);
  assert.equal(hasSufficientPaperQuantity('0', 5, 'CAJA').ok, false);
  assert.equal(hasSufficientPaperQuantity('', 5, 'CAJA').ok, false);
  assert.equal(hasSufficientPaperQuantity('4', 5, 'ROLLO').ok, false);
  assert.equal(hasSufficientPaperQuantity('5', 5, 'ROLLO').ok, true);
  assert.equal(hasSufficientPaperQuantity('17', 5, 'ROLLO').requiredQuantity, 5);
});

'use strict';

/**
 * Cálculo de inventario total de papelería expresado en ROLLOS a partir de los
 * registros de "Listado Papelería Disponible" de SuperFlex.
 */

const DEFAULT_TICKETS_PER_ROLL = 500;
const DEFAULT_ROLLS_PER_BOX = 200;

function parseQuantity(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return null;
  const cleaned = s.replace(/\s+/g, '');

  if (/^\d{1,3}([.,]\d{3})+$/.test(cleaned)) {
    const n = Number(cleaned.replace(/[.,]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  const normalized = cleaned.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function normalizeUnit(unitOfMeasure) {
  return String(unitOfMeasure || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function parseNumericSeries(val) {
  const digits = String(val === undefined || val === null ? '' : val)
    .replace(/\s+/g, '')
    .trim();
  if (!/^\d+$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Calcula cuántos ROLLOS utilizables aporta un registro individual de papelería.
 * - ROLLO: usa directamente la cantidad reportada.
 * - CAJA: si cantidad <= 0 retorna 0; si hay rango numérico válido
 *   (numeroInicial .. numeroFinal) calcula floor((final - inicial + 1) / ticketsPerRoll),
 *   y si no hay rango válido usa fallback qty * rollsPerBox.
 * - Otra unidad: retorna 0 rollos utilizables.
 */
function computeRecordRolls(record = {}, opts = {}) {
  const ticketsPerRoll =
    Number(opts.ticketsPerRoll) > 0
      ? Number(opts.ticketsPerRoll)
      : DEFAULT_TICKETS_PER_ROLL;
  const rollsPerBox =
    Number(opts.rollsPerBox) > 0
      ? Number(opts.rollsPerBox)
      : DEFAULT_ROLLS_PER_BOX;

  const unit = normalizeUnit(record.unitDetected || record.unit);
  const qty = parseQuantity(record.availableQuantity ?? record.cantidad);

  if (unit === 'ROLLO') {
    if (qty === null || qty <= 0) return 0;
    return Math.floor(qty);
  }

  if (unit === 'CAJA') {
    if (qty === null || qty <= 0) return 0;
    const ini = parseNumericSeries(record.numeroInicial ?? record.serieNumericaInicial);
    const fin = parseNumericSeries(record.numeroFinal ?? record.serieNumericaFinal);
    if (ini !== null && fin !== null && fin >= ini) {
      const totalTickets = fin - ini + 1;
      if (totalTickets >= ticketsPerRoll) {
        return Math.floor(totalTickets / ticketsPerRoll);
      }
    }
    return Math.round(qty * rollsPerBox);
  }

  return 0;
}

/**
 * Suma la disponibilidad total en ROLLOS entre todos los registros visibles.
 */
function summarizeInventory(records = [], opts = {}) {
  const list = Array.isArray(records) ? records : [];
  let totalRolls = 0;
  let unsupportedCount = 0;

  for (const rec of list) {
    const unit = normalizeUnit(rec && (rec.unitDetected || rec.unit));
    if (unit && unit !== 'ROLLO' && unit !== 'CAJA') {
      unsupportedCount += 1;
      continue;
    }
    totalRolls += computeRecordRolls(rec, opts);
  }

  return {
    totalRolls,
    rowCount: list.length,
    unsupportedCount,
  };
}

function computePostAssignmentRolls(beforeTotalRolls, assignedRolls = 5) {
  const before = Number(beforeTotalRolls);
  const assigned = Number(assignedRolls) || 0;
  if (!Number.isFinite(before)) return 0;
  return Math.max(0, Math.floor(before) - Math.max(0, assigned));
}

module.exports = {
  parseQuantity,
  computeRecordRolls,
  summarizeInventory,
  computePostAssignmentRolls,
};

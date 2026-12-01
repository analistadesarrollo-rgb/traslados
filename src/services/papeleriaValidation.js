'use strict';

const { DOCUMENT_RE } = require('./validation');

/**
 * Parseo, validación de documento y detección de empresa para solicitudes de
 * asignación de papelería en SuperFlex vía WhatsApp.
 */

const COMMAND_PAPELERIA = 'ASIGNAR_PAPELERIA';
const COMPANIES = ['SERVIRED', 'MULTIRED'];

function stripAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeText(raw) {
  return stripAccents(raw)
    .replace(/\u00a0/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Detecta si un mensaje corresponde al comando "asignar papeleria".
 * @param {string} raw
 * @returns {boolean}
 */
function isPapeleriaCommand(raw) {
  const norm = normalizeText(raw).toUpperCase();
  if (!norm) return false;
  return /^ASIGNAR\s+PAPELERIA(?:\b|[\s:.,;-])/.test(norm) || norm === 'ASIGNAR PAPELERIA';
}

/**
 * Extrae y valida el documento del comando:
 *   asignar papeleria
 *
 *   38668841.
 *
 * Tolera saltos de línea, espacios extra, etiqueta opcional "Documento:" y
 * signos de puntuación alrededor del documento (p. ej. punto final).
 *
 * @param {string} raw
 * @returns {{ok:boolean, command?:string, document?:string, error?:string}}
 */
function parsePapeleriaCommand(raw) {
  const norm = normalizeText(raw);
  if (!norm) {
    return { ok: false, error: 'Mensaje vacío' };
  }
  if (!isPapeleriaCommand(norm)) {
    return { ok: false, error: 'Comando desconocido' };
  }

  const rest = norm
    .replace(/^asignar\s+papeleria[\s:.,;-]*/i, '')
    .replace(/^documento\s*[:=-]?\s*/i, '')
    .trim();

  if (!rest) {
    return { ok: false, error: 'Documento vacío' };
  }

  const tokens = rest.split(/\s+/);
  for (const token of tokens) {
    const cleaned = token.replace(/^[.,;:()\[\]"']+|[.,;:()\[\]"']+$/g, '');
    if (DOCUMENT_RE.test(cleaned)) {
      return { ok: true, command: COMMAND_PAPELERIA, document: cleaned };
    }
  }

  return { ok: false, error: 'Documento inválido' };
}

/**
 * Busca menciones claras de SERVIRED y/o MULTIRED dentro de un texto/etiqueta.
 * Si menciona ambas (ej. "Monitoreo - SERVIRED - MULTIRED"), retorna orden
 * prioritario ['SERVIRED', 'MULTIRED'] con dualCompany: true.
 *
 * @param {string} text
 * @returns {{company:string|null, companies:string[], dualCompany:boolean, ambiguous:boolean}}
 */
function detectCompanyInText(text) {
  const norm = stripAccents(text).toUpperCase();
  if (!norm) {
    return { company: null, companies: [], dualCompany: false, ambiguous: false };
  }
  const hasServired = /\bSERVIRED\b/.test(norm);
  const hasMultired = /\bMULTIRED\b/.test(norm);

  if (hasServired && hasMultired) {
    return {
      company: 'SERVIRED',
      companies: ['SERVIRED', 'MULTIRED'],
      dualCompany: true,
      ambiguous: false,
    };
  }
  if (hasServired) {
    return {
      company: 'SERVIRED',
      companies: ['SERVIRED'],
      dualCompany: false,
      ambiguous: false,
    };
  }
  if (hasMultired) {
    return {
      company: 'MULTIRED',
      companies: ['MULTIRED'],
      dualCompany: false,
      ambiguous: false,
    };
  }
  return { company: null, companies: [], dualCompany: false, ambiguous: false };
}

/**
 * Resuelve la(s) empresa(s) del solicitante buscando primero en la etiqueta de
 * `allowed_numbers` y luego en los campos del contacto de WhatsApp.
 *
 * @param {object} info
 * @param {string|null} [info.allowedLabel]
 * @param {string|null} [info.contactName]
 * @param {string|null} [info.shortName]
 * @param {string|null} [info.pushName]
 * @returns {{ok:boolean, company?:string, companies?:string[], dualCompany?:boolean, source?:string, matchedLabel?:string, reason?:'not_found', label?:string}}
 */
function resolveCompany(info = {}) {
  const sources = [
    ['allowed_numbers', info.allowedLabel],
    ['whatsapp_name', info.contactName],
    ['whatsapp_short_name', info.shortName],
    ['whatsapp_pushname', info.pushName],
  ];

  const firstLabel =
    sources.map(([, val]) => String(val || '').trim()).find(Boolean) || '';

  for (const [source, raw] of sources) {
    const text = String(raw || '').trim();
    if (!text) continue;
    const detected = detectCompanyInText(text);
    if (detected.companies.length > 0) {
      return {
        ok: true,
        company: detected.company,
        companies: detected.companies,
        dualCompany: detected.dualCompany,
        source,
        matchedLabel: text,
      };
    }
  }

  return { ok: false, reason: 'not_found', label: firstLabel };
}

module.exports = {
  COMMAND_PAPELERIA,
  COMPANIES,
  stripAccents,
  normalizeText,
  isPapeleriaCommand,
  parsePapeleriaCommand,
  detectCompanyInText,
  resolveCompany,
};

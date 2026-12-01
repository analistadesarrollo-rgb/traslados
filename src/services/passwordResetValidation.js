'use strict';

const { DOCUMENT_RE } = require('./validation');
const {
  stripAccents,
  normalizeText,
  detectCompanyInText,
  resolveCompany,
  COMPANIES,
} = require('./papeleriaValidation');

/**
 * Parseo, validación de documento y detección de empresa para solicitudes de
 * restablecimiento de contraseña en SuperFlex Security vía WhatsApp.
 */

const COMMAND_PASSWORD_RESET = 'REINICIAR_USUARIO';

/**
 * Detecta si un mensaje corresponde al comando "Reiniciar usuario".
 * @param {string} raw
 * @returns {boolean}
 */
function isPasswordResetCommand(raw) {
  const norm = normalizeText(raw).toUpperCase();
  if (!norm) return false;
  return /^REINICIAR\s+USUARIO(?:\b|[\s:.,;-])/.test(norm) || norm === 'REINICIAR USUARIO';
}

/**
 * Extrae y valida el documento del comando:
 *   Reiniciar usuario
 *
 *   29583747
 *
 * Tolera saltos de línea, espacios extra, etiqueta opcional "Documento:" y
 * signos de puntuación alrededor del documento.
 *
 * @param {string} raw
 * @returns {{ok:boolean, command?:string, document?:string, error?:string}}
 */
function parsePasswordResetCommand(raw) {
  const norm = normalizeText(raw);
  if (!norm) {
    return { ok: false, error: 'Mensaje vacío' };
  }
  if (!isPasswordResetCommand(norm)) {
    return { ok: false, error: 'Comando desconocido' };
  }

  const rest = norm
    .replace(/^reiniciar\s+usuario[\s:.,;-]*/i, '')
    .replace(/^documento\s*[:=-]?\s*/i, '')
    .trim();

  if (!rest) {
    return { ok: false, error: 'Documento vacío' };
  }

  const tokens = rest.split(/\s+/);
  for (const token of tokens) {
    const cleaned = token.replace(/^[.,;:()\[\]"']+|[.,;:()\[\]"']+$/g, '');
    if (DOCUMENT_RE.test(cleaned)) {
      return { ok: true, command: COMMAND_PASSWORD_RESET, document: cleaned };
    }
  }

  return { ok: false, error: 'Documento inválido' };
}

module.exports = {
  COMMAND_PASSWORD_RESET,
  COMPANIES,
  stripAccents,
  normalizeText,
  isPasswordResetCommand,
  parsePasswordResetCommand,
  detectCompanyInText,
  resolveCompany,
};

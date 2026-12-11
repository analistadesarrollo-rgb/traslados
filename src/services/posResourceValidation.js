'use strict';

const {
  BASE_ACCESS_URL,
  COMPANY_PORTS,
} = require('../config/superflexPosSelectors');

/**
 * Validación y parseo de comandos WhatsApp para cambio entre Módem y Radio
 * en Administración -> Recursos POS de SuperFlex 2.0.
 *
 * Comandos soportados:
 *   - "cambio a modem\n17445"
 *   - "cambio a radio\n17445"
 */

const OPERATIONS = Object.freeze({
  MODEM: 'MODEM',
  RADIO: 'RADIO',
});

const POS_ID_RE = /^[1-9]\d{0,9}$/;
const COMMAND_MODEM_PREFIX_RE = /^CAMBIO\s+A\s+MODEM(?:\b|[\s:.,;-])/;
const COMMAND_RADIO_PREFIX_RE = /^CAMBIO\s+A\s+RADIO(?:\b|[\s:.,;-])/;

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
 * Determina si el mensaje inicia con "cambio a modem" o "cambio a radio".
 * @param {string} raw
 * @returns {boolean}
 */
function isPosResourceCommand(raw) {
  const norm = normalizeText(raw).toUpperCase();
  if (!norm) return false;
  return COMMAND_MODEM_PREFIX_RE.test(norm) || COMMAND_RADIO_PREFIX_RE.test(norm);
}

/**
 * Parsea estrictamente el mensaje verificando comando y un único Id numérico de
 * Punto de Venta (sin tokens adicionales ambiguos).
 *
 * @param {string} raw
 * @returns {{ok:boolean, operation?:'MODEM'|'RADIO', posId?:string, error?:string}}
 */
function parsePosResourceCommand(raw) {
  const norm = normalizeText(raw);
  if (!norm) {
    return { ok: false, error: 'Mensaje vacío.' };
  }
  const upper = norm.toUpperCase();

  let operation = null;
  let rest = '';
  if (COMMAND_MODEM_PREFIX_RE.test(upper)) {
    operation = OPERATIONS.MODEM;
    rest = norm.replace(/^cambio\s+a\s+m[oó]dem[\s:.,;-]*/i, '').trim();
  } else if (COMMAND_RADIO_PREFIX_RE.test(upper)) {
    operation = OPERATIONS.RADIO;
    rest = norm.replace(/^cambio\s+a\s+radio[\s:.,;-]*/i, '').trim();
  } else {
    return { ok: false, error: 'Comando desconocido (use "cambio a modem" o "cambio a radio").' };
  }

  if (!rest) {
    return { ok: false, error: 'Debe indicar el identificador del Punto de Venta.' };
  }

  // Tolerar prefijos explícitos opcionales como "PDV:" o "ID:" pero rechazar mensajes ambiguos con texto adicional
  const cleanedRest = rest
    .replace(/^(?:id(?:\s+punto\s+de\s+venta)?|punto\s+(?:de\s+)?venta|pdv)\s*[:=-]?\s*/i, '')
    .trim();

  const tokens = cleanedRest.split(/\s+/).filter(Boolean);
  if (tokens.length !== 1) {
    return {
      ok: false,
      error: 'El mensaje debe contener únicamente el comando y el Id numérico del Punto de Venta.',
    };
  }

  const posId = tokens[0].replace(/[.,;]+$/, '');
  if (!POS_ID_RE.test(posId)) {
    return {
      ok: false,
      error: 'El identificador del Punto de Venta debe ser numérico positivo.',
    };
  }

  return { ok: true, operation, posId };
}

/**
 * Valida que el registro autorizado en `allowed_numbers` posea una etiqueta con:
 *  1) Token independiente "TI" (\bTI\b, sin falsos positivos como MULTIRED/MARTINES)
 *  2) Identificación de una única empresa: SERVIRED XOR MULTIRED
 *
 * @param {{phone_number?:string, label?:string|null}|null} allowedRecord
 * @returns {{ok:boolean, company?:'SERVIRED'|'MULTIRED', label?:string, reason?:'missing_label'|'missing_ti'|'missing_company'|'ambiguous_company', error?:string}}
 */
function validateTiAuthorization(allowedRecord) {
  const label = String((allowedRecord && allowedRecord.label) || '').trim();
  if (!label) {
    return {
      ok: false,
      label: '',
      reason: 'missing_label',
      error: 'El número autorizado no tiene etiqueta configurada con identificación TI y empresa.',
    };
  }

  const norm = stripAccents(label).toUpperCase();
  const hasTi = /\bTI\b/.test(norm);
  if (!hasTi) {
    return {
      ok: false,
      label,
      reason: 'missing_ti',
      error: 'La etiqueta del contacto autorizado no contiene la identificación TI.',
    };
  }

  const hasServired = /\bSERVIRED\b/.test(norm);
  const hasMultired = /\bMULTIRED\b/.test(norm);

  if (hasServired && hasMultired) {
    return {
      ok: false,
      label,
      reason: 'ambiguous_company',
      error: 'La etiqueta contiene ambas empresas (SERVIRED y MULTIRED); debe identificar una única empresa.',
    };
  }
  if (!hasServired && !hasMultired) {
    return {
      ok: false,
      label,
      reason: 'missing_company',
      error: 'La etiqueta TI no especifica la empresa (SERVIRED o MULTIRED).',
    };
  }

  return {
    ok: true,
    company: hasServired ? 'SERVIRED' : 'MULTIRED',
    label,
  };
}

function normalizeUrlValue(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

/**
 * Calcula y valida la URL de destino para MF-URL-PRINCIPAL evitando puertos
 * duplicados o modificaciones sobre URLs inesperadas.
 *
 * @param {string} currentUrl
 * @param {'SERVIRED'|'MULTIRED'} company
 * @param {'MODEM'|'RADIO'} operation
 * @returns {{ok:boolean, previousUrl:string, targetUrl?:string, alreadyConfigured?:boolean, port?:string, errorCode?:string, error?:string}}
 */
function computeTargetAccessUrl(currentUrl, company, operation) {
  const companyUpper = String(company || '').toUpperCase();
  const port = COMPANY_PORTS[companyUpper];
  if (!port) {
    return {
      ok: false,
      previousUrl: normalizeUrlValue(currentUrl),
      errorCode: 'INVALID_COMPANY',
      error: `Empresa no soportada: ${company}`,
    };
  }

  const previousUrl = normalizeUrlValue(currentUrl);
  const baseUrl = normalizeUrlValue(BASE_ACCESS_URL);
  const modemUrl = `${baseUrl}:${port}`;
  const prevLower = previousUrl.toLowerCase();
  const baseLower = baseUrl.toLowerCase();
  const modemLower = modemUrl.toLowerCase();

  if (operation === OPERATIONS.MODEM) {
    if (prevLower === modemLower) {
      return {
        ok: true,
        previousUrl,
        targetUrl: modemUrl,
        alreadyConfigured: true,
        port,
      };
    }
    if (prevLower === baseLower) {
      return {
        ok: true,
        previousUrl,
        targetUrl: modemUrl,
        alreadyConfigured: false,
        port,
      };
    }
    return {
      ok: false,
      previousUrl,
      errorCode: 'UNEXPECTED_URL',
      error: `La URL actual en MF-URL-PRINCIPAL (${previousUrl || 'vacía'}) no coincide con la URL base esperada ni con el puerto :${port}.`,
    };
  }

  if (operation === OPERATIONS.RADIO) {
    if (prevLower === baseLower) {
      return {
        ok: true,
        previousUrl,
        targetUrl: baseUrl,
        alreadyConfigured: true,
        port,
      };
    }
    if (prevLower === modemLower) {
      return {
        ok: true,
        previousUrl,
        targetUrl: baseUrl,
        alreadyConfigured: false,
        port,
      };
    }
    return {
      ok: false,
      previousUrl,
      errorCode: 'UNEXPECTED_URL',
      error: `La URL actual en MF-URL-PRINCIPAL (${previousUrl || 'vacía'}) no coincide con el puerto esperado :${port} ni con la URL base.`,
    };
  }

  return {
    ok: false,
    previousUrl,
    errorCode: 'INVALID_OPERATION',
    error: `Operación no válida: ${operation}`,
  };
}

module.exports = {
  OPERATIONS,
  BASE_ACCESS_URL,
  COMPANY_PORTS,
  stripAccents,
  normalizeText,
  isPosResourceCommand,
  parsePosResourceCommand,
  validateTiAuthorization,
  computeTargetAccessUrl,
};

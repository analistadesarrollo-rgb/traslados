'use strict';

const {
  BASE_ACCESS_URL,
  COMPANY_PORTS,
  SECONDARY_STANDARD_PORTS,
  OPERATOR_CONFIGS,
  TARGET_COMPONENT,
  SECONDARY_COMPONENT,
} = require('../config/superflexPosSelectors');

/**
 * Validación y parseo de comandos WhatsApp para cambio entre Módem, Radio y
 * operadores (Claro, Movistar, Tigo) en Administración -> Recursos POS de SuperFlex 2.0.
 *
 * Comandos soportados:
 *   - "cambio a modem\n17445"
 *   - "cambio a radio\n17445"
 *   - "cambio a claro\n17445"
 *   - "cambio a movistar\n17445"
 *   - "cambio a tigo\n17445"
 */

const OPERATIONS = Object.freeze({
  MODEM: 'MODEM',
  RADIO: 'RADIO',
  CLARO: 'CLARO',
  MOVISTAR: 'MOVISTAR',
  TIGO: 'TIGO',
});

const OPERATOR_OPERATIONS = new Set([OPERATIONS.CLARO, OPERATIONS.MOVISTAR, OPERATIONS.TIGO]);

function isOperatorOperation(operation) {
  return OPERATOR_OPERATIONS.has(String(operation || '').toUpperCase());
}

const POS_ID_RE = /^[1-9]\d{0,9}$/;
const COMMAND_MODEM_PREFIX_RE = /^CAMBIO\s+A\s+MODEM(?:\b|[\s:.,;-])/;
const COMMAND_RADIO_PREFIX_RE = /^CAMBIO\s+A\s+RADIO(?:\b|[\s:.,;-])/;
const COMMAND_CLARO_PREFIX_RE = /^CAMBIO\s+A\s+CLARO(?:\b|[\s:.,;-])/;
const COMMAND_MOVISTAR_PREFIX_RE = /^CAMBIO\s+A\s+MOVISTAR(?:\b|[\s:.,;-])/;
const COMMAND_TIGO_PREFIX_RE = /^CAMBIO\s+A\s+TIGO(?:\b|[\s:.,;-])/;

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
 * Determina si el mensaje inicia con uno de los comandos soportados de Recursos POS.
 * @param {string} raw
 * @returns {boolean}
 */
function isPosResourceCommand(raw) {
  const norm = normalizeText(raw).toUpperCase();
  if (!norm) return false;
  return (
    COMMAND_MODEM_PREFIX_RE.test(norm) ||
    COMMAND_RADIO_PREFIX_RE.test(norm) ||
    COMMAND_CLARO_PREFIX_RE.test(norm) ||
    COMMAND_MOVISTAR_PREFIX_RE.test(norm) ||
    COMMAND_TIGO_PREFIX_RE.test(norm)
  );
}

/**
 * Parsea estrictamente el mensaje verificando comando y un único Id numérico de
 * Punto de Venta (sin tokens adicionales ambiguos).
 *
 * @param {string} raw
 * @returns {{ok:boolean, operation?:'MODEM'|'RADIO'|'CLARO'|'MOVISTAR'|'TIGO', posId?:string, error?:string}}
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
  } else if (COMMAND_CLARO_PREFIX_RE.test(upper)) {
    operation = OPERATIONS.CLARO;
    rest = norm.replace(/^cambio\s+a\s+claro[\s:.,;-]*/i, '').trim();
  } else if (COMMAND_MOVISTAR_PREFIX_RE.test(upper)) {
    operation = OPERATIONS.MOVISTAR;
    rest = norm.replace(/^cambio\s+a\s+movistar[\s:.,;-]*/i, '').trim();
  } else if (COMMAND_TIGO_PREFIX_RE.test(upper)) {
    operation = OPERATIONS.TIGO;
    rest = norm.replace(/^cambio\s+a\s+tigo[\s:.,;-]*/i, '').trim();
  } else {
    return {
      ok: false,
      error: 'Comando desconocido (use cambio a modem, radio, claro, movistar o tigo).',
    };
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

function isKnownOperatorPrincipalUrl(url, companyUpper) {
  const ops = OPERATOR_CONFIGS[companyUpper];
  if (!ops) return false;
  const norm = normalizeUrlValue(url).toLowerCase();
  return Object.values(ops).some(
    (cfg) => norm === `http://${cfg.ip}:${cfg.principalPort}`
  );
}

function isKnownOperatorSecondaryUrl(url, companyUpper) {
  const ops = OPERATOR_CONFIGS[companyUpper];
  if (!ops) return false;
  const norm = normalizeUrlValue(url).toLowerCase();
  return Object.values(ops).some(
    (cfg) => norm === `http://${cfg.ip}:${cfg.secondaryPort}`
  );
}

/**
 * Calcula y valida la URL de destino para MF-URL-PRINCIPAL en modo MODEM/RADIO,
 * admitiendo transición desde URL estándar de empresa o desde URL de operador de esa empresa.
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
  const fromCompanyOperator = isKnownOperatorPrincipalUrl(previousUrl, companyUpper);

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
    if (prevLower === baseLower || fromCompanyOperator) {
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
    if (prevLower === modemLower || fromCompanyOperator) {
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

/**
 * Construye el plan completo de actualización para Recursos POS (1 o 2 componentes):
 *  - CLARO / MOVISTAR / TIGO: actualiza MF-URL-PRINCIPAL y MF-URL-SECUNDARIA con IP:puerto del operador y empresa.
 *  - MODEM / RADIO: actualiza MF-URL-PRINCIPAL; si venía de URL de operador, también restaura MF-URL-SECUNDARIA al dominio estándar.
 *
 * @param {object} params
 * @param {'SERVIRED'|'MULTIRED'} params.company
 * @param {'MODEM'|'RADIO'|'CLARO'|'MOVISTAR'|'TIGO'} params.operation
 * @param {string} params.principalUrl
 * @param {string|null} [params.secondaryUrl]
 */
function computeTargetUrlsPlan({ company, operation, principalUrl, secondaryUrl = null }) {
  const companyUpper = String(company || '').toUpperCase();
  const opUpper = String(operation || '').toUpperCase();
  const prevPrincipal = normalizeUrlValue(principalUrl);
  const prevSecondary = secondaryUrl !== null && secondaryUrl !== undefined
    ? normalizeUrlValue(secondaryUrl)
    : null;

  if (!COMPANY_PORTS[companyUpper] || !OPERATOR_CONFIGS[companyUpper]) {
    return {
      ok: false,
      errorCode: 'INVALID_COMPANY',
      error: `Empresa no soportada: ${company}`,
    };
  }

  const baseUrl = normalizeUrlValue(BASE_ACCESS_URL);
  const stdSecPort = SECONDARY_STANDARD_PORTS[companyUpper];
  const stdSecUrl = `${baseUrl}:${stdSecPort}`;

  if (isOperatorOperation(opUpper)) {
    const opCfg = OPERATOR_CONFIGS[companyUpper][opUpper];
    if (!opCfg) {
      return {
        ok: false,
        errorCode: 'INVALID_OPERATION',
        error: `Operador no configurado para ${companyUpper}: ${opUpper}`,
      };
    }

    const validPrevPrincipal =
      prevPrincipal.toLowerCase() === baseUrl.toLowerCase() ||
      prevPrincipal.toLowerCase() === `${baseUrl}:${COMPANY_PORTS[companyUpper]}`.toLowerCase() ||
      isKnownOperatorPrincipalUrl(prevPrincipal, companyUpper);

    if (!validPrevPrincipal) {
      return {
        ok: false,
        previousUrl: prevPrincipal,
        errorCode: 'UNEXPECTED_URL',
        error: `La URL actual en ${TARGET_COMPONENT} (${prevPrincipal || 'vacía'}) no pertenece a una configuración conocida de ${companyUpper}.`,
      };
    }

    if (prevSecondary === null) {
      return {
        ok: false,
        previousUrl: prevPrincipal,
        errorCode: 'COMPONENT_NOT_FOUND',
        error: `No se encontró el registro ${SECONDARY_COMPONENT} para aplicar el cambio a ${opUpper}.`,
      };
    }

    const validPrevSecondary =
      prevSecondary.toLowerCase() === stdSecUrl.toLowerCase() ||
      prevSecondary.toLowerCase() === baseUrl.toLowerCase() ||
      isKnownOperatorSecondaryUrl(prevSecondary, companyUpper);

    if (!validPrevSecondary) {
      return {
        ok: false,
        previousUrl: prevSecondary,
        errorCode: 'UNEXPECTED_URL',
        error: `La URL actual en ${SECONDARY_COMPONENT} (${prevSecondary || 'vacía'}) no pertenece a una configuración conocida de ${companyUpper}.`,
      };
    }

    const targetPrincipal = `http://${opCfg.ip}:${opCfg.principalPort}`;
    const targetSecondary = `http://${opCfg.ip}:${opCfg.secondaryPort}`;

    const principalAlready = prevPrincipal.toLowerCase() === targetPrincipal.toLowerCase();
    const secondaryAlready = prevSecondary.toLowerCase() === targetSecondary.toLowerCase();

    const targets = [
      {
        componentName: TARGET_COMPONENT,
        previousUrl: prevPrincipal,
        targetUrl: targetPrincipal,
        alreadyConfigured: principalAlready,
      },
      {
        componentName: SECONDARY_COMPONENT,
        previousUrl: prevSecondary,
        targetUrl: targetSecondary,
        alreadyConfigured: secondaryAlready,
      },
    ];

    return {
      ok: true,
      alreadyConfigured: principalAlready && secondaryAlready,
      componentSummary: `${TARGET_COMPONENT} + ${SECONDARY_COMPONENT}`,
      previousSummary: `${TARGET_COMPONENT}=${prevPrincipal} | ${SECONDARY_COMPONENT}=${prevSecondary}`,
      newSummary: `${TARGET_COMPONENT}=${targetPrincipal} | ${SECONDARY_COMPONENT}=${targetSecondary}`,
      targets,
    };
  }

  // Modo MODEM / RADIO
  const pCheck = computeTargetAccessUrl(prevPrincipal, companyUpper, opUpper);
  if (!pCheck.ok) {
    return pCheck;
  }

  const targets = [
    {
      componentName: TARGET_COMPONENT,
      previousUrl: prevPrincipal,
      targetUrl: pCheck.targetUrl,
      alreadyConfigured: Boolean(pCheck.alreadyConfigured),
    },
  ];

  // Si MF-URL-SECUNDARIA viene de una URL de operador de esta empresa, restaurarla al estándar
  if (prevSecondary !== null && isKnownOperatorSecondaryUrl(prevSecondary, companyUpper)) {
    targets.push({
      componentName: SECONDARY_COMPONENT,
      previousUrl: prevSecondary,
      targetUrl: stdSecUrl,
      alreadyConfigured: prevSecondary.toLowerCase() === stdSecUrl.toLowerCase(),
    });
  }

  const allAlready = targets.every((t) => t.alreadyConfigured);
  const touchesMultiple = targets.length > 1;

  return {
    ok: true,
    alreadyConfigured: allAlready,
    componentSummary: touchesMultiple
      ? `${TARGET_COMPONENT} + ${SECONDARY_COMPONENT}`
      : TARGET_COMPONENT,
    previousSummary: touchesMultiple
      ? targets.map((t) => `${t.componentName}=${t.previousUrl}`).join(' | ')
      : prevPrincipal,
    newSummary: touchesMultiple
      ? targets.map((t) => `${t.componentName}=${t.targetUrl}`).join(' | ')
      : pCheck.targetUrl,
    targets,
  };
}

module.exports = {
  OPERATIONS,
  BASE_ACCESS_URL,
  COMPANY_PORTS,
  isOperatorOperation,
  stripAccents,
  normalizeText,
  isPosResourceCommand,
  parsePosResourceCommand,
  validateTiAuthorization,
  computeTargetAccessUrl,
  computeTargetUrlsPlan,
};

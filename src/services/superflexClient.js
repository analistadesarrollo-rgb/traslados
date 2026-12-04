'use strict';

const config = require('../config');
const logger = require('../logger').child('superflexClient');

/**
 * Cliente HTTP hacia los contenedores independientes de SuperFlex
 * (SERVIRED y MULTIRED) en la red interna Docker.
 */

function getWorkerUrl(company) {
  const key = String(company || '').toUpperCase();
  const entry = config.superflex && config.superflex.companies && config.superflex.companies[key];
  return entry ? String(entry.url || '').replace(/\/+$/, '') : '';
}

function buildHeaders(extra = {}) {
  const headers = { ...extra };
  if (config.superflex && config.superflex.internalToken) {
    headers['x-internal-token'] = config.superflex.internalToken;
  }
  return headers;
}

/**
 * Solicita al contenedor de la empresa correspondiente ejecutar una asignación
 * de papelería para el documento indicado.
 */
async function assignPapeleria(company, { document, requestId = null, messageId = null }) {
  const baseUrl = getWorkerUrl(company);
  if (!baseUrl) {
    return {
      ok: false,
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${company}.`,
    };
  }

  try {
    const res = await fetch(`${baseUrl}/assign`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ document, requestId, messageId }),
      signal: AbortSignal.timeout(config.superflex.requestTimeoutMs),
    });

    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${company} (HTTP ${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    logger.error('Error comunicando con entorno SuperFlex', {
      company,
      requestId,
      error: err.message,
    });
    return {
      ok: false,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${company}: ${err.message}`,
    };
  }
}

/**
 * Solicita al contenedor de la empresa correspondiente ejecutar un
 * restablecimiento de contraseña en SuperFlex Security.
 */
async function resetPassword(company, { document, requestId = null, messageId = null }) {
  const baseUrl = getWorkerUrl(company);
  if (!baseUrl) {
    return {
      ok: false,
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${company}.`,
    };
  }

  try {
    const res = await fetch(`${baseUrl}/reset-password`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ document, requestId, messageId }),
      signal: AbortSignal.timeout(config.superflex.requestTimeoutMs),
    });

    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${company} (HTTP ${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    logger.error('Error comunicando restablecimiento con entorno SuperFlex', {
      company,
      requestId,
      error: err.message,
    });
    return {
      ok: false,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${company}: ${err.message}`,
    };
  }
}

/**
 * Consulta en vivo la dirección MAC real (leída desde superflex-tray-icon.jar)
 * y el estado de sesión del contenedor de una empresa.
 */
async function getCompanyMacStatus(company) {
  const key = String(company || '').toUpperCase();
  const baseUrl = getWorkerUrl(key);
  if (!baseUrl) {
    return {
      company: key,
      ok: false,
      mac: null,
      macs: [],
      trayReachable: false,
      sessionActive: false,
      user: null,
      error: 'Entorno no configurado',
    };
  }

  try {
    const res = await fetch(`${baseUrl}/mac`, {
      method: 'GET',
      headers: buildHeaders(),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      return {
        company: key,
        ok: false,
        mac: null,
        macs: [],
        trayReachable: false,
        sessionActive: false,
        user: null,
        error: (data && data.error) || `HTTP ${res.status}`,
      };
    }
    return {
      company: data.company || key,
      ok: !!data.trayReachable && !!data.mac,
      mac: data.mac || null,
      macs: Array.isArray(data.macs) ? data.macs : [],
      trayReachable: !!data.trayReachable,
      sessionActive: !!data.sessionActive,
      user: data.user || null,
      error: data.error || null,
    };
  } catch (err) {
    return {
      company: key,
      ok: false,
      mac: null,
      macs: [],
      trayReachable: false,
      sessionActive: false,
      user: null,
      error: err.message,
    };
  }
}

async function getAllCompaniesStatus() {
  const [servired, multired] = await Promise.all([
    getCompanyMacStatus('SERVIRED'),
    getCompanyMacStatus('MULTIRED'),
  ]);
  const sMac = servired.mac ? servired.mac.toUpperCase() : null;
  const mMac = multired.mac ? multired.mac.toUpperCase() : null;
  return {
    items: [servired, multired],
    macsDistinct: Boolean(sMac && mMac && sMac !== mMac),
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  getWorkerUrl,
  assignPapeleria,
  resetPassword,
  getCompanyMacStatus,
  getAllCompaniesStatus,
};

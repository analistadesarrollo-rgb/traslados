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

function mapHttpFailure(company, res, data) {
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      errorCode: 'INTERNAL_AUTH_FAILED',
      error:
        (data && data.error) ||
        `Autenticación interna rechazada por el entorno ${company} (HTTP ${res.status}).`,
    };
  }
  if (!data || typeof data !== 'object') {
    return {
      ok: false,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `Respuesta inválida del entorno ${company} (HTTP ${res.status}).`,
    };
  }
  if (!res.ok && !data.errorCode) {
    return {
      ok: false,
      errorCode: 'SUPERFLEX_WORKER_ERROR',
      error: data.error || `Error del entorno ${company} (HTTP ${res.status}).`,
    };
  }
  return data;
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
    if (!res.ok) return mapHttpFailure(company, res, data);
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
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado al comunicarse con el entorno de ${company}. Verifique en SuperFlex si la asignación se aplicó antes de reintentar.`,
      };
    }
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
    if (!res.ok) return mapHttpFailure(company, res, data);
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
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado al comunicarse con el entorno de ${company}. Verifique en SuperFlex antes de reintentar.`,
      };
    }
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

async function checkInventory(company) {
  const key = String(company || '').toUpperCase();
  const baseUrl = getWorkerUrl(key);
  if (!baseUrl) {
    return {
      ok: false,
      company: key,
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${key}.`,
      inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
    };
  }

  try {
    const res = await fetch(`${baseUrl}/inventory`, {
      method: 'GET',
      headers: buildHeaders(),
      signal: AbortSignal.timeout(config.superflex.requestTimeoutMs),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) return mapHttpFailure(key, res, data);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${key} (HTTP ${res.status}).`,
        inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
      };
    }
    return data;
  } catch (err) {
    logger.error('Error consultando inventario en entorno SuperFlex', {
      company: key,
      error: err.message,
    });
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado consultando inventario de ${key}.`,
        inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
      };
    }
    return {
      ok: false,
      company: key,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${key}: ${err.message}`,
      inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
    };
  }
}

async function createAndApproveRaffle(company, payload) {
  const key = String(company || '').trim().toUpperCase();
  const baseUrl = getWorkerUrl(key);
  if (!baseUrl) {
    return {
      ok: false,
      company: key,
      failedStage: 'CONFIGURATION',
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${key}.`,
    };
  }

  const timeoutMs = Math.max(Number(config.superflex.requestTimeoutMs) || 180000, 240000);
  try {
    const res = await fetch(`${baseUrl}/raffle/create-and-approve`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return mapHttpFailure(key, res, data);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        company: key,
        failedStage: 'COMMUNICATION',
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${key} (HTTP ${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    logger.error('Error comunicando creación/aprobación de rifa con entorno SuperFlex', {
      company: key,
      executionDate: payload && payload.executionDate,
      error: err.message,
    });
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        company: key,
        failedStage: 'TIMEOUT',
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado ejecutando rifa en ${key}. Verifique en SuperFlex si se creó o aprobó.`,
      };
    }
    return {
      ok: false,
      company: key,
      failedStage: 'COMMUNICATION',
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${key}: ${err.message}`,
    };
  }
}

async function changePosResource(company, payload) {
  const key = String(company || '').trim().toUpperCase();
  const baseUrl = getWorkerUrl(key);
  if (!baseUrl) {
    return {
      ok: false,
      company: key,
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${key}.`,
    };
  }

  try {
    const res = await fetch(`${baseUrl}/pos-resource/change`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.superflex.requestTimeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return mapHttpFailure(key, res, data);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${key} (HTTP ${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    logger.error('Error comunicando cambio Módem/Radio con entorno SuperFlex', {
      company: key,
      posId: payload && payload.posId,
      operation: payload && payload.operation,
      error: err.message,
    });
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado ejecutando cambio en ${key}. Verifique el estado en Recursos POS antes de reintentar.`,
      };
    }
    return {
      ok: false,
      company: key,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${key}: ${err.message}`,
    };
  }
}

/**
 * Solicita al contenedor de la empresa correspondiente bloquear (active=false)
 * o desbloquear (active=true) un usuario en SuperFlex Security.
 */
async function setUserActiveStatus(
  company,
  { document, active, adoptIfAlreadyInactive = false, requestId = null, messageId = null }
) {
  const key = String(company || '').toUpperCase();
  const baseUrl = getWorkerUrl(key);
  if (!baseUrl) {
    return {
      ok: false,
      company: key,
      errorCode: 'COMPANY_NOT_CONFIGURED',
      error: `No hay URL configurada para la empresa ${key}.`,
    };
  }

  try {
    const res = await fetch(`${baseUrl}/user-status`, {
      method: 'POST',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        document,
        active: Boolean(active),
        adoptIfAlreadyInactive: Boolean(adoptIfAlreadyInactive),
        requestId,
        messageId,
      }),
      signal: AbortSignal.timeout(config.superflex.requestTimeoutMs),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) return mapHttpFailure(key, res, data);
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `Respuesta inválida del entorno ${key} (HTTP ${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    logger.error('Error comunicando cambio de estado de usuario con entorno SuperFlex', {
      company: key,
      requestId,
      document,
      active,
      error: err.message,
    });
    if (err && (err.name === 'TimeoutError' || /aborted due to timeout/i.test(String(err.message)))) {
      return {
        ok: false,
        company: key,
        errorCode: 'SUPERFLEX_TIMEOUT',
        error: `Tiempo de espera agotado al comunicarse con el entorno de ${key}. Verifique el estado del usuario en SuperFlex antes de reintentar.`,
      };
    }
    return {
      ok: false,
      company: key,
      errorCode: 'SUPERFLEX_UNREACHABLE',
      error: `No fue posible comunicarse con el entorno de ${key}: ${err.message}`,
    };
  }
}

module.exports = {
  getWorkerUrl,
  assignPapeleria,
  resetPassword,
  setUserActiveStatus,
  checkInventory,
  createAndApproveRaffle,
  changePosResource,
  getCompanyMacStatus,
  getAllCompaniesStatus,
};

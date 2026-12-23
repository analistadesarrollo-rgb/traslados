'use strict';

const repo = require('../database/repository');
const logger = require('../logger').child('carteraService');
const superflexClient = require('./superflexClient');
const superflexMutex = require('./superflexMutex');

/**
 * Servicio de negocio del módulo CARTERA:
 *  - Bloquea y desbloquea usuarios en SuperFlex Security (SERVIRED / MULTIRED).
 *  - Evita bloqueos duplicados por (empresa, documento).
 *  - Evita apropiarse de usuarios ya inactivos por causas externas.
 *  - Serializa operaciones por empresa y por (empresa:documento).
 *  - Mantiene historial persistente incluso después de desbloquear.
 */

const COMPANIES = ['SERVIRED', 'MULTIRED'];
const BLOCK_STATUS = {
  BLOCKED: 'BLOCKED',
  UNBLOCKED: 'UNBLOCKED',
};

const inFlightKeys = new Set();

function normalizeDocument(raw) {
  return String(raw || '').trim();
}

function normalizeCompany(raw) {
  return String(raw || '').trim().toUpperCase();
}

async function blockUser({
  document,
  company,
  actor = 'cartera',
  adoptIfAlreadyInactive = false,
  client = superflexClient,
  stateRepo = repo,
} = {}) {
  const cleanDoc = normalizeDocument(document);
  const cleanCompany = normalizeCompany(company);

  if (!/^\d{5,20}$/.test(cleanDoc)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_DOCUMENT',
      error: 'El número de identificación debe ser numérico (entre 5 y 20 dígitos).',
    };
  }
  if (!COMPANIES.includes(cleanCompany)) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_COMPANY',
      error: 'La empresa debe ser SERVIRED o MULTIRED.',
    };
  }

  const key = `${cleanCompany}:${cleanDoc}`;
  if (inFlightKeys.has(key)) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'OPERATION_IN_PROGRESS',
      error: `Ya hay una operación en curso para ${cleanDoc} en ${cleanCompany}.`,
    };
  }

  const existing = stateRepo.findActiveCarteraBlock(cleanDoc, cleanCompany);
  if (existing) {
    stateRepo.logCarteraOperation({
      block_id: existing.id,
      action: 'BLOCK',
      document: cleanDoc,
      company: cleanCompany,
      actor,
      status: 'REJECTED',
      error_code: 'ALREADY_BLOCKED_BY_CARTERA',
      message: `El usuario ${cleanDoc} ya se encuentra bloqueado por CARTERA en ${cleanCompany}.`,
    });
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'ALREADY_BLOCKED_BY_CARTERA',
      error: `El usuario ${cleanDoc} ya se encuentra bloqueado por CARTERA en ${cleanCompany}.`,
      item: existing,
    };
  }

  inFlightKeys.add(key);
  try {
    return await superflexMutex.track(
      superflexMutex.getCompanyMutex(cleanCompany).runExclusive(async () => {
        // Double-check dentro del lock para evitar carreras
        const dup = stateRepo.findActiveCarteraBlock(cleanDoc, cleanCompany);
        if (dup) {
          return {
            ok: false,
            statusCode: 409,
            errorCode: 'ALREADY_BLOCKED_BY_CARTERA',
            error: `El usuario ${cleanDoc} ya se encuentra bloqueado por CARTERA en ${cleanCompany}.`,
            item: dup,
          };
        }

        let sfRes;
        try {
          sfRes = await client.setUserActiveStatus(cleanCompany, {
            document: cleanDoc,
            active: false,
            adoptIfAlreadyInactive: Boolean(adoptIfAlreadyInactive),
          });
        } catch (err) {
          sfRes = {
            ok: false,
            errorCode: 'UNEXPECTED',
            error: err.message,
          };
        }

        if (!sfRes || !sfRes.ok) {
          const errorCode = (sfRes && sfRes.errorCode) || 'UNEXPECTED';
          const errorMsg = (sfRes && sfRes.error) || 'No fue posible bloquear el usuario en SuperFlex.';
          stateRepo.logCarteraOperation({
            action: 'BLOCK',
            document: cleanDoc,
            company: cleanCompany,
            actor,
            status: 'FAILED',
            error_code: errorCode,
            message: errorMsg,
            worker_mac: (sfRes && sfRes.mac) || null,
          });
          logger.warn('Fallo al bloquear usuario en CARTERA', {
            company: cleanCompany,
            document: cleanDoc,
            actor,
            errorCode,
            error: errorMsg,
          });
          const statusCode =
            errorCode === 'ALREADY_INACTIVE_EXTERNAL'
              ? 409
              : errorCode === 'DOCUMENT_NOT_FOUND'
                ? 404
                : 502;
          return {
            ok: false,
            statusCode,
            errorCode,
            error: errorMsg,
          };
        }

        const blockId = stateRepo.createCarteraBlock({
          document: cleanDoc,
          company: cleanCompany,
          user_full_name: sfRes.userFullName || null,
          blocked_by: actor,
          block_worker_mac: sfRes.mac || null,
          block_message: sfRes.confirmationMessage || 'Usuario bloqueado correctamente.',
        });
        stateRepo.logCarteraOperation({
          block_id: blockId,
          action: 'BLOCK',
          document: cleanDoc,
          company: cleanCompany,
          actor,
          status: 'SUCCESS',
          message: sfRes.confirmationMessage || 'Usuario bloqueado correctamente.',
          worker_mac: sfRes.mac || null,
        });
        logger.info('Usuario bloqueado por CARTERA', {
          blockId,
          company: cleanCompany,
          document: cleanDoc,
          actor,
          mac: sfRes.mac || null,
        });
        return {
          ok: true,
          statusCode: 201,
          item: stateRepo.getCarteraBlockById(blockId),
          message: `Usuario ${cleanDoc} bloqueado correctamente en ${cleanCompany}.`,
        };
      })
    );
  } finally {
    inFlightKeys.delete(key);
  }
}

async function unblockUser({
  blockId,
  actor = 'cartera',
  client = superflexClient,
  stateRepo = repo,
} = {}) {
  const id = Number(blockId);
  if (!Number.isInteger(id) || id <= 0) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_BLOCK_ID',
      error: 'ID de bloqueo inválido.',
    };
  }

  const block = stateRepo.getCarteraBlockById(id);
  if (!block) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'BLOCK_NOT_FOUND',
      error: 'Registro de bloqueo no encontrado.',
    };
  }
  if (block.status !== BLOCK_STATUS.BLOCKED) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'NOT_ACTIVE_BLOCK',
      error: 'Este usuario ya fue desbloqueado anteriormente.',
    };
  }

  const key = `${block.company}:${block.document}`;
  if (inFlightKeys.has(key)) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'OPERATION_IN_PROGRESS',
      error: `Ya hay una operación en curso para ${block.document} en ${block.company}.`,
    };
  }

  inFlightKeys.add(key);
  try {
    return await superflexMutex.track(
      superflexMutex.getCompanyMutex(block.company).runExclusive(async () => {
        const fresh = stateRepo.getCarteraBlockById(id);
        if (!fresh || fresh.status !== BLOCK_STATUS.BLOCKED) {
          return {
            ok: false,
            statusCode: 409,
            errorCode: 'NOT_ACTIVE_BLOCK',
            error: 'Este usuario ya fue desbloqueado anteriormente.',
          };
        }

        let sfRes;
        try {
          sfRes = await client.setUserActiveStatus(fresh.company, {
            document: fresh.document,
            active: true,
          });
        } catch (err) {
          sfRes = {
            ok: false,
            errorCode: 'UNEXPECTED',
            error: err.message,
          };
        }

        if (!sfRes || !sfRes.ok) {
          const errorCode = (sfRes && sfRes.errorCode) || 'UNEXPECTED';
          const errorMsg = (sfRes && sfRes.error) || 'No fue posible desbloquear el usuario en SuperFlex.';
          stateRepo.logCarteraOperation({
            block_id: fresh.id,
            action: 'UNBLOCK',
            document: fresh.document,
            company: fresh.company,
            actor,
            status: 'FAILED',
            error_code: errorCode,
            message: errorMsg,
            worker_mac: (sfRes && sfRes.mac) || null,
          });
          logger.warn('Fallo al desbloquear usuario en CARTERA', {
            blockId: fresh.id,
            company: fresh.company,
            document: fresh.document,
            actor,
            errorCode,
            error: errorMsg,
          });
          return {
            ok: false,
            statusCode: 502,
            errorCode,
            error: errorMsg,
          };
        }

        const msg = sfRes.confirmationMessage || 'Usuario desbloqueado correctamente.';
        stateRepo.markCarteraBlockUnblocked(fresh.id, {
          unblocked_by: actor,
          unblock_worker_mac: sfRes.mac || null,
          unblock_message: msg,
        });
        stateRepo.logCarteraOperation({
          block_id: fresh.id,
          action: 'UNBLOCK',
          document: fresh.document,
          company: fresh.company,
          actor,
          status: 'SUCCESS',
          message: msg,
          worker_mac: sfRes.mac || null,
        });
        logger.info('Usuario desbloqueado por CARTERA', {
          blockId: fresh.id,
          company: fresh.company,
          document: fresh.document,
          actor,
          mac: sfRes.mac || null,
        });
        return {
          ok: true,
          statusCode: 200,
          item: stateRepo.getCarteraBlockById(fresh.id),
          message: `Usuario ${fresh.document} desbloqueado correctamente en ${fresh.company}.`,
        };
      })
    );
  } finally {
    inFlightKeys.delete(key);
  }
}

module.exports = {
  COMPANIES,
  BLOCK_STATUS,
  blockUser,
  unblockUser,
};

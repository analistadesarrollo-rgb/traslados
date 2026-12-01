'use strict';

const repo = require('../database/repository');
const superflexClient = require('../services/superflexClient');

/**
 * Controlador del panel administrativo para SuperFlex:
 *  - Consulta en vivo de direcciones MAC por empresa (SERVIRED / MULTIRED).
 *  - Historial de solicitudes de asignación de papelería.
 */

async function listMacs(req, res) {
  const status = await superflexClient.getAllCompaniesStatus();
  res.json(status);
}

function listHistory(req, res) {
  const { page = 1, limit = 50, company, status, document } = req.query;
  const parsedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const offset = (Math.max(1, Number(page) || 1) - 1) * parsedLimit;
  const filters = {
    company: company ? String(company).trim().toUpperCase() : undefined,
    status: status ? String(status).trim().toUpperCase() : undefined,
    document: document ? String(document).trim() : undefined,
  };
  const items = repo
    .listPapeleriaRequests({ ...filters, limit: parsedLimit, offset })
    .map((item) => {
      const label = repo.getNumberLabel(item.phone_number);
      return {
        ...item,
        caller_label: label || item.contact_label || item.phone_number || '-',
      };
    });
  res.json({
    items,
    total: repo.countPapeleriaRequests(filters),
  });
}

function listPasswordResetHistory(req, res) {
  const { page = 1, limit = 50, company, status, document } = req.query;
  const parsedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const offset = (Math.max(1, Number(page) || 1) - 1) * parsedLimit;
  const filters = {
    company: company ? String(company).trim().toUpperCase() : undefined,
    status: status ? String(status).trim().toUpperCase() : undefined,
    document: document ? String(document).trim() : undefined,
  };
  const items = repo
    .listPasswordResetRequests({ ...filters, limit: parsedLimit, offset })
    .map((item) => {
      const label = repo.getNumberLabel(item.phone_number);
      return {
        ...item,
        caller_label: label || item.contact_label || item.phone_number || '-',
      };
    });
  res.json({
    items,
    total: repo.countPasswordResetRequests(filters),
  });
}

module.exports = {
  listMacs,
  listHistory,
  listPasswordResetHistory,
};

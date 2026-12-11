'use strict';

/**
 * Selectores y constantes centralizadas para el módulo:
 *   Administración -> Recursos POS (maestra-recurso-pos) en SuperFlex 2.0.
 */

const BASE_ACCESS_URL = 'https://prod-superflex-pos.codesa.com.co';

const COMPANY_PORTS = Object.freeze({
  SERVIRED: '44332',
  MULTIRED: '44330',
});

const COMPANY_FULL_NAMES = Object.freeze({
  SERVIRED: 'GRUPO EMPRESARIAL SERVIRED SA',
  MULTIRED: 'GRUPO EMPRESARIAL MULTIRED SA',
});

const TARGET_COMPONENT = 'MF-URL-PRINCIPAL';

const MENU = Object.freeze({
  administracion: 'Administracion',
  recursosPos: 'Recursos POS',
  moduleUrlRe: /\/admin\/maestra-recurso-pos/i,
});

const DIALOGS = Object.freeze({
  posSearchTitleRe: /Buscador\s+Punto\s+Venta/i,
  rootSelector: '.p-dialog',
  searchInputInDialog: '.p-dialog table thead input',
});

const FIELDS = Object.freeze({
  editPosInputPlaceholder: 'Buscar punto venta',
  editAccessPlaceholderRe: /escribir\s+acceso/i,
  searchButtonIcon: '.pi-search',
});

const BUTTONS = Object.freeze({
  consultar: 'Consultar',
  editar: 'Editar',
  guardar: 'Guardar',
  cancelar: 'Cancelar',
});

const API_PATHS = Object.freeze({
  formMeta: 'obtener-form-maestra',
  searchData: '/buscador/obtener-data',
  consult: '/api-ms-maestra/consultar',
  update: '/api-ms-maestra/',
});

module.exports = {
  BASE_ACCESS_URL,
  COMPANY_PORTS,
  COMPANY_FULL_NAMES,
  TARGET_COMPONENT,
  MENU,
  DIALOGS,
  FIELDS,
  BUTTONS,
  API_PATHS,
};

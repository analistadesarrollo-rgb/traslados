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

const SECONDARY_STANDARD_PORTS = Object.freeze({
  SERVIRED: '30575',
  MULTIRED: '30570',
});

const OPERATOR_CONFIGS = Object.freeze({
  SERVIRED: Object.freeze({
    CLARO: Object.freeze({ ip: '172.19.12.251', principalPort: '45332', secondaryPort: '32575' }),
    MOVISTAR: Object.freeze({ ip: '10.81.15.148', principalPort: '45332', secondaryPort: '32575' }),
    TIGO: Object.freeze({ ip: '172.19.12.201', principalPort: '45332', secondaryPort: '32575' }),
  }),
  MULTIRED: Object.freeze({
    CLARO: Object.freeze({ ip: '192.168.41.19', principalPort: '45330', secondaryPort: '32570' }),
    MOVISTAR: Object.freeze({ ip: '10.81.15.147', principalPort: '45330', secondaryPort: '32570' }),
    TIGO: Object.freeze({ ip: '172.19.12.201', principalPort: '45330', secondaryPort: '32570' }),
  }),
});

const COMPANY_FULL_NAMES = Object.freeze({
  SERVIRED: 'GRUPO EMPRESARIAL SERVIRED SA',
  MULTIRED: 'GRUPO EMPRESARIAL MULTIRED SA',
});

const TARGET_COMPONENT = 'MF-URL-PRINCIPAL';
const SECONDARY_COMPONENT = 'MF-URL-SECUNDARIA';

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
  SECONDARY_STANDARD_PORTS,
  OPERATOR_CONFIGS,
  COMPANY_FULL_NAMES,
  TARGET_COMPONENT,
  SECONDARY_COMPONENT,
  MENU,
  DIALOGS,
  FIELDS,
  BUTTONS,
  API_PATHS,
};

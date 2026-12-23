'use strict';

/**
 * =====================================================================
 * SELECTORES Y TEXTOS PARA SUPERFLEX SECURITY (sf-admin-web-security)
 * =====================================================================
 *
 * Calibrado contra el DOM real de:
 *   https://prod-superflex-security.codesa.com.co/sf-admin-web-security/login
 *
 * Ruta en el módulo de seguridad:
 *   USUARIOS Y ROLES -> Administración de usuarios
 *   -> Empresa (p-dropdown) -> filtro "Ingrese el número de identificación"
 *   -> seleccionar check de la fila -> Editar
 *   -> "Restablecer contraseña" -> diálogo "¿Está seguro de restablecer la contraseña?"
 *   -> Aceptar -> validar confirmación.
 * =====================================================================
 */

const COMPANY_NAMES = {
  SERVIRED: 'GRUPO EMPRESARIAL SERVIRED SA',
  MULTIRED: 'GRUPO EMPRESARIAL MULTIRED SA',
};

const LOGIN = {
  usernameInput: [
    'input[formcontrolname="usuario"]',
    '#float-input',
    'input[placeholder*="Identificación" i]',
  ],
  passwordInput: [
    'input[formcontrolname="contrasena"]',
    '#float-input-password',
    'input[type="password"]',
  ],
  submitButton: [
    'button[type="submit"]',
    '#btnLogin',
    'input[type="submit"]',
  ],
  submitButtonTexts: ['Ingresar', 'Iniciar sesión', 'Iniciar sesion', 'Entrar'],
  sessionActiveIndicator: [
    '.topbar-menu',
    '.topbar-item.user-profile',
    '.layout-menuitem-text',
    '.layout-menu',
  ],
  sessionActiveTexts: [
    'USUARIOS Y ROLES',
    'Administración de usuarios',
    'Cerrar sesion',
    'Cerrar sesión',
  ],
  errorIndicator: [
    '.p-toast-message-error',
    '.p-toast-message-error .p-toast-detail',
    '.p-toast-message-warn',
    '.p-toast-message-warn .p-toast-detail',
    '.p-message-error',
    '.p-inline-message-error',
    '.ui-messages-error',
    '.alert-danger',
    '[role="alert"]',
  ],
};

const MENU = {
  rootText: 'USUARIOS Y ROLES',
  usersSubmenuText: 'Administración de usuarios',
};

const USERS_LIST = {
  headingText: 'Administrar Usuarios',
  companyDropdownPlaceholder: 'Seleccione una Empresa',
  identificationHeaderKeyword: 'identificacion',
  editButtonText: 'Editar',
  checkboxSelectors: ['.p-checkbox-box', 'input[type="checkbox"]'],
  emptyTableIndicators: [
    'no hay registros disponibles',
    'se encontraron 0 registros',
    'no se han encontrado',
    'no hay registros',
    'sin registros',
    'no se encuentra información',
    'no se encuentra informacion',
  ],
};

const EDIT_USER = {
  headingText: 'Editar usuario',
  resetControlText: 'Restablecer contraseña',
  activeCheckboxLabel: 'Activo',
  updateButtonText: 'Actualizar',
  cancelButtonText: 'Cancelar',
  confirmDialogSelectors: ['.p-dialog', '[role="dialog"]'],
  confirmButtonText: 'Aceptar',
  spinnerSelectors: [
    '.p-progress-spinner',
    '.p-progress-spinner-svg',
    'p-progressspinner',
    '.p-blockui',
    '.ngx-spinner-overlay',
    '.loading-overlay',
    '.spinner-border',
  ],
};

const MESSAGES = {
  successIndicators: [
    'restablecimiento',
    'restableció correctamente',
    'restablecio correctamente',
    'restablecida correctamente',
    'restablecido correctamente',
    'contraseña restablecida',
    'contrasena restablecida',
    'clave restablecida',
    'correctamente',
    'exitosamente',
    'satisfactoriamente',
    'éxito',
    'exito',
  ],
  errorIndicators: [
    'error',
    'no fue posible',
    'no existe',
    'no encontrado',
    'no se encontró',
    'no se encontro',
    'inválido',
    'invalido',
    'sesión expirada',
    'sesion expirada',
  ],
};

module.exports = {
  COMPANY_NAMES,
  LOGIN,
  MENU,
  USERS_LIST,
  EDIT_USER,
  MESSAGES,
};

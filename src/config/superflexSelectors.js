'use strict';

/**
 * =====================================================================
 * CONFIGURACIÓN CENTRALIZADA DE SELECTORES Y TEXTOS DE SUPERFLEX
 * =====================================================================
 *
 * Centraliza los selectores CSS y textos visibles del flujo de
 * asignación de papelería en SuperFlex:
 *   - Login: https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login
 *   - Ruta: Producto-servicio -> Administración De Papelería -> 5-asignar Papelería
 *   - Flujo: Crear -> Tipo movimientos (OFICINA - USUARIO) -> Destino + Enter
 *            -> Listado Papelería Disponible (primer registro)
 *            -> Datos de asignación (ROLLO o CAJA -> ROLLO, Cantidad 5)
 *            -> Blur -> Adicionar -> Guardar -> Confirmación
 *
 * Cada campo admite múltiples selectores candidatos en orden de prioridad
 * para tolerar variaciones entre versiones o calibraje inicial del DOM.
 * =====================================================================
 */

const LOGIN = {
  usernameInput: [
    '#username',
    '#usuario',
    '#user',
    'input[name="username"]',
    'input[name="usuario"]',
    'input[name="user"]',
    'input[formcontrolname="username"]',
    'input[formcontrolname="usuario"]',
    'input[id*="usuario" i]',
    'input[id*="user" i]',
    'input[placeholder*="usuario" i]',
    'input[type="text"]',
  ],
  passwordInput: [
    '#password',
    '#contrasena',
    'input[name="password"]',
    'input[formcontrolname="password"]',
    'input[type="password"]',
  ],
  submitButton: [
    '#btnLogin',
    'button[type="submit"]',
    'input[type="submit"]',
    'button[id*="login" i]',
  ],
  submitButtonTexts: ['Ingresar', 'Iniciar sesión', 'Iniciar sesion', 'Entrar', 'Login', 'Acceder'],
  sessionActiveIndicator: [
    '.layout-menu',
    '.sidebar-menu',
    '[data-testid="superflex-menu"]',
    'nav',
    '.navbar',
  ],
  sessionActiveTexts: ['Producto-servicio', 'Producto - servicio', 'Cerrar sesión', 'Cerrar sesion'],
  errorIndicator: [
    '.ui-messages-error',
    '.ui-message-error',
    '.p-toast-message-error',
    '.alert-danger',
    '.error-message',
    '[role="alert"]',
  ],
};

const MENU = {
  path: [
    'Producto-servicio',
    'Administración De Papelería',
    '5-asignar Papelería',
  ],
  createButtonText: 'Crear',
  createButtonSelectors: [
    'button[id*="crear" i]',
    'button[data-action="create"]',
    '.btn-create',
  ],
};

const FORM = {
  movementTypeValue: 'OFICINA - USUARIO',
  movementTypeSelectors: [
    '#tipoMovimiento',
    'select[name="tipoMovimiento"]',
    'select[id*="tipoMovimiento" i]',
    'select[id*="movementType" i]',
    '[data-field="tipoMovimiento"]',
  ],
  destinationSelectors: [
    '#destino',
    'input[name="destino"]',
    'input[id*="destino" i]',
    'input[placeholder*="destino" i]',
    'input[data-field="destino"]',
  ],
  availableSectionTitle: 'Listado Papelería Disponible',
  availableTableSelectors: [
    '#tblPapeleriaDisponible',
    'table[data-section="available-paper"]',
    'table[id*="papeleriaDisponible" i]',
    'table',
  ],
  assignmentSectionTitle: 'Datos de asignación de Papelería Disponible',
  unitSelectors: [
    '#unidadMedida',
    'select[name="unidadMedida"]',
    'select[id*="unidad" i]',
    '[data-field="unidadMedida"]',
  ],
  targetUnit: 'ROLLO',
  allowedSourceUnits: ['ROLLO', 'CAJA'],
  quantitySelectors: [
    '#cantidad',
    'input[name="cantidad"]',
    'input[id*="cantidad" i]',
    'input[data-field="cantidad"]',
  ],
  addButtonText: 'Adicionar',
  addButtonSelectors: [
    '#btnAdicionar',
    'button[id*="adicionar" i]',
    'button[data-action="add"]',
  ],
  saveButtonText: 'Guardar',
  saveButtonSelectors: [
    '#btnGuardar',
    'button[id*="guardar" i]',
    'button[data-action="save"]',
  ],
  addedRowsSelectors: [
    '#tblPapeleriaAsignada tbody tr',
    'table[data-section="assigned-paper"] tbody tr',
    'table[id*="asignada" i] tbody tr',
  ],
  blurTargetSelectors: [
    'h1',
    'h2',
    'h3',
    '.panel-title',
    'body',
  ],
};

const MESSAGES = {
  successIndicators: [
    'asignación fue realizada correctamente',
    'asignacion fue realizada correctamente',
    'asignación realizada correctamente',
    'asignacion realizada correctamente',
    'guardado correctamente',
    'registro guardado',
    'operación exitosa',
    'operacion exitosa',
  ],
  errorIndicators: [
    'error',
    'no existe',
    'no encontrado',
    'inválido',
    'invalido',
    'no fue posible',
    'sesión expirada',
    'sesion expirada',
    'mac no autorizada',
    'mac inválida',
    'mac invalida',
  ],
  notFoundIndicators: [
    'no existe',
    'no encontrado',
    'no se encontró',
    'no se encontro',
    'usuario no registrado',
    'documento no existe',
    'sin resultados',
  ],
  emptyTableIndicators: [
    'no se han encontrado',
    'no hay registros',
    'sin registros',
    'no hay papelería disponible',
    'no hay papeleria disponible',
  ],
};

module.exports = {
  LOGIN,
  MENU,
  FORM,
  MESSAGES,
};

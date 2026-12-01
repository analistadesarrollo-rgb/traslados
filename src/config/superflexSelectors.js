'use strict';

/**
 * =====================================================================
 * CONFIGURACIÓN CENTRALIZADA DE SELECTORES Y TEXTOS DE SUPERFLEX
 * =====================================================================
 *
 * Calibrado contra el DOM real de SuperFlex (Angular + PrimeNG):
 *   - Login: https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login
 *     - input[formcontrolname="usuario"] (#float-input)
 *     - input[formcontrolname="contrasena"] (#float-input-password)
 *     - button[type="submit"] ("Ingresar")
 *   - Ruta: PRODUCTO-SERVICIO -> ADMINISTRACIÓN DE PAPELERIA -> 5-Asignar papelería
 *   - Flujo: Crear -> Tipo movimientos (p-dropdown: OFICINA - USUARIO)
 *            -> Destino (input[placeholder="Destino"]) + Enter
 *            -> Listado Papelería Disponible (primer p-tableradiobutton)
 *            -> Datos de asignación (ROLLO o CAJA -> ROLLO, p-inputnumber Cantidad 5)
 *            -> Blur -> Adicionar -> Listado Papelería Asignada -> Guardar -> Toast
 * =====================================================================
 */

const LOGIN = {
  usernameInput: [
    'input[formcontrolname="usuario"]',
    '#float-input',
    '#username',
    '#usuario',
    '#user',
    'input[name="username"]',
    'input[name="usuario"]',
    'input[placeholder*="Identificación" i]',
    'input[placeholder*="usuario" i]',
    'input[type="text"]',
  ],
  passwordInput: [
    'input[formcontrolname="contrasena"]',
    '#float-input-password',
    '#password',
    '#contrasena',
    'input[name="password"]',
    'input[formcontrolname="password"]',
    'input[type="password"]',
  ],
  submitButton: [
    'button[type="submit"]',
    '#btnLogin',
    'input[type="submit"]',
    'button[id*="login" i]',
  ],
  submitButtonTexts: ['Ingresar', 'Iniciar sesión', 'Iniciar sesion', 'Entrar', 'Login', 'Acceder'],
  sessionActiveIndicator: [
    '.topbar-item.user-profile',
    'input[role="searchbox"]',
    '.layout-menuitem-text',
    '.layout-menu',
    '.sidebar-menu',
    '[data-testid="superflex-menu"]',
    'nav',
    '.navbar',
  ],
  sessionActiveTexts: [
    'PRODUCTO-SERVICIO',
    'ADMINISTRACIÓN',
    'Producto-servicio',
    'Producto - servicio',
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
    '.ui-message-error',
    '.alert-danger',
    '.error-message',
    '[role="alert"]',
  ],
  successToastIndicator: [
    '.p-toast-message-success',
    '.p-message-success',
    '.alert-success',
  ],
};

const MENU = {
  path: [
    'PRODUCTO-SERVICIO',
    'ADMINISTRACIÓN DE PAPELERIA',
    '5-Asignar papelería',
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
    'input[placeholder="Destino"]',
    '#destino',
    'input[name="destino"]',
    'input[id*="destino" i]',
    'input[placeholder*="destino" i]',
    'input[data-field="destino"]',
  ],
  availableSectionTitle: 'Listado Papelería Disponible',
  availableTableSelectors: [
    'table.p-datatable-table',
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
    'p-inputnumber[formcontrolname="cantidad"] input.p-inputnumber-input',
    'input[placeholder="Ingrese la cantidad"]',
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
    'h3',
    'h2',
    'h1',
    '.p-card-title',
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
    'guardada correctamente',
    'creado correctamente',
    'creada correctamente',
    'registrado correctamente',
    'registrada correctamente',
    'registro guardado',
    'operación exitosa',
    'operacion exitosa',
    'exitosamente',
    'satisfactoriamente',
    'éxito',
    'exito',
  ],
  errorIndicators: [
    'error',
    'no existe',
    'no encontrado',
    'no se encuentra información',
    'no se encuentra informacion',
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
    'no se encuentra información',
    'no se encuentra informacion',
    'no existe',
    'no encontrado',
    'no se encontró',
    'no se encontro',
    'usuario no registrado',
    'documento no existe',
    'sin resultados',
  ],
  emptyTableIndicators: [
    'no hay registros disponibles',
    'se encontraron 0 registros',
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

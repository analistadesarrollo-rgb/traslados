'use strict';

/**
 * Selectores verificados en vivo sobre BusinessNET
 * (/BusinessNET-WEB/XHTML/azar/procesoscaja/cierrecajasdiariaszonaccosto.xhtml)
 * para el proceso diario de Cierre y Apertura de Cajas (SERVIRED / MULTIRED).
 */

module.exports = {
  LOGIN: {
    usernameField: '#idFormLogin\\:user',
    passwordField: '#idFormLogin\\:password',
    submitButton: '#idFormLogin\\:ingresar',
    homeForm: 'form#frmInicio',
  },

  NAV: {
    apuestasLink: '#frmInicio\\:j_idt37',
    apuestasText: 'Módulo de Apuestas',
    cierreMenuSelector: 'a[href*="cierrecajasdiariaszonaccosto.xhtml"]',
    cierreUrlPath: '/BusinessNET-WEB/XHTML/azar/procesoscaja/cierrecajasdiariaszonaccosto.xhtml',
    warningDialog: '#j_idt250',
    warningYesButton: '#j_idt252\\:j_idt258',
  },

  TABS: {
    cajasDiarias: '.ui-tabs-nav li a[href="#tbwCierrecajasdiarias:j_idt90"]',
    cajasDiariasPorZonas: '.ui-tabs-nav li a[href="#tbwCierrecajasdiarias:j_idt125"]',
    panelDiarias: '#tbwCierrecajasdiarias\\:j_idt90',
    panelZonas: '#tbwCierrecajasdiarias\\:j_idt125',
  },

  TAB1: {
    procesoContainer: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:smeProceso',
    procesoSelect: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:smeProceso_input',
    procesoValue: '35',
    procesoTextHint: '35-Cierre diario movimiento de caja diaria',
    zonaCodigoInput: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:txtCodigo',
    zonaLupaButton: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:j_idt105',
    zonaNombreInput: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:txtNombrezona',
    territoriosDialog: '#tbwCierrecajasdiarias\\:j_idt115',
    territoriosForm: '#tbwCierrecajasdiarias\\:Territorios',
    territoriosTable: '#tbwCierrecajasdiarias\\:Territorios\\:dtdGenericoDTO2',
    territoriosCodeFilter: '#tbwCierrecajasdiarias\\:Territorios\\:dtdGenericoDTO2\\:j_idt118\\:filter',
    fechaInput: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:Calendario_input',
    procesarButton: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:btnProcesar',
    limpiarButton: '#tbwCierrecajasdiarias\\:frmCajasDiariasCcosto\\:j_idt112',
  },

  TAB2_DAILY: {
    table: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:dtbPeriodoscajasdiarias',
    filterFechaIni: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:dtbPeriodoscajasdiarias\\:fechaIni\\:filter',
    filterFechaFin: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:dtbPeriodoscajasdiarias\\:j_idt134\\:filter',
    filterTipo: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:dtbPeriodoscajasdiarias\\:j_idt136\\:filter',
    filterEstado: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:dtbPeriodoscajasdiarias\\:j_idt138\\:filter',
    addButton: '#tbwCierrecajasdiarias\\:frmCajasdiariaszonas\\:CrearFechasCajas',
    editButtonSuffix: ':btnEditarPromociones',
    dialog: '#tbwCierrecajasdiarias\\:j_idt171',
    dialogForm: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona',
    dialogFechaIni: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:CalendarioIni_input',
    dialogFechaFin: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:CalendarioFin_input',
    dialogTipoContainer: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:smeTipoperiodo',
    dialogTipoSelect: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:smeTipoperiodo_input',
    dialogEstadoContainer: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:smeEstadoCajas',
    dialogEstadoSelect: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:smeEstadoCajas_input',
    dialogSaveButton: '#tbwCierrecajasdiarias\\:frmdlgCajasDiariasZona\\:btnGuardarZona',
  },

  TAB2_ZONES: {
    table: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:dtbCalendariocajasdiarias',
    filterZona: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:dtbCalendariocajasdiarias\\:j_idt197\\:filter',
    filterNombreZona: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:dtbCalendariocajasdiarias\\:j_idt199\\:filter',
    filterFecha: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:dtbCalendariocajasdiarias\\:j_idt201\\:filter',
    filterEstado: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:dtbCalendariocajasdiarias\\:j_idt203\\:filter',
    addButton: '#tbwCierrecajasdiarias\\:frmCalendariosCajas\\:btnAgregarPeriodoZona',
    editButtonSuffix: ':btnEditarPromociones',
    dialog: '#tbwCierrecajasdiarias\\:j_idt214',
    dialogForm: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas',
    dialogZonaInput: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:txtZona',
    dialogZonaLupa: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:j_idt224',
    dialogZonaNombre: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:j_idt226',
    territoriosDialog: '#tbwCierrecajasdiarias\\:j_idt240',
    territoriosForm: '#tbwCierrecajasdiarias\\:TerritoriosZonas',
    territoriosTable: '#tbwCierrecajasdiarias\\:TerritoriosZonas\\:dtdGenericoDTOzona',
    territoriosCodeFilter: '#tbwCierrecajasdiarias\\:TerritoriosZonas\\:dtdGenericoDTOzona\\:j_idt243\\:filter',
    dialogFechaInput: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:txdFechaCajaD_input',
    dialogEstadoContainer: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:smeEstadoCajas',
    dialogEstadoSelect: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:smeEstadoCajas_input',
    dialogSaveButton: '#tbwCierrecajasdiarias\\:frmdlgCalendariosCajas\\:btnGuardarZona',
  },

  STATE_VALUES: {
    ALL: ' ',
    ABIERTO: '1',
    CONGELADO: '2',
    CERRADO: '3',
  },

  PERIOD_TYPE_VALUES: {
    ALL: ' ',
    DIARIA: '1',
    RANGO: '2',
  },
};

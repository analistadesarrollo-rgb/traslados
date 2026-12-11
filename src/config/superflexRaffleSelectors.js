'use strict';

/**
 * Selectores y textos normalizados de SuperFlex 2.0 para el módulo
 * Rifas/Tómbolas (Solicitud de Rifas y Tómbolas y Aprobación de Rifas y Tómbolas).
 */

module.exports = {
  MENU: {
    root: 'PRODUCTO-SERVICIO',
    sub: 'RIFAS/TOMBOLAS',
    solicitud: 'Solicitud de Rifas y Tombolas',
    aprobacion: 'Aprobacion de Rifas y Tombolas',
    solicitudUrlRe: /\/solicitud-rifas-tombolas(?:[?#]|$)/i,
    formularioUrlRe: /\/solicitud-rifas-tombolas\/formulario/i,
    aprobacionUrlRe: /\/aprobacion-rifas-tombolas(?:[?#]|$)/i,
  },
  BUTTONS: {
    crear: 'Crear',
    consultar: 'Consultar',
    jerarquia: 'Configuración de Rifas y Tómbolas Por Jerarquía',
    premiacion: 'Configuración de Premiación',
    cantidadMinima: 'Configuración Cantidad Mínima de Venta Por Jerarquía',
    adicionar: 'Adicionar',
    confirmar: 'Confirmar',
    guardar: 'Guardar',
    actualizar: 'Actualizar',
    cancelar: 'Cancelar',
  },
  FORM: {
    nombrePlaceholder: 'Ingrese el nombre',
    nombreCortoPlaceholder: 'Ingrese el nombre corto',
    horaId: '#timeonly',
    valorPlaceholder: 'Ingrese el valor',
    cifrasPlaceholder: 'Ingrese las cifras',
    seriePlaceholder: 'Ingrese la serie',
    colillaPlaceholder: 'Ingrese la cantidad por colilla',
    cantNumPlaceholder: 'Ingrese la cantidad de números',
    posicionPlaceholder: 'Posición',
  },
  MESSAGES: {
    successSave: [
      'rifa creada con exito',
      'rifa actualizada correctamente',
      'creada con exito',
      'actualizada correctamente',
      'guardado correctamente',
      'exitosamente',
    ],
    successApprove: [
      'aprobada con exito',
      'aprobado correctamente',
      'solicitud aprobada',
      'aprobada correctamente',
      'aprobacion exitosa',
      'exitosamente',
    ],
  },
};

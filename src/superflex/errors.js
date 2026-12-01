'use strict';

/**
 * Jerarquía de errores específicos de la automatización de SuperFlex.
 */

class SuperFlexError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SuperFlexError';
    this.code = code;
    this.extra = extra;
  }
}

class SuperFlexNotConfiguredError extends SuperFlexError {
  constructor(message) {
    super('SUPERFLEX_NOT_CONFIGURED', message);
  }
}

class SuperFlexTrayUnavailableError extends SuperFlexError {
  constructor(message = 'El agente local superflex-tray-icon no está disponible.') {
    super('TRAY_UNAVAILABLE', message);
  }
}

class SuperFlexLoginFailedError extends SuperFlexError {
  constructor(message = 'No fue posible iniciar sesión en SuperFlex.') {
    super('LOGIN_FAILED', message);
  }
}

class SuperFlexSessionExpiredError extends SuperFlexError {
  constructor(message = 'La sesión de SuperFlex expiró y no se pudo recuperar.') {
    super('SESSION_EXPIRED', message);
  }
}

class SuperFlexDocumentNotFoundError extends SuperFlexError {
  constructor(document) {
    super(
      'DOCUMENT_NOT_FOUND',
      `El documento ${document} no existe o no fue encontrado en SuperFlex.`,
      { document }
    );
  }
}

class SuperFlexNoPaperAvailableError extends SuperFlexError {
  constructor(message = 'No hay papelería disponible para asignar.', extra = {}) {
    super('NO_PAPER_AVAILABLE', message, extra);
  }
}

class SuperFlexUnsupportedUnitError extends SuperFlexError {
  constructor(unit) {
    super(
      'UNSUPPORTED_UNIT',
      `El registro disponible tiene unidad de medida "${unit || 'desconocida'}", diferente a ROLLO o CAJA. Requiere revisión.`,
      { unit }
    );
  }
}

class SuperFlexAddFailedError extends SuperFlexError {
  constructor(message = 'No fue posible adicionar el registro de papelería en SuperFlex.') {
    super('ADD_FAILED', message);
  }
}

class SuperFlexSaveFailedError extends SuperFlexError {
  constructor(message = 'No fue posible guardar ni confirmar la asignación en SuperFlex.') {
    super('SAVE_FAILED', message);
  }
}

class SuperFlexUnreachableError extends SuperFlexError {
  constructor(message = 'SuperFlex no está accesible en este momento.') {
    super('SUPERFLEX_UNREACHABLE', message);
  }
}

module.exports = {
  SuperFlexError,
  SuperFlexNotConfiguredError,
  SuperFlexTrayUnavailableError,
  SuperFlexLoginFailedError,
  SuperFlexSessionExpiredError,
  SuperFlexDocumentNotFoundError,
  SuperFlexNoPaperAvailableError,
  SuperFlexUnsupportedUnitError,
  SuperFlexAddFailedError,
  SuperFlexSaveFailedError,
  SuperFlexUnreachableError,
};

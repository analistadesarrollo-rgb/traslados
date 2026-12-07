'use strict';

const config = require('../config');
const selectors = require('../config/selectors');
const logger = require('../logger').child('automation.shifts');
const { settle, waitMs } = require('./browser');

/**
 * Operaciones sobre HORARIOS de una persona dentro del sistema web real.
 *
 * Flujo real (confirmado con el usuario):
 *   1) Buscar persona por documento (Enter).
 *   2) Filtrar tabla por Fecha final = "null" (registros activos).
 *   3) Click en lápiz de la fila filtrada → modal de edición.
 *   4) En el modal: doble-click en campo sucursal → escribir código destino →
 *      Enter → Guardar → cerrar modal con X.
 */

function requireConfigured(selectorsObj, name) {
  const missing = Object.entries(selectorsObj).filter(
    ([k, v]) => v !== undefined && String(v).includes('{{')
  );
  if (missing.length > 0) {
    throw new Error(
      `Selectores no configurados (${name}): ${missing.map(([k]) => k).join(', ')}`
    );
  }
}

/**
 * Busca persona por documento.
 * @returns {Promise<{found:boolean, name?:string, cargo?:string, code?:string}>}
 */
async function searchPerson(page, document) {
  requireConfigured(selectors.SEARCH_SELECTORS, 'selectors.SEARCH_SELECTORS');
  const S = selectors.SEARCH_SELECTORS;
  const doc = String(document).trim();

  logger.info('Paso 1: Escribiendo documento');
  await page.waitForSelector(S.documentInput, { timeout: config.automation.timeoutMs, visible: true });
  await page.click(S.documentInput, { clickCount: 3 });
  await waitMs(500);
  await page.type(S.documentInput, doc, { delay: 80 });
  await waitMs(500);

  logger.info('Paso 2: Presionando Enter');
  await page.keyboard.press('Enter');

  logger.info('Paso 3: Esperando carga de la persona');
  try {
    await page.waitForFunction(
      () => {
        const url = window.location.href;
        if (url.includes('noautorizado')) return true;
        const el = document.getElementById('formHorariopersonas:txtNombre');
        return el && el.value && el.value.trim() !== '';
      },
      { timeout: 20000 }
    );
  } catch (_) {
    logger.warn('Timeout esperando nombre de persona');
  }
  await settle(page, 2000);

  const currentUrl = page.url();
  if (currentUrl.includes('noautorizado')) {
    logger.warn('Sesión perdida al cargar persona', { url: currentUrl });
    return { found: false, reason: 'session-retry' };
  }

  const info = await page.evaluate(() => {
    const g = (id) => {
      const el = document.getElementById(id);
      return el ? el.value : '';
    };
    return {
      name: g('formHorariopersonas:txtNombre'),
      cargo: g('formHorariopersonas:txtCargo'),
      code: g('formHorariopersonas:txtPrsDocumento'),
    };
  });

  if (!info.name || !info.name.trim()) {
    logger.warn('Nombre de persona vacío tras Enter', { document: doc });
    return { found: false };
  }

  logger.info('Persona seleccionada', { document: doc, name: info.name, cargo: info.cargo });
  return { found: true, name: info.name, cargo: info.cargo, code: info.code || doc };
}

/**
 * Filtra la tabla de horarios por "Fecha final" = "null" para encontrar registros activos.
 * Busca el campo de filtro debajo de la columna "Fecha final" y escribe "null".
 * @param {import('puppeteer').Page} page
 * @returns {Promise<{filtered:boolean, rowCount:number}>}
 */
async function filterByActiveShift(page) {
  logger.info('Filtrando tabla por Fecha final = null (horarios activos)');

  // Buscar el input de filtro de la columna Fecha final (thead > tr > th > input)
  const filterInput = await page.evaluate(() => {
    const table = document.querySelector('#formHorariopersonas\\:dtHorariopersona');
    if (!table) return null;
    const headers = table.querySelectorAll('thead th');
    for (const th of headers) {
      const text = th.textContent.trim().toLowerCase();
      if (text.includes('fecha final') || text.includes('fecha\nfinal')) {
        const input = th.querySelector('input[type="text"], input:not([type="hidden"])');
        if (input) return input.id;
      }
    }
    return null;
  });

  if (!filterInput) {
    logger.warn('No se encontró campo de filtro de Fecha final');
    return { filtered: false, rowCount: 0 };
  }

  logger.info('Campo de filtro de Fecha final encontrado', { filterInput });
  const sel = `#${filterInput.replace(/:/g, '\\:')}`;
  await page.waitForSelector(sel, { timeout: 5000, visible: true });
  await page.click(sel, { clickCount: 3 });
  await waitMs(300);
  await page.type(sel, 'null', { delay: 80 });
  await waitMs(500);
  await page.keyboard.press('Enter');
  await waitMs(2000);
  await settle(page, 3000);

  // Contar filas directas del tbody (excluyendo filas anidadas de panelGrid y fila vacía de PrimeFaces)
  const rowInfo = await page.evaluate(() => {
    const container = document.querySelector('#formHorariopersonas\\:dtHorariopersona_data');
    if (!container) return { rowCount: 0, originalBranch: null };
    const rows = Array.from(container.querySelectorAll(':scope > tr')).filter((tr) => {
      if (tr.classList.contains('ui-datatable-empty-message')) return false;
      const cells = tr.querySelectorAll(':scope > td');
      if (cells.length < 2) return false;
      if (tr.textContent.toLowerCase().includes('no se han encontrado')) return false;
      return true;
    });
    const firstCells = rows[0] ? rows[0].querySelectorAll(':scope > td') : null;
    const originalBranch = firstCells && firstCells.length > 1 ? firstCells[1].textContent.trim() : null;
    return { rowCount: rows.length, originalBranch };
  });

  logger.info('Filtrado completado', { rowCount: rowInfo.rowCount, originalBranch: rowInfo.originalBranch });
  return { filtered: true, rowCount: rowInfo.rowCount, originalBranch: rowInfo.originalBranch };
}

/**
 * Hace click en el ícono de lápiz (editar) de la primera fila de la tabla.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
async function clickEditIcon(page) {
  logger.info('Buscando ícono de lápiz en la primera fila');

  const result = await page.evaluate(() => {
    const container = document.querySelector('#formHorariopersonas\\:dtHorariopersona_data');
    if (!container) return { ok: false, error: 'table-not-found' };
    const firstRow = container.querySelector(':scope > tr:not(.ui-datatable-empty-message)');
    if (!firstRow) return { ok: false, error: 'no-rows' };

    const cells = firstRow.querySelectorAll('td');
    // El lápiz está en la penúltima columna
    const editCell = cells[cells.length - 2];
    if (!editCell) return { ok: false, error: 'edit-cell-not-found', totalCells: cells.length };

    // Buscar cualquier elemento clickeable
    const btn = editCell.querySelector('button, a, span, i, div');
    if (btn) {
      btn.click();
      return { ok: true, method: 'inner-element', tag: btn.tagName };
    }
    editCell.click();
    return { ok: true, method: 'cell-click' };
  });

  if (!result.ok) {
    logger.warn('No se pudo hacer click en lápiz', { error: result.error });
    return { ok: false, error: result.error };
  }

  logger.info('Click en lápiz realizado', { method: result.method });
  await waitMs(3000);
  return { ok: true };
}

/**
 * En el modo edición (después de click lápiz): doble-click en campo sucursal →
 * escribir código destino → Enter → Guardar → cerrar modal con X.
 * @param {import('puppeteer').Page} page
 * @param {string} branchCode  Código de la sucursal destino.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
async function editShiftBranch(page, branchCode) {
  logger.info('Editando sucursal del horario', { branchCode });

  await waitMs(2000);

  // 1) Buscar y doble-click en el campo de sucursal del modal de edición
  const found = await page.evaluate(() => {
    // Buscar input de sucursal en el diálogo de edición (formEditarHorario)
    const selectors = [
      '#formEditarHorario\\:txtSucursal',
      '#formEditarHorario input[id*="Sucursal"]',
      '#formEditarHorario input[id*="sucursal"]',
      '#formEditarHorario input[type="text"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null && !el.readOnly && !el.disabled) {
        el.focus();
        el.select();
        return { found: true, id: el.id };
      }
    }
    // Fallback: buscar en cualquier diálogo visible un input de texto no readonly
    const dialogs = document.querySelectorAll('.ui-dialog');
    for (const dialog of dialogs) {
      if (dialog.style.display === 'none') continue;
      const title = dialog.querySelector('.ui-dialog-title');
      if (title && (title.textContent.includes('Horario') || title.textContent.includes('sucursal'))) {
        const inputs = dialog.querySelectorAll('input[type="text"], input:not([type="hidden"]):not([type="checkbox"])');
        for (const inp of inputs) {
          if (inp.offsetParent !== null && !inp.readOnly && !inp.disabled) {
            inp.focus();
            inp.select();
            return { found: true, id: inp.id, method: 'fallback' };
          }
        }
      }
    }
    return { found: false };
  });

  if (!found.found) {
    logger.warn('No se encontró campo de sucursal en modal de edición');
    return { ok: false, error: 'edit-branch-field-not-found' };
  }
  logger.info('Campo de sucursal encontrado', { id: found.id });

  // 2) Triple-click para seleccionar todo el contenido
  const sel = `#${found.id.replace(/:/g, '\\:')}`;
  await page.click(sel, { clickCount: 3 });
  await waitMs(500);

  // 3) Escribir la sucursal destino
  await page.keyboard.press('Backspace');
  await waitMs(300);
  await page.type(sel, String(branchCode).trim(), { delay: 100 });
  await waitMs(1000);

  // 4) Enter para resolver la sucursal
  logger.info('Enter para resolver sucursal');
  await page.keyboard.press('Enter');
  await waitMs(4000);

  // 5) Click en Guardar
  logger.info('Click en Guardar');
  const saveClicked = await page.evaluate(() => {
    // Buscar botón Guardar en el diálogo de edición
    const selectors = [
      '#formEditarHorario\\:guardar',
      '#formEditarHorario button[id*="guardar"]',
      '#formEditarHorario button[id*="Guardar"]',
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) {
        btn.click();
        return true;
      }
    }
    // Fallback: cualquier botón "Guardar" visible
    const buttons = document.querySelectorAll('button');
    for (const btn of buttons) {
      if (btn.textContent.trim().toLowerCase() === 'guardar' && btn.offsetParent !== null) {
        btn.click();
        return true;
      }
    }
    return false;
  });

  if (saveClicked) {
    logger.info('Click en Guardar realizado');
  } else {
    logger.warn('No se encontró botón Guardar, intentando con Enter');
    await page.keyboard.press('Enter');
  }
  await waitMs(5000);

  // 6) Cerrar el modal con la X
  logger.info('Cerrando modal de edición');
  const closed = await page.evaluate(() => {
    const dialogs = document.querySelectorAll('.ui-dialog');
    for (const dialog of dialogs) {
      if (dialog.style.display === 'none') continue;
      const closeBtn = dialog.querySelector('.ui-dialog-titlebar-close');
      if (closeBtn && closeBtn.offsetParent !== null) {
        closeBtn.click();
        return { found: true };
      }
    }
    return { found: false };
  });

  if (closed.found) {
    logger.info('Modal de edición cerrado');
    await waitMs(3000);
  } else {
    logger.warn('No se encontró botón de cerrar modal');
  }

  return { ok: true };
}

/**
 * Cierra el horario activo y lo edita con la sucursal destino.
 * Flujo: filtrar por null en Fecha final → click lápiz → editar sucursal → Guardar → cerrar X.
 * @param {import('puppeteer').Page} page
 * @param {string} branchCode  Código de la sucursal destino.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
async function closeCurrentShift(page, branchCode) {
  // 1) Filtrar por Fecha final = null (registros activos)
  const filtered = await filterByActiveShift(page);
  if (!filtered.filtered) {
    return { ok: false, error: 'filter-failed' };
  }
  if (filtered.rowCount === 0) {
    return { ok: false, error: 'no-active-shift' };
  }
  if (filtered.rowCount > 1) {
    return { ok: false, error: 'multiple-active-shifts', rowCount: filtered.rowCount };
  }

  // 2) Click en lápiz de la primera fila
  const editClicked = await clickEditIcon(page);
  if (!editClicked.ok) {
    return { ok: false, error: editClicked.error };
  }

  // 3) Editar sucursal destino → Guardar → cerrar X
  const edited = await editShiftBranch(page, branchCode);
  if (!edited.ok) {
    return { ok: false, error: edited.error };
  }

  return { ok: true, originalBranch: filtered.originalBranch || null };
}

/**
 * Determina si un horario está ACTIVO (Fecha final vacía).
 * @param {string[]} cells  Arreglo de celdas de la fila
 * @returns {boolean}
 */
function isActiveHorario(cells) {
  const cfg = selectors.SHIFT_SELECTORS.shiftCells || {};
  const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  if (cfg.endDate === undefined) {
    throw new Error('Configure selectors.SHIFT_SELECTORS.shiftCells.endDate (columna Fecha final).');
  }
  const endDate = cells[cfg.endDate] !== undefined ? cells[cfg.endDate] : '';
  return !has(endDate);
}

/**
 * Verifica que el traslado se realizó correctamente.
 * Recarga la página, busca la persona y verifica que el horario activo
 * tenga la sucursal destino.
 * @param {import('puppeteer').Page} page
 * @param {string} document  Documento de la persona.
 * @param {string} expectedBranch  Código de sucursal destino esperado.
 * @returns {Promise<{verified:boolean, actualBranch?:string, error?:string}>}
 */
async function verifyTransfer(page, document, expectedBranch) {
  logger.info('Verificando traslado', { document, expectedBranch });

  // 1) Recargar la página
  logger.info('Recargando página');
  await page.reload({ waitUntil: 'networkidle2', timeout: 30000 });
  await waitMs(3000);

  // 2) Buscar persona por documento
  logger.info('Buscando persona para verificación');
  const persona = await searchPerson(page, document);
  if (!persona.found) {
    logger.warn('No se pudo encontrar persona para verificación');
    return { verified: false, error: 'person-not-found' };
  }
  await waitMs(1000);

  // 3) Filtrar por Fecha final = null (horario activo)
  const filtered = await filterByActiveShift(page);
  if (!filtered.filtered || filtered.rowCount === 0) {
    logger.warn('No se encontró horario activo para verificación');
    return { verified: false, error: 'no-active-shift' };
  }
  if (filtered.rowCount > 1) {
    logger.warn('Múltiples horarios activos encontrados en verificación', { rowCount: filtered.rowCount });
    return { verified: false, error: 'multiple-active-shifts' };
  }

  // 4) Leer la sucursal de la primera fila activa
  const actualBranch = await page.evaluate(() => {
    const container = document.querySelector('#formHorariopersonas\\:dtHorariopersona_data');
    if (!container) return null;
    const rows = Array.from(container.querySelectorAll(':scope > tr')).filter((tr) => {
      if (tr.classList.contains('ui-datatable-empty-message')) return false;
      const cells = tr.querySelectorAll(':scope > td');
      return cells.length >= 2 && !tr.textContent.toLowerCase().includes('no se han encontrado');
    });
    const firstRow = rows[0];
    if (!firstRow) return null;
    const cells = firstRow.querySelectorAll(':scope > td');
    // La sucursal está en la columna 1 (según shiftCells.branch)
    if (cells.length > 1) {
      return cells[1].textContent.trim();
    }
    return null;
  });

  if (!actualBranch) {
    logger.warn('No se pudo leer la sucursal del horario activo');
    return { verified: false, error: 'could-not-read-branch' };
  }

  logger.info('Sucursal verificada', { actualBranch, expectedBranch });

  // 5) Comparar
  if (actualBranch === String(expectedBranch).trim()) {
    logger.info('Verificación exitosa: sucursal coincide');
    return { verified: true, actualBranch };
  } else {
    logger.warn('Verificación fallida: sucursal no coincide', { actualBranch, expectedBranch });
    return { verified: false, actualBranch, error: 'branch-mismatch' };
  }
}

module.exports = {
  searchPerson,
  filterByActiveShift,
  clickEditIcon,
  editShiftBranch,
  closeCurrentShift,
  verifyTransfer,
  isActiveHorario,
  fmtDate,
};

/** Formatea una fecha como dd/mm/yyyy. */
function fmtDate(d) {
  const t = (n) => String(n).padStart(2, '0');
  return `${t(d.getDate())}/${t(d.getMonth() + 1)}/${d.getFullYear()}`;
}

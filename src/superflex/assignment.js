'use strict';

const config = require('../config');
const selectors = require('../config/superflexSelectors');
const logger = require('../logger').child('superflex.assignment');
const browser = require('./browser');
const session = require('./session');
const trayClient = require('./trayClient');
const errors = require('./errors');

function parseAvailableQuantity(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return null;
  const cleaned = s.replace(/\s+/g, '');

  // Formato con separador de miles (ej: 1.500 o 1,500)
  if (/^\d{1,3}([.,]\d{3})+$/.test(cleaned)) {
    const n = Number(cleaned.replace(/[.,]/g, ''));
    return Number.isFinite(n) ? n : null;
  }

  // Número entero o decimal (coma o punto)
  const normalized = cleaned.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function hasSufficientPaperQuantity(raw, minQuantity = 5) {
  const quantity = parseAvailableQuantity(raw);
  return {
    ok: quantity !== null && quantity >= minQuantity,
    quantity,
  };
}

/**
 * Regla pura de configuración de asignación según unidad de medida origen:
 *  - ROLLO -> mantener ROLLO, cantidad = 5
 *  - CAJA  -> cambiar a ROLLO, cantidad = 5
 *  - Otra  -> error UNSUPPORTED_UNIT (requiere revisión, no continuar)
 *
 * @param {string} unitOfMeasure
 * @param {number} [targetQuantity=5]
 */
function determineAssignmentConfig(unitOfMeasure, targetQuantity = 5) {
  const normalized = String(unitOfMeasure || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();

  if (normalized === 'ROLLO') {
    return {
      ok: true,
      sourceUnit: 'ROLLO',
      shouldChangeUnit: false,
      targetUnit: 'ROLLO',
      quantity: targetQuantity,
    };
  }
  if (normalized === 'CAJA') {
    return {
      ok: true,
      sourceUnit: 'CAJA',
      shouldChangeUnit: true,
      targetUnit: 'ROLLO',
      quantity: targetQuantity,
    };
  }
  return {
    ok: false,
    errorCode: 'UNSUPPORTED_UNIT',
    sourceUnit: normalized || String(unitOfMeasure || '').trim(),
  };
}

function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

async function clickByTextOrSelectors(page, candidateSelectors, labelText) {
  for (const sel of candidateSelectors || []) {
    const clicked = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || el.disabled) return false;
      el.click();
      return true;
    }, sel);
    if (clicked) return true;
  }

  const targetNorm = normText(labelText);
  return page.evaluate((target) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const els = Array.from(
      document.querySelectorAll(
        'a, button, span, li, div[role="menuitem"], input[type="button"], input[type="submit"]'
      )
    );
    // Primero coincidencia exacta
    for (const el of els) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const txt = normalize(el.innerText || el.value || el.textContent);
      if (txt === target) {
        el.click();
        return true;
      }
    }
    // Luego coincidencia parcial más específica (elemento hoja)
    const partial = els.filter((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const txt = normalize(el.innerText || el.value || el.textContent);
      return txt && txt.includes(target) && el.children.length <= 2;
    });
    if (partial.length > 0) {
      partial[partial.length - 1].click();
      return true;
    }
    return false;
  }, targetNorm);
}

async function navigateMenuPath(page) {
  for (const item of selectors.MENU.path) {
    const ok = await clickByTextOrSelectors(page, [], item);
    if (!ok) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró la opción de menú "${item}" en SuperFlex.`
      );
    }
    await browser.waitMs(350);
  }
  await browser.settle(page, 5000);
}

async function selectOptionByLabelOrValue(page, candidateSelectors, desiredText) {
  return page.evaluate(
    (sels, desired) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
      const target = normalize(desired);

      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        if (el.tagName === 'SELECT') {
          const opts = Array.from(el.options || []);
          const match =
            opts.find((o) => normalize(o.textContent) === target) ||
            opts.find((o) => normalize(o.value) === target) ||
            opts.find((o) => normalize(o.textContent).includes(target));
          if (!match) return { ok: false, reason: 'option-not-found' };
          el.value = match.value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('blur', { bubbles: true }));
          return {
            ok: true,
            selectedText: (match.textContent || '').trim(),
            selectedValue: match.value,
          };
        }

        el.focus();
        el.value = desired;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        return { ok: true, selectedText: desired, selectedValue: desired };
      }
      return { ok: false, reason: 'field-not-found' };
    },
    candidateSelectors,
    desiredText
  );
}

async function readPageMessages(page) {
  return page.evaluate(
    (errSels, msgCfg) => {
      const parts = [];
      for (const sel of errSels) {
        document.querySelectorAll(sel).forEach((el) => {
          const t = (el.innerText || '').trim();
          if (t) parts.push(t);
        });
      }
      const bodyText = document.body ? document.body.innerText : '';
      const lower = bodyText.toLowerCase();
      const hasSuccess = (msgCfg.successIndicators || []).some((ind) =>
        lower.includes(ind.toLowerCase())
      );
      const matchedNotFound = (msgCfg.notFoundIndicators || []).find((ind) =>
        lower.includes(ind.toLowerCase())
      );
      return {
        alerts: parts,
        hasSuccess,
        matchedNotFound: matchedNotFound || null,
        bodyText,
      };
    },
    selectors.LOGIN.errorIndicator,
    selectors.MESSAGES
  );
}

async function readAndSelectFirstAvailablePaper(page, minQuantity = 5) {
  const res = await page.evaluate(
    (tableSels, emptyIndicators, availableTitle) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();

      let targetTable = null;
      for (const sel of tableSels) {
        const candidates = Array.from(document.querySelectorAll(sel));
        for (const tbl of candidates) {
          const rect = tbl.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const headersText = Array.from(tbl.querySelectorAll('thead th, tr th'))
            .map((th) => normalize(th.innerText))
            .join(' | ');
          if (
            headersText.includes('unidad') ||
            headersText.includes('cantidad') ||
            headersText.includes('serie')
          ) {
            targetTable = tbl;
            break;
          }
        }
        if (targetTable) break;
      }

      if (!targetTable) {
        const bodyNorm = normalize(document.body ? document.body.innerText : '');
        const hasAvailableSection =
          bodyNorm.includes(normalize(availableTitle)) ||
          (emptyIndicators || []).some((ind) => bodyNorm.includes(normalize(ind)));
        return {
          found: false,
          reason: hasAvailableSection ? 'empty' : 'table-not-found',
        };
      }

      const headerCells = Array.from(
        targetTable.querySelectorAll('thead th, tr th')
      ).map((th) => normalize(th.innerText));

      const rows = Array.from(targetTable.querySelectorAll('tbody tr')).filter(
        (tr) => {
          const t = normalize(tr.innerText);
          if (!t) return false;
          if ((emptyIndicators || []).some((ind) => t.includes(normalize(ind)))) {
            return false;
          }
          return tr.querySelectorAll('td').length > 0;
        }
      );

      if (rows.length === 0) {
        return { found: false, reason: 'empty' };
      }

      const firstRow = rows[0];
      const cells = Array.from(firstRow.querySelectorAll('td')).map((td) =>
        (td.innerText || '').trim()
      );

      const findCol = (keywords, fallbackIdx) => {
        const idx = headerCells.findIndex((h) =>
          keywords.some((k) => h.includes(k))
        );
        return idx >= 0 ? idx : fallbackIdx;
      };

      const unitIdx = findCol(['unidad'], 3);
      const qtyIdx = findCol(['cantidad'], 4);
      const serieIdx = findCol(['serie'], 5);
      const initIdx = findCol(['inicial'], 6);
      const finalIdx = findCol(['final'], 7);
      const tipoIdx = findCol(['tipo'], 2);

      return {
        found: true,
        rowCount: rows.length,
        record: {
          tipoPapeleria: cells[tipoIdx] || '',
          unitDetected: cells[unitIdx] || '',
          availableQuantity: cells[qtyIdx] || '',
          serieAlf: cells[serieIdx] || '',
          numeroInicial: cells[initIdx] || '',
          numeroFinal: cells[finalIdx] || '',
        },
      };
    },
    selectors.FORM.availableTableSelectors,
    selectors.MESSAGES.emptyTableIndicators,
    selectors.FORM.availableSectionTitle
  );

  if (!res.found) return res;

  const qtyCheck = hasSufficientPaperQuantity(
    res.record.availableQuantity,
    minQuantity
  );
  if (!qtyCheck.ok) {
    return {
      found: true,
      insufficientQuantity: true,
      parsedQuantity: qtyCheck.quantity,
      record: res.record,
    };
  }

  // Seleccionar el primer registro completo solo cuando la cantidad disponible >= minQuantity
  await page.evaluate((tableSels, emptyIndicators) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    for (const sel of tableSels) {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const tbl of candidates) {
        const rect = tbl.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const headersText = Array.from(tbl.querySelectorAll('thead th, tr th'))
          .map((th) => normalize(th.innerText))
          .join(' | ');
        if (
          !headersText.includes('unidad') &&
          !headersText.includes('cantidad') &&
          !headersText.includes('serie')
        ) {
          continue;
        }
        const rows = Array.from(tbl.querySelectorAll('tbody tr')).filter((tr) => {
          const t = normalize(tr.innerText);
          if (!t) return false;
          if ((emptyIndicators || []).some((ind) => t.includes(normalize(ind)))) {
            return false;
          }
          return tr.querySelectorAll('td').length > 0;
        });
        if (rows.length > 0) {
          const firstRow = rows[0];
          const radioOrCheck = firstRow.querySelector(
            'input[type="radio"], input[type="checkbox"]'
          );
          if (radioOrCheck) radioOrCheck.click();
          firstRow.click();
          return;
        }
      }
    }
  }, selectors.FORM.availableTableSelectors, selectors.MESSAGES.emptyTableIndicators);

  return res;
}

async function fillQuantity(page, quantity) {
  const qtySel = await session.firstVisibleSelector(
    page,
    selectors.FORM.quantitySelectors
  );
  if (!qtySel) {
    throw new errors.SuperFlexAddFailedError(
      'No se encontró el campo Cantidad (*) en Datos de asignación.'
    );
  }
  await page.click(qtySel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(qtySel, String(quantity), { delay: 30 });
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    }
  }, qtySel);
}

async function clickOutsideFields(page) {
  await page.evaluate((sels) => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) {
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        el.click();
        return;
      }
    }
  }, selectors.FORM.blurTargetSelectors);
}

async function countAddedRows(page) {
  return page.evaluate((sels) => {
    for (const sel of sels) {
      const rows = Array.from(document.querySelectorAll(sel)).filter((tr) => {
        const txt = (tr.innerText || '').trim().toLowerCase();
        return txt && !txt.includes('no se han encontrado') && !txt.includes('sin registros');
      });
      if (rows.length > 0) return rows.length;
    }
    return 0;
  }, selectors.FORM.addedRowsSelectors);
}

function validateWorkerConfig(workerCfg, url) {
  if (!url || !workerCfg.user || !workerCfg.password) {
    throw new errors.SuperFlexNotConfiguredError(
      'Faltan SUPERFLEX_URL, SUPERFLEX_USER o SUPERFLEX_PASSWORD en la configuración del entorno.'
    );
  }
}

/**
 * Ejecuta el procedimiento completo de asignación de papelería (5 ROLLOS) en SuperFlex.
 */
async function executeAssignment({ document, requestId = null, deps = {} }) {
  const workerCfg = deps.workerCfg || config.superflex.worker;
  const url = deps.url || config.superflex.url;
  const tray = deps.trayClient || trayClient;
  const brw = deps.browser || browser;
  const targetQty = config.superflex.assignQuantity || 5;
  const company = workerCfg.company || 'SUPERFLEX';

  let page = null;
  let mac = null;

  try {
    validateWorkerConfig(workerCfg, url);

    // 0) Verificar superflex-tray-icon.jar y MAC asignada al contenedor
    const macInfo = await tray.getMacInfo();
    if (!macInfo.reachable || !macInfo.mac) {
      throw new errors.SuperFlexTrayUnavailableError(
        `No fue posible obtener la dirección MAC desde superflex-tray-icon.jar (${macInfo.error || 'sin respuesta'}).`
      );
    }
    mac = macInfo.mac;

    logger.info('Iniciando asignación en SuperFlex', {
      requestId,
      company,
      document,
      mac,
    });

    page = await brw.getPage();

    // 1) Sesión (reutiliza sesión activa o inicia sesión)
    const loginRes = await session.ensureLoggedIn(page, {
      url,
      user: workerCfg.user,
      password: workerCfg.password,
      timeoutMs: workerCfg.timeoutMs,
    });
    if (!loginRes.ok) {
      throw new errors.SuperFlexLoginFailedError(loginRes.error);
    }

    // 2) Navegar por el menú: Producto-servicio -> Administración De Papelería -> 5-asignar Papelería
    try {
      await navigateMenuPath(page);
    } catch (navErr) {
      // Si la sesión expiró justo al navegar, intentar re-login 1 vez
      if (await session.isLoginPage(page)) {
        logger.warn('Sesión expirada al navegar menú; reintentando login', {
          requestId,
          company,
        });
        const retryLogin = await session.ensureLoggedIn(page, {
          url,
          user: workerCfg.user,
          password: workerCfg.password,
          timeoutMs: workerCfg.timeoutMs,
        });
        if (!retryLogin.ok) {
          throw new errors.SuperFlexSessionExpiredError(retryLogin.error);
        }
        await navigateMenuPath(page);
      } else {
        throw navErr;
      }
    }

    // 3) Botón Crear
    const createClicked = await clickByTextOrSelectors(
      page,
      selectors.MENU.createButtonSelectors,
      selectors.MENU.createButtonText
    );
    if (!createClicked) {
      throw new errors.SuperFlexError(
        'CREATE_BUTTON_NOT_FOUND',
        'No se encontró el botón Crear en 5-asignar Papelería.'
      );
    }
    await brw.waitMs(500);

    // Tipo movimientos (*) = OFICINA - USUARIO
    const movRes = await selectOptionByLabelOrValue(
      page,
      selectors.FORM.movementTypeSelectors,
      selectors.FORM.movementTypeValue
    );
    if (!movRes.ok) {
      throw new errors.SuperFlexError(
        'MOVEMENT_TYPE_ERROR',
        `No se pudo seleccionar Tipo movimientos "${selectors.FORM.movementTypeValue}".`
      );
    }
    await brw.waitMs(250);

    // Destino (*) = documento + ENTER
    const destSel = await session.firstVisibleSelector(
      page,
      selectors.FORM.destinationSelectors
    );
    if (!destSel) {
      throw new errors.SuperFlexError(
        'DESTINATION_NOT_FOUND',
        'No se encontró el campo Destino (*) en el formulario.'
      );
    }
    await page.click(destSel, { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await page.type(destSel, String(document).trim(), { delay: 30 });
    await page.keyboard.press('Enter');
    await brw.waitMs(800);
    await brw.settle(page, 5000);

    // Verificar si SuperFlex reportó que el documento no existe
    const afterEnterMsgs = await readPageMessages(page);
    if (afterEnterMsgs.matchedNotFound || afterEnterMsgs.alerts.some((a) => /no existe|no encontrado/i.test(a))) {
      throw new errors.SuperFlexDocumentNotFoundError(document);
    }

    // 4) Listado Papelería Disponible -> validar registros y cantidad >= 5 antes de asignar
    const paperRes = await readAndSelectFirstAvailablePaper(page, targetQty);
    if (!paperRes.found) {
      if (paperRes.reason === 'empty') {
        throw new errors.SuperFlexNoPaperAvailableError();
      }
      throw new errors.SuperFlexDocumentNotFoundError(document);
    }

    const record = paperRes.record;
    const qtyCheck = hasSufficientPaperQuantity(
      record.availableQuantity,
      targetQty
    );
    if (paperRes.insufficientQuantity || !qtyCheck.ok) {
      logger.warn('Papelería disponible insuficiente para asignar', {
        requestId,
        company,
        document,
        availableQuantity: record.availableQuantity,
        requiredQuantity: targetQty,
      });
      throw new errors.SuperFlexNoPaperAvailableError();
    }
    await brw.waitMs(400);
    const unitCfg = determineAssignmentConfig(record.unitDetected, targetQty);
    if (!unitCfg.ok) {
      throw new errors.SuperFlexUnsupportedUnitError(record.unitDetected);
    }

    // 5) Datos de asignación: ROLLO (sin cambio) o CAJA -> cambiar a ROLLO; Cantidad = 5
    if (unitCfg.shouldChangeUnit) {
      const unitChange = await selectOptionByLabelOrValue(
        page,
        selectors.FORM.unitSelectors,
        unitCfg.targetUnit
      );
      if (!unitChange.ok || !String(unitChange.selectedText || '').toUpperCase().includes('ROLLO')) {
        throw new errors.SuperFlexAddFailedError(
          'No fue posible cambiar Unidad de medida de CAJA a ROLLO.'
        );
      }
      await brw.waitMs(250);
    }

    await fillQuantity(page, unitCfg.quantity);
    await brw.waitMs(250);

    // 6) Clic fuera -> Adicionar -> verificar agregado -> Guardar -> validar confirmación
    await clickOutsideFields(page);
    await brw.waitMs(300);

    const beforeAdded = await countAddedRows(page);
    const addClicked = await clickByTextOrSelectors(
      page,
      selectors.FORM.addButtonSelectors,
      selectors.FORM.addButtonText
    );
    if (!addClicked) {
      throw new errors.SuperFlexAddFailedError('No se encontró el botón Adicionar.');
    }
    await brw.waitMs(600);

    const addMsgs = await readPageMessages(page);
    if (addMsgs.alerts.length > 0 && addMsgs.alerts.some((a) => /error|inválid|invalid/i.test(a))) {
      throw new errors.SuperFlexAddFailedError(addMsgs.alerts.join(' | '));
    }

    const afterAdded = await countAddedRows(page);
    if (afterAdded <= beforeAdded && afterAdded === 0) {
      throw new errors.SuperFlexAddFailedError(
        'No se pudo confirmar que el registro se agregó al listado tras pulsar Adicionar.'
      );
    }

    const saveClicked = await clickByTextOrSelectors(
      page,
      selectors.FORM.saveButtonSelectors,
      selectors.FORM.saveButtonText
    );
    if (!saveClicked) {
      throw new errors.SuperFlexSaveFailedError('No se encontró el botón Guardar.');
    }
    await brw.waitMs(900);
    await brw.settle(page, 6000);

    const saveMsgs = await readPageMessages(page);
    if (saveMsgs.alerts.length > 0 && saveMsgs.alerts.some((a) => /error|fall|no fue posible/i.test(a))) {
      throw new errors.SuperFlexSaveFailedError(saveMsgs.alerts.join(' | '));
    }
    if (!saveMsgs.hasSuccess) {
      throw new errors.SuperFlexSaveFailedError(
        'SuperFlex no mostró mensaje de confirmación tras pulsar Guardar.'
      );
    }

    logger.info('Asignación SuperFlex completada', {
      requestId,
      company,
      document,
      mac,
      unitDetected: unitCfg.sourceUnit,
      quantityAssigned: unitCfg.quantity,
    });

    return {
      ok: true,
      company,
      document: String(document).trim(),
      mac,
      paper: {
        tipoPapeleria: record.tipoPapeleria,
        unitDetected: unitCfg.sourceUnit,
        targetUnit: unitCfg.targetUnit,
        quantityAssigned: unitCfg.quantity,
        serieAlf: record.serieAlf,
        numeroInicial: record.numeroInicial,
        numeroFinal: record.numeroFinal,
      },
    };
  } catch (err) {
    if (page) {
      await brw.captureEvidence(page, err.code || 'error').catch(() => null);
    }
    if (err instanceof errors.SuperFlexError) {
      logger.warn('Error controlado en SuperFlex', {
        requestId,
        company,
        document,
        code: err.code,
        message: err.message,
      });
      return {
        ok: false,
        company,
        mac,
        errorCode: err.code,
        error: err.message,
      };
    }
    const msg = String((err && err.message) || err);
    if (/net::ERR|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|navigation/i.test(msg)) {
      return {
        ok: false,
        company,
        mac,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `SuperFlex no está accesible: ${msg}`,
      };
    }
    logger.error('Error inesperado en automatización SuperFlex', {
      requestId,
      company,
      document,
      error: msg,
    });
    return {
      ok: false,
      company,
      mac,
      errorCode: 'UNEXPECTED',
      error: `Error inesperado en SuperFlex: ${msg}`,
    };
  }
}

module.exports = {
  parseAvailableQuantity,
  hasSufficientPaperQuantity,
  determineAssignmentConfig,
  executeAssignment,
};

'use strict';

const config = require('../config');
const selectors = require('../config/superflexSelectors');
const logger = require('../logger').child('superflex.assignment');
const browser = require('./browser');
const session = require('./session');
const trayClient = require('./trayClient');
const errors = require('./errors');
const inventoryCalculator = require('./inventoryCalculator');
const { normText } = require('./domHelpers');

function parseAvailableQuantity(raw) {
  return inventoryCalculator.parseQuantity(raw);
}

function hasSufficientPaperQuantity(raw, minQuantity = 5, unitOfMeasure = null) {
  const quantity = parseAvailableQuantity(raw);
  const unit = String(unitOfMeasure || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
  // Una CAJA contiene varios rollos: basta con al menos 1 caja disponible.
  const effectiveMin = unit === 'CAJA' ? 1 : minQuantity;
  return {
    ok: quantity !== null && quantity >= effectiveMin,
    quantity,
    requiredQuantity: effectiveMin,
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

/**
 * Verifica si una cadena corresponde a un texto visible.
 */
async function isTextVisible(page, text) {
  const target = normText(text);
  return page.evaluate((t) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    return Array.from(document.querySelectorAll('a, button')).some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && normalize(el.innerText) === t;
    });
  }, target);
}

async function clickByTextOrSelectors(page, candidateSelectors, labelText) {
  for (const sel of candidateSelectors || []) {
    const clicked = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      if (
        rect.width === 0 ||
        rect.height === 0 ||
        el.disabled ||
        el.classList.contains('p-disabled')
      ) {
        return false;
      }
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

    // Priorizar <a> y <button> visibles (en PrimeNG el handler vive en <a>, no en <li>)
    const primary = Array.from(
      document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')
    );
    for (const el of primary) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || el.disabled) continue;
      const txt = normalize(el.innerText || el.value || el.textContent);
      if (txt === target) {
        el.click();
        return true;
      }
    }
    for (const el of primary) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || el.disabled) continue;
      const txt = normalize(el.innerText || el.value || el.textContent);
      if (txt && txt.includes(target)) {
        el.click();
        return true;
      }
    }

    // Fallback a otros elementos interactivos (mock / menús alternativos)
    const secondary = Array.from(
      document.querySelectorAll('span, li, div[role="menuitem"]')
    );
    for (const el of secondary) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const txt = normalize(el.innerText || el.textContent);
      if (txt === target) {
        el.click();
        return true;
      }
    }
    return false;
  }, targetNorm);
}

async function navigateMenuPath(page) {
  // Si la sesión persistente quedó dentro de /crear-datos, cancelar para empezar limpio
  if (/\/crear-datos/i.test(page.url() || '')) {
    await clickByTextOrSelectors(page, [], 'Cancelar').catch(() => false);
    await browser.waitMs(800);
  }

  // Si ya estamos en la pantalla de asignación y el botón Crear es visible, no reabrir el menú
  const alreadyOnAssign =
    /\/asignar-papeleria(?:[?#]|$)/i.test(page.url() || '') &&
    (await isTextVisible(page, selectors.MENU.createButtonText));
  if (alreadyOnAssign) {
    return;
  }

  const [rootMenu, subMenu, leafMenu] = selectors.MENU.path;

  // En sesiones reutilizadas el submenú puede seguir expandido: si la hoja ya está
  // visible, ir directo a ella sin colapsar el menú padre.
  if (await isTextVisible(page, leafMenu)) {
    const okLeaf = await clickByTextOrSelectors(page, [], leafMenu);
    if (okLeaf) {
      await waitForCreateButton(page);
      return;
    }
  }

  if (await isTextVisible(page, subMenu)) {
    const okSub = await clickByTextOrSelectors(page, [], subMenu);
    if (!okSub) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró la opción de menú "${subMenu}" en SuperFlex.`
      );
    }
    await browser.waitMs(800);
    const okLeaf = await clickByTextOrSelectors(page, [], leafMenu);
    if (!okLeaf) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró la opción de menú "${leafMenu}" en SuperFlex.`
      );
    }
    await waitForCreateButton(page);
    return;
  }

  for (const item of [rootMenu, subMenu, leafMenu]) {
    await page
      .waitForFunction(
        (targetText) => {
          const normalize = (v) =>
            String(v || '')
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          const t = normalize(targetText);
          return Array.from(document.querySelectorAll('a, button, span, li')).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && normalize(el.innerText) === t;
          });
        },
        { timeout: 6000 },
        item
      )
      .catch(() => {});

    const ok = await clickByTextOrSelectors(page, [], item);
    if (!ok) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró la opción de menú "${item}" en SuperFlex.`
      );
    }
    await browser.waitMs(900);
  }
  await waitForCreateButton(page);
}

async function waitForCreateButton(page) {
  await page
    .waitForFunction(
      (btnText, btnSels) => {
        const normalize = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const t = normalize(btnText);
        if (
          (btnSels || []).some((s) => {
            const el = document.querySelector(s);
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })
        ) {
          return true;
        }
        return Array.from(document.querySelectorAll('button, a')).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && normalize(el.innerText) === t;
        });
      },
      { timeout: 10000 },
      selectors.MENU.createButtonText,
      selectors.MENU.createButtonSelectors
    )
    .catch(() => {});
  await browser.settle(page, 4000);
}

async function selectNativeOrPrimeDropdown(
  page,
  nativeSelectors,
  desiredText,
  matcherHints = []
) {
  // 1) Intentar primero <select> nativo visible (mock / formularios HTML simples)
  const nativeRes = await page.evaluate(
    (sels, desired) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
      const target = normalize(desired);

      for (const sel of sels || []) {
        const el = document.querySelector(sel);
        if (!el || el.tagName !== 'SELECT') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const opts = Array.from(el.options || []);
        const match =
          opts.find((o) => normalize(o.textContent) === target) ||
          opts.find((o) => normalize(o.value) === target) ||
          opts.find((o) => normalize(o.textContent).includes(target));
        if (!match) return { foundSelect: true, ok: false, reason: 'option-not-found' };
        el.value = match.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        return {
          foundSelect: true,
          ok: true,
          selectedText: (match.textContent || '').trim(),
        };
      }
      return { foundSelect: false };
    },
    nativeSelectors,
    desiredText
  );

  if (nativeRes.foundSelect) {
    return nativeRes;
  }

  // 2) Flujo PrimeNG <p-dropdown>
  const opened = await page.evaluate((hints) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();

    const dropdowns = Array.from(document.querySelectorAll('p-dropdown')).filter((dd) => {
      const r = dd.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      if (dd.classList.contains('p-disabled') || dd.querySelector('.p-disabled')) {
        return false;
      }
      return true;
    });

    if (dropdowns.length === 0) return { ok: false, reason: 'dropdown-not-found' };

    let target = null;
    for (const h of hints || []) {
      const hn = normalize(h);
      target = dropdowns.find((dd) => normalize(dd.innerText).includes(hn));
      if (target) break;
    }
    if (!target) {
      target = dropdowns[0];
    }

    const prevText = (target.innerText || '').trim();
    const trigger = target.querySelector('.p-dropdown-trigger, .p-dropdown-label') || target;
    trigger.click();
    return { ok: true, prevText };
  }, matcherHints);

  if (!opened.ok) {
    return { ok: false, reason: opened.reason || 'dropdown-not-found' };
  }

  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('.p-dropdown-item, li[role="option"], p-dropdownitem li')
          .length > 0,
      { timeout: 4000 }
    )
    .catch(() => {});
  await browser.waitMs(250);

  const pickRes = await page.evaluate((desired) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const target = normalize(desired);
    const items = Array.from(
      document.querySelectorAll('.p-dropdown-item, li[role="option"], p-dropdownitem li')
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    const match =
      items.find((li) => normalize(li.innerText) === target) ||
      items.find((li) => normalize(li.innerText).includes(target));

    if (!match) {
      return {
        ok: false,
        reason: 'option-not-found',
        available: items.map((i) => i.innerText.trim()),
      };
    }
    match.click();
    return { ok: true, selectedText: (match.innerText || '').trim() };
  }, desiredText);

  await browser.waitMs(500);
  return pickRes;
}

async function dismissToasts(page) {
  const closed = await page
    .evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('.p-toast-icon-close'));
      let count = 0;
      for (const btn of buttons) {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          btn.click();
          count += 1;
        }
      }
      return count;
    })
    .catch(() => 0);
  if (closed > 0) {
    await browser.waitMs(250);
  }
}

async function waitForSpinnerGone(page, timeoutMs = 8000) {
  await page
    .waitForFunction(
      () => {
        const spinners = Array.from(
          document.querySelectorAll(
            '.p-progress-spinner, .p-progress-spinner-svg, p-progressspinner, .p-blockui, .ngx-spinner-overlay, .loading-overlay, .spinner-border'
          )
        );
        return !spinners.some((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
        });
      },
      { timeout: timeoutMs }
    )
    .catch(() => {});
}

async function readPageMessages(page) {
  return page.evaluate(
    (errSels, successSels, msgCfg) => {
      const alerts = [];
      const seenAlerts = new Set();
      for (const sel of errSels) {
        document.querySelectorAll(sel).forEach((el) => {
          const t = (el.innerText || '').trim();
          if (t && !seenAlerts.has(t)) {
            seenAlerts.add(t);
            alerts.push(t);
          }
        });
      }
      const successAlerts = [];
      for (const sel of successSels) {
        document.querySelectorAll(sel).forEach((el) => {
          const t = (el.innerText || '').trim();
          if (t) successAlerts.push(t);
        });
      }
      const toastTexts = Array.from(
        document.querySelectorAll('.p-toast-message, .p-message')
      )
        .map((el) => (el.innerText || '').trim())
        .filter(Boolean);

      const bodyText = document.body ? document.body.innerText : '';
      const toastLower = toastTexts.join('\n').toLowerCase();
      const lower = (bodyText + '\n' + toastLower).toLowerCase();
      const hasSuccess =
        successAlerts.length > 0 ||
        (msgCfg.successIndicators || []).some((ind) =>
          toastLower.includes(ind.toLowerCase())
        );
      const matchedNotFound = (msgCfg.notFoundIndicators || []).find((ind) =>
        lower.includes(ind.toLowerCase())
      );
      return {
        alerts,
        successAlerts,
        toastTexts,
        hasSuccess,
        matchedNotFound: matchedNotFound || null,
        bodyText,
      };
    },
    selectors.LOGIN.errorIndicator,
    selectors.LOGIN.successToastIndicator || [],
    selectors.MESSAGES
  );
}

function createPaperListTracker(page) {
  const state = {
    seen: false,
    httpStatus: null,
    authError: false,
    httpError: false,
    parseError: false,
    records: null,
    totalRegistros: null,
    incompletePagination: false,
  };
  const pending = new Set();
  let waiters = [];
  let attached = false;

  const notifyWaiters = () => {
    if (pending.size > 0 || !state.seen) return;
    const list = waiters;
    waiters = [];
    for (const fn of list) fn();
  };

  const onResponse = (res) => {
    try {
      const resUrl = typeof res.url === 'function' ? String(res.url() || '') : '';
      if (!resUrl.includes('consultar-papeleria')) return;

      const task = (async () => {
        const status = typeof res.status === 'function' ? Number(res.status()) : 200;
        state.seen = true;
        state.httpStatus = status;

        if (status === 401 || status === 403) {
          state.authError = true;
          state.httpError = true;
          state.records = null;
          return;
        }
        if (status >= 400) {
          state.httpError = true;
          state.records = null;
          return;
        }

        const data = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (data && Array.isArray(data.listado)) {
          state.authError = false;
          state.httpError = false;
          state.parseError = false;
          state.records = data.listado.map((item) => ({
            tipoPapeleria: (item.tipoPapeleria && item.tipoPapeleria.nombre) || '',
            unitDetected: (item.unidadMedida && item.unidadMedida.nombre) || '',
            availableQuantity: item.cantidad,
            serieAlf: item.serieAlfanumerica || '',
            numeroInicial: item.serieNumericaInicial || '',
            numeroFinal: item.serieNumericaFinal || '',
          }));
          const rawTotal = data.totalRegistros ?? data.totalElements ?? data.total ?? null;
          const totalNum =
            rawTotal === null || rawTotal === undefined || rawTotal === ''
              ? null
              : Number(rawTotal);
          state.totalRegistros = Number.isFinite(totalNum) ? totalNum : null;
          state.incompletePagination =
            state.totalRegistros !== null && state.totalRegistros > state.records.length;
        } else {
          state.parseError = true;
        }
      })().finally(() => {
        pending.delete(task);
        notifyWaiters();
      });

      pending.add(task);
    } catch {
      // ignorar errores leyendo listado pasivo
    }
  };

  if (page && typeof page.on === 'function') {
    page.on('response', onResponse);
    attached = true;
  }

  async function waitForResponse(timeoutMs = 10000) {
    if (!attached) return state;
    if (state.seen && pending.size === 0) return state;
    let timer = null;
    let waiterFn = null;
    try {
      await Promise.race([
        new Promise((resolve) => {
          waiterFn = resolve;
          waiters.push(waiterFn);
        }),
        new Promise((resolve) => {
          timer = setTimeout(resolve, Math.max(0, Number(timeoutMs) || 0));
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (waiterFn) {
        waiters = waiters.filter((fn) => fn !== waiterFn);
      }
    }
    if (pending.size > 0) {
      await Promise.allSettled(Array.from(pending));
    }
    return state;
  }

  async function detach() {
    if (attached && page && typeof page.off === 'function') {
      page.off('response', onResponse);
      attached = false;
    }
    if (pending.size > 0) {
      await Promise.allSettled(Array.from(pending));
    }
  }

  return {
    state,
    waitForResponse,
    detach,
  };
}

async function readAvailablePaperTableOnly(page) {
  return page.evaluate(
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
            headersText.includes('fecha de ingreso') ||
            (headersText.includes('unidad') &&
              headersText.includes('cantidad') &&
              headersText.includes('serie'))
          ) {
            targetTable = tbl;
            break;
          }
        }
        if (targetTable) break;
      }

      if (!targetTable) {
        const bodyNorm = normalize(document.body ? document.body.innerText : '');
        const hasExplicitEmpty = (emptyIndicators || []).some((ind) =>
          bodyNorm.includes(normalize(ind))
        );
        return {
          found: false,
          reason: hasExplicitEmpty ? 'empty' : 'table-not-found',
          explicitEmpty: hasExplicitEmpty,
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
        const tblNorm = normalize(targetTable.innerText || '');
        const hasExplicitEmpty = (emptyIndicators || []).some((ind) =>
          tblNorm.includes(normalize(ind))
        );
        return {
          found: false,
          reason: 'empty',
          explicitEmpty: hasExplicitEmpty,
          allRecords: [],
        };
      }

      const findCol = (keywords, fallbackIdx) => {
        const idx = headerCells.findIndex((h) =>
          keywords.some((k) => h.includes(k))
        );
        return idx >= 0 ? idx : fallbackIdx;
      };

      const unitIdx = findCol(['unidad'], 4);
      const qtyIdx = findCol(['cantidad'], 5);
      const serieIdx = findCol(['serie'], 6);
      const initIdx = findCol(['inicial'], 7);
      const finalIdx = findCol(['final'], 8);
      const tipoIdx = findCol(['tipo'], 3);

      const allRecords = rows.map((row) => {
        const cells = Array.from(row.querySelectorAll('td')).map((td) => {
          const innerDiv = td.querySelector('.celdas-alineadas-izquierda');
          if (innerDiv) return (innerDiv.innerText || innerDiv.textContent || '').trim();
          return (td.innerText || td.textContent || '').trim();
        });
        return {
          tipoPapeleria: cells[tipoIdx] || '',
          unitDetected: cells[unitIdx] || '',
          availableQuantity: cells[qtyIdx] || '',
          serieAlf: cells[serieIdx] || '',
          numeroInicial: cells[initIdx] || '',
          numeroFinal: cells[finalIdx] || '',
        };
      });

      return {
        found: true,
        rowCount: rows.length,
        record: allRecords[0],
        allRecords,
      };
    },
    selectors.FORM.availableTableSelectors,
    selectors.MESSAGES.emptyTableIndicators,
    selectors.FORM.availableSectionTitle
  );
}

async function readAndSelectFirstAvailablePaper(page, minQuantity = 5) {
  const res = await readAvailablePaperTableOnly(page);

  if (!res.found) return res;

  const allRecords = res.allRecords || [res.record].filter(Boolean);
  let selectedIdx = -1;
  let firstValidUnitRec = null;
  let firstValidQtyCheck = null;
  for (let i = 0; i < allRecords.length; i += 1) {
    const rec = allRecords[i];
    const unitCfg = determineAssignmentConfig(rec.unitDetected, minQuantity);
    const qtyCheck = hasSufficientPaperQuantity(
      rec.availableQuantity,
      minQuantity,
      rec.unitDetected
    );
    if (unitCfg.ok && !firstValidUnitRec) {
      firstValidUnitRec = rec;
      firstValidQtyCheck = qtyCheck;
    }
    if (unitCfg.ok && qtyCheck.ok) {
      selectedIdx = i;
      break;
    }
  }

  if (selectedIdx === -1) {
    if (firstValidUnitRec) {
      return {
        found: true,
        insufficientQuantity: true,
        parsedQuantity: firstValidQtyCheck.quantity,
        record: firstValidUnitRec,
        allRecords,
      };
    }
    return {
      found: true,
      rowCount: res.rowCount,
      record: allRecords[0],
      allRecords,
    };
  }

  const chosenRecord = allRecords[selectedIdx];

  // Seleccionar el registro válido encontrado (PrimeNG p-tableradiobutton o fila HTML)
  await page.evaluate((tableSels, emptyIndicators, rowIdx) => {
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
          !headersText.includes('fecha de ingreso') &&
          !(headersText.includes('unidad') && headersText.includes('cantidad'))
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
        if (rows.length > rowIdx) {
          const targetRow = rows[rowIdx];
          const radioOrCheck = targetRow.querySelector(
            '.p-radiobutton-box, .p-checkbox-box, input[type="radio"], input[type="checkbox"]'
          );
          if (radioOrCheck) {
            radioOrCheck.click();
          } else {
            targetRow.click();
          }
          return;
        }
      }
    }
  }, selectors.FORM.availableTableSelectors, selectors.MESSAGES.emptyTableIndicators, selectedIdx);

  return {
    ...res,
    selectedIndex: selectedIdx,
    record: chosenRecord,
    allRecords,
  };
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

async function waitForButtonEnabled(page, labelText, candidateSelectors, timeoutMs = 5000) {
  const target = normText(labelText);
  try {
    await page.waitForFunction(
      (sels, t) => {
        const normalize = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        for (const s of sels || []) {
          const el = document.querySelector(s);
          if (
            el &&
            el.getBoundingClientRect().width > 0 &&
            !el.disabled &&
            !el.classList.contains('p-disabled')
          ) {
            return true;
          }
        }
        return Array.from(document.querySelectorAll('button')).some((b) => {
          const r = b.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            normalize(b.innerText) === t &&
            !b.disabled &&
            !b.classList.contains('p-disabled')
          );
        });
      },
      { timeout: timeoutMs },
      candidateSelectors,
      target
    );
    return true;
  } catch (_) {
    return false;
  }
}

async function countAddedRows(page) {
  return page.evaluate((sels, emptyIndicators) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

    const isRealRow = (tr) => {
      const txt = normalize(tr.innerText);
      if (!txt) return false;
      if ((emptyIndicators || []).some((ind) => txt.includes(normalize(ind)))) {
        return false;
      }
      return tr.querySelectorAll('td').length > 0;
    };

    for (const sel of sels) {
      const rows = Array.from(document.querySelectorAll(sel)).filter(isRealRow);
      if (rows.length > 0) return rows.length;
    }

    // Buscar dinámicamente la tabla "Listado Papelería Asignada" (tiene tipo/unidad/cantidad sin fecha de ingreso)
    const tables = Array.from(document.querySelectorAll('table')).filter((tbl) => {
      const r = tbl.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (const tbl of tables) {
      const headersText = Array.from(tbl.querySelectorAll('thead th, tr th'))
        .map((th) => normalize(th.innerText))
        .join(' | ');
      if (
        headersText.includes('tipo') &&
        headersText.includes('unidad') &&
        headersText.includes('cantidad') &&
        !headersText.includes('fecha de ingreso')
      ) {
        return Array.from(tbl.querySelectorAll('tbody tr')).filter(isRealRow).length;
      }
    }
    return 0;
  }, selectors.FORM.addedRowsSelectors, selectors.MESSAGES.emptyTableIndicators);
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

    // 2) Navegar por el menú: PRODUCTO-SERVICIO -> ADMINISTRACIÓN DE PAPELERIA -> 5-Asignar papelería
    try {
      await navigateMenuPath(page);
    } catch (navErr) {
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
    await brw.waitMs(1200);
    await dismissToasts(page);
    await waitForSpinnerGone(page, 6000);

    // Escuchar de forma pasiva consultar-papeleria para enriquecer el inventario real
    const paperTracker = createPaperListTracker(page);

    let paperRes;
    try {
      // Tipo movimientos (*) = OFICINA - USUARIO (p-dropdown o <select>)
      const movRes = await selectNativeOrPrimeDropdown(
        page,
        selectors.FORM.movementTypeSelectors,
        selectors.FORM.movementTypeValue,
        ['Seleccione el tipo de movimiento', 'OFICINA - USUARIO']
      );
      if (!movRes.ok) {
        throw new errors.SuperFlexError(
          'MOVEMENT_TYPE_ERROR',
          `No se pudo seleccionar Tipo movimientos "${selectors.FORM.movementTypeValue}".`
        );
      }
      await page
        .waitForFunction(
          () => {
            const inp = document.querySelector('input[placeholder*="Origen"]');
            if (!inp) return true;
            return !!inp.value && inp.value.trim().length > 0;
          },
          { timeout: 8000 }
        )
        .catch(() => {});
      await waitForSpinnerGone(page, 8000);
      await brw.waitMs(400);
      await dismissToasts(page);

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
      await dismissToasts(page);
      const cleanDoc = String(document).trim();
      let destinoApiFound = null;
      const onDestinoResponse = async (res) => {
        try {
          if (!res.url().includes('/buscador/campo-busqueda')) return;
          const postData = res.request().postData() || '';
          if (postData && !postData.includes(cleanDoc) && !postData.includes('USUARIO')) {
            return;
          }
          const data = await res.json().catch(() => null);
          if (res.status() >= 200 && res.status() < 300 && data && (data.valor || data.campoId)) {
            destinoApiFound = true;
          } else if (res.status() >= 400 || (data && data.mensaje && !data.valor)) {
            destinoApiFound = false;
          }
        } catch {
          // ignorar errores leyendo respuesta de buscador
        }
      };

      page.on('response', onDestinoResponse);
      try {
        await page.click(destSel, { clickCount: 3 });
        await page.keyboard.press('Backspace');
        await page.type(destSel, cleanDoc, { delay: 30 });
        await page.keyboard.press('Enter');

        // Esperar a que resuelva el destino (ej. "38668841 - 30331 - NOMBRE...") o aparezca alerta/toast
        await page
          .waitForFunction(
            (sel, doc, notFoundList) => {
              const inp = document.querySelector(sel);
              if (inp && inp.value && inp.value.trim().length > doc.length) {
                return true;
              }
              const toasts = Array.from(
                document.querySelectorAll('.p-toast-message, .p-message, [role="alert"], .ui-messages-error')
              )
                .map((e) => (e.innerText || '').trim().toLowerCase())
                .filter(Boolean)
                .join('\n');
              return (notFoundList || []).some((ind) => toasts.includes(ind.toLowerCase()));
            },
            { timeout: 10000 },
            destSel,
            cleanDoc,
            selectors.MESSAGES.notFoundIndicators
          )
          .catch(() => {});
        await waitForSpinnerGone(page, 8000);
        await brw.waitMs(500);
        await brw.settle(page, 4000);
      } finally {
        page.off('response', onDestinoResponse);
      }

      // Verificar si SuperFlex reportó documento inexistente o Destino no resolvió en PrimeNG
      const afterEnterMsgs = await readPageMessages(page);
      const destState = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        return {
          value: el ? el.value.trim() : '',
          isInvalid: el ? el.classList.contains('ng-invalid') : false,
        };
      }, destSel);
      const destResolved = destState.value.length > cleanDoc.length && !destState.isInvalid;
      if (
        destinoApiFound === false ||
        (!destResolved &&
          (afterEnterMsgs.matchedNotFound ||
            afterEnterMsgs.alerts.some((a) => /no existe|no encontrado|no se encuentra/i.test(a)) ||
            (destSel.includes('placeholder="Destino"') && destState.isInvalid && destState.value === cleanDoc)))
      ) {
        throw new errors.SuperFlexDocumentNotFoundError(cleanDoc);
      }

      // 4) Listado Papelería Disponible -> validar registros y cantidad antes de seleccionar
      paperRes = await readAndSelectFirstAvailablePaper(page, targetQty);
    } finally {
      await paperTracker.detach();
    }

    const cleanDoc = String(document).trim();
    const alertCfg = config.superflex.paperAlerts || {};
    const isRemoteHttp = /^https?:\/\//i.test(String(url || '').trim());
    const trackedRecords = paperTracker.state.records;
    const sourceRecords =
      Array.isArray(trackedRecords) && trackedRecords.length > 0
        ? trackedRecords
        : (paperRes && Array.isArray(paperRes.allRecords) ? paperRes.allRecords : []);
    const inventorySummary = inventoryCalculator.summarizeInventory(sourceRecords, {
      ticketsPerRoll: alertCfg.ticketsPerRoll,
      rollsPerBox: alertCfg.rollsPerBox,
    });
    const inventoryTrustworthy =
      !paperTracker.state.httpError && !paperTracker.state.incompletePagination;

    if (!paperRes.found) {
      if (paperRes.reason === 'empty') {
        const emptyConfirmed = isRemoteHttp
          ? Array.isArray(trackedRecords) &&
            trackedRecords.length === 0 &&
            inventoryTrustworthy
          : !!paperRes.explicitEmpty;
        throw new errors.SuperFlexNoPaperAvailableError(undefined, {
          inventory: emptyConfirmed
            ? {
                confirmed: true,
                availableRolls: 0,
                rowCount: 0,
              }
            : {
                confirmed: false,
                availableRolls: null,
                rowCount: 0,
              },
        });
      }
      throw new errors.SuperFlexDocumentNotFoundError(cleanDoc);
    }

    const record = paperRes.record;
    const qtyCheck = hasSufficientPaperQuantity(
      record.availableQuantity,
      targetQty,
      record.unitDetected
    );
    if (paperRes.insufficientQuantity || !qtyCheck.ok) {
      logger.warn('Papelería disponible insuficiente para asignar', {
        requestId,
        company,
        document: cleanDoc,
        unitDetected: record.unitDetected,
        availableQuantity: record.availableQuantity,
        requiredQuantity: qtyCheck.requiredQuantity,
      });
      throw new errors.SuperFlexNoPaperAvailableError(undefined, {
        inventory: inventoryTrustworthy
          ? {
              confirmed: true,
              availableRolls: inventorySummary.totalRolls,
              rowCount: inventorySummary.rowCount,
            }
          : {
              confirmed: false,
              availableRolls: null,
              rowCount: inventorySummary.rowCount,
            },
      });
    }
    await brw.waitMs(800);

    const unitCfg = determineAssignmentConfig(record.unitDetected, targetQty);
    if (!unitCfg.ok) {
      throw new errors.SuperFlexUnsupportedUnitError(record.unitDetected);
    }

    // 5) Datos de asignación: ROLLO (sin cambio) o CAJA -> cambiar a ROLLO; Cantidad = 5
    if (unitCfg.shouldChangeUnit) {
      const unitChange = await selectNativeOrPrimeDropdown(
        page,
        selectors.FORM.unitSelectors,
        unitCfg.targetUnit,
        ['CAJA', 'Unidad de medida']
      );
      if (
        !unitChange.ok ||
        !String(unitChange.selectedText || '').toUpperCase().includes('ROLLO')
      ) {
        throw new errors.SuperFlexAddFailedError(
          'No fue posible cambiar Unidad de medida de CAJA a ROLLO.'
        );
      }
      await brw.waitMs(400);
    }

    await fillQuantity(page, unitCfg.quantity);
    await brw.waitMs(300);

    // 6) Clic fuera -> esperar Adicionar habilitado -> Adicionar -> verificar agregado -> Guardar -> validar confirmación
    await clickOutsideFields(page);
    await brw.waitMs(400);

    const addReady = await waitForButtonEnabled(
      page,
      selectors.FORM.addButtonText,
      selectors.FORM.addButtonSelectors,
      5000
    );
    if (!addReady) {
      throw new errors.SuperFlexAddFailedError(
        'El botón Adicionar permaneció deshabilitado tras diligenciar la cantidad.'
      );
    }

    await dismissToasts(page);
    const beforeAdded = await countAddedRows(page);
    let addApiError = null;
    const onAddResponse = async (res) => {
      try {
        const u = res.url();
        if (!u.includes('/mt-api/')) return;
        const req = typeof res.request === 'function' ? res.request() : null;
        if (req && typeof req.method === 'function' && req.method() === 'GET') return;
        if (res.status() >= 400 && !addApiError) {
          const data = await res.json().catch(() => null);
          const msg =
            (data && (data.mensaje || data.message || data.error)) || `HTTP ${res.status()}`;
          addApiError = String(msg).trim();
        }
      } catch {
        // ignorar errores leyendo respuesta de Adicionar
      }
    };

    if (typeof page.on === 'function') {
      page.on('response', onAddResponse);
    }
    try {
      const addClicked = await clickByTextOrSelectors(
        page,
        selectors.FORM.addButtonSelectors,
        selectors.FORM.addButtonText
      );
      if (!addClicked) {
        throw new errors.SuperFlexAddFailedError('No se encontró el botón Adicionar.');
      }

      await page
        .waitForFunction(
          (prev, addedSels, emptyIndicators, errSels) => {
            const normalize = (v) =>
              String(v || '')
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();

            const isVisible = (el) => {
              const r = el.getBoundingClientRect();
              const st = window.getComputedStyle(el);
              return (
                r.width > 0 &&
                r.height > 0 &&
                st.display !== 'none' &&
                st.visibility !== 'hidden'
              );
            };

            const isRealRow = (tr) => {
              const txt = normalize(tr.innerText);
              if (!txt) return false;
              if ((emptyIndicators || []).some((ind) => txt.includes(normalize(ind)))) {
                return false;
              }
              return tr.querySelectorAll('td').length > 0;
            };

            let assignedCount = 0;
            for (const sel of addedSels || []) {
              const rows = Array.from(document.querySelectorAll(sel)).filter(isRealRow);
              if (rows.length > 0) {
                assignedCount = rows.length;
                break;
              }
            }
            if (assignedCount === 0) {
              const tables = Array.from(document.querySelectorAll('table')).filter((tbl) => {
                const r = tbl.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              });
              for (const tbl of tables) {
                const headersText = Array.from(tbl.querySelectorAll('thead th, tr th'))
                  .map((th) => normalize(th.innerText))
                  .join(' | ');
                if (
                  headersText.includes('tipo') &&
                  headersText.includes('unidad') &&
                  headersText.includes('cantidad') &&
                  !headersText.includes('fecha de ingreso')
                ) {
                  assignedCount = Array.from(tbl.querySelectorAll('tbody tr')).filter(
                    isRealRow
                  ).length;
                  break;
                }
              }
            }
            if (assignedCount > prev) return true;

            for (const sel of errSels || []) {
              const found = Array.from(document.querySelectorAll(sel)).some(
                (el) =>
                  isVisible(el) &&
                  (el.innerText || '').trim().length > 0 &&
                  !el.closest(
                    '.p-toast-message-info, .p-toast-message-success, .p-message-info, .p-message-success'
                  )
              );
              if (found) return true;
            }
            return false;
          },
          { timeout: 15000 },
          beforeAdded,
          selectors.FORM.addedRowsSelectors,
          selectors.MESSAGES.emptyTableIndicators,
          selectors.LOGIN.errorIndicator
        )
        .catch(() => {});
      await waitForSpinnerGone(page, 10000);
      await brw.waitMs(400);
    } finally {
      if (typeof page.off === 'function') {
        page.off('response', onAddResponse);
      }
    }

    const afterAdded = await countAddedRows(page);
    const addMsgs = await readPageMessages(page);
    if (addMsgs.alerts.length > 0 && afterAdded <= beforeAdded) {
      throw new errors.SuperFlexAddFailedError(addMsgs.alerts.join(' | '));
    }
    if (addApiError && afterAdded <= beforeAdded) {
      throw new errors.SuperFlexAddFailedError(addApiError);
    }
    if (afterAdded <= beforeAdded && afterAdded === 0) {
      throw new errors.SuperFlexAddFailedError(
        'No se pudo confirmar que el registro se agregó al listado tras pulsar Adicionar.'
      );
    }

    const saveReady = await waitForButtonEnabled(
      page,
      selectors.FORM.saveButtonText,
      selectors.FORM.saveButtonSelectors,
      8000
    );
    if (!saveReady) {
      throw new errors.SuperFlexSaveFailedError(
        'El botón Guardar permaneció deshabilitado después de adicionar.'
      );
    }

    await dismissToasts(page);
    const startedOnCreate = /\/crear-datos/i.test(page.url() || '');
    const ignoredSaveEndpoints = [
      'consultar-movimientos',
      'consultar-papeleria',
      'caja-oficina',
      'validarToken',
      'fecha-hora',
      'api-ms-admin-security/menu',
      'validar-acceso',
      '/buscador/',
    ];
    let saveApiError = null;
    let saveApiSuccess = false;
    const pendingSavePromises = new Set();
    const onSaveResponse = (res) => {
      const p = (async () => {
        try {
          const u = res.url();
          if (!u.includes('/mt-api/')) return;
          if (ignoredSaveEndpoints.some((frag) => u.includes(frag))) return;
          const method = res.request().method();
          if (
            (method === 'POST' || method === 'PUT' || method === 'PATCH') &&
            res.status() >= 200 &&
            res.status() < 300 &&
            /papeleria|asignar|asignacion/i.test(u)
          ) {
            saveApiSuccess = true;
            logger.info('Respuesta exitosa de guardado en SuperFlex', {
              requestId,
              company,
              status: res.status(),
              url: u,
            });
            return;
          }
          if (res.status() >= 400 && !saveApiSuccess) {
            const data = await res.json().catch(() => null);
            if (data && (data.mensaje || data.message || data.msj) && !saveApiError) {
              saveApiError = String(data.mensaje || data.message || data.msj).trim();
            }
          }
        } catch {
          // ignorar errores leyendo respuesta de guardado
        }
      })();
      pendingSavePromises.add(p);
      p.finally(() => pendingSavePromises.delete(p));
    };

    page.on('response', onSaveResponse);
    try {
      const saveClicked = await clickByTextOrSelectors(
        page,
        selectors.FORM.saveButtonSelectors,
        selectors.FORM.saveButtonText
      );
      if (!saveClicked) {
        throw new errors.SuperFlexSaveFailedError('No se encontró el botón Guardar.');
      }

      await page
        .waitForFunction(
          (wasOnCreate) => {
            if (wasOnCreate && !/\/crear-datos/i.test(window.location.href)) return true;
            const hasSuccessToast = !!document.querySelector(
              '.p-toast-message-success, .p-message-success, .alert-success'
            );
            const hasErrToast = !!document.querySelector(
              '.p-toast-message-error, .p-toast-message-warn, .p-message-error, .ui-messages-error'
            );
            return hasSuccessToast || hasErrToast;
          },
          { timeout: 10000 },
          startedOnCreate
        )
        .catch(() => {});
      await waitForSpinnerGone(page, 8000);
      await brw.waitMs(600);
      await brw.settle(page, 5000);
    } finally {
      page.off('response', onSaveResponse);
      await Promise.allSettled(Array.from(pendingSavePromises));
    }

    const saveMsgs = await readPageMessages(page);
    const leftCreatePage = startedOnCreate && !/\/crear-datos/i.test(page.url() || '');
    const saveConfirmed =
      (saveApiSuccess && !saveApiError) ||
      (leftCreatePage && !saveApiError) ||
      saveMsgs.hasSuccess;

    if (!saveConfirmed) {
      if (saveApiError) {
        throw new errors.SuperFlexSaveFailedError(saveApiError);
      }
      if (!saveMsgs.hasSuccess && saveMsgs.alerts.length > 0) {
        throw new errors.SuperFlexSaveFailedError(saveMsgs.alerts.join(' | '));
      }
      throw new errors.SuperFlexSaveFailedError(
        'SuperFlex no mostró mensaje de confirmación tras pulsar Guardar.'
      );
    }

    const afterRolls = inventoryCalculator.computePostAssignmentRolls(
      inventorySummary.totalRolls,
      unitCfg.quantity
    );

    logger.info('Asignación SuperFlex completada', {
      requestId,
      company,
      document: cleanDoc,
      mac,
      unitDetected: unitCfg.sourceUnit,
      quantityAssigned: unitCfg.quantity,
      beforeRolls: inventorySummary.totalRolls,
      availableRollsAfter: afterRolls,
    });

    return {
      ok: true,
      company,
      document: cleanDoc,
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
      inventory: inventoryTrustworthy
        ? {
            confirmed: true,
            beforeRolls: inventorySummary.totalRolls,
            availableRolls: afterRolls,
            rowCount: inventorySummary.rowCount,
          }
        : {
            confirmed: false,
            beforeRolls: null,
            availableRolls: null,
            rowCount: inventorySummary.rowCount,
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
      const out = {
        ok: false,
        company,
        mac,
        errorCode: err.code,
        error: err.message,
      };
      if (err.extra && err.extra.inventory) {
        out.inventory = err.extra.inventory;
      }
      return out;
    }
    const msg = String((err && err.message) || err);
    if (
      /protocolTimeout|Runtime\.callFunctionOn|timed out|Target closed|Session closed|Execution context|detached/i.test(
        msg
      )
    ) {
      logger.warn('Reiniciando navegador SuperFlex tras error de protocolo/timeout', {
        requestId,
        company,
        document,
        error: msg,
      });
      await brw.closeBrowser().catch(() => {});
      session.resetSessionState();
    }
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

/**
 * Consulta en modo solo lectura el inventario disponible en SuperFlex para la empresa del worker.
 * No ingresa documento Destino, no selecciona fila ni guarda cambios.
 */
async function checkAvailableInventory({ deps = {} } = {}) {
  const workerCfg = deps.workerCfg || config.superflex.worker;
  const url = deps.url || config.superflex.url;
  const tray = deps.trayClient || trayClient;
  const brw = deps.browser || browser;
  const sess = deps.session || session;
  const alertCfg = deps.paperAlerts || (config.superflex && config.superflex.paperAlerts) || {};
  const responseWaitMs =
    deps.responseTimeoutMs !== undefined ? Number(deps.responseTimeoutMs) : 10000;
  const company = workerCfg.company || 'SUPERFLEX';
  const isRemoteHttp = /^https?:\/\//i.test(String(url || '').trim());

  let mac = null;
  let page = null;

  try {
    validateWorkerConfig(workerCfg, url);

    const macInfo = await tray.getMacInfo();
    if (!macInfo.reachable || !macInfo.mac) {
      throw new errors.SuperFlexTrayUnavailableError(
        `No fue posible obtener la dirección MAC desde superflex-tray-icon.jar (${macInfo.error || 'sin respuesta'}).`
      );
    }
    mac = macInfo.mac;

    page = await brw.getPage();
    const loginRes = await sess.ensureLoggedIn(page, {
      url,
      user: workerCfg.user,
      password: workerCfg.password,
      timeoutMs: workerCfg.timeoutMs,
    });
    if (!loginRes.ok) {
      throw new errors.SuperFlexLoginFailedError(loginRes.error);
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await navigateMenuPath(page);
        await waitForCreateButton(page);
      } catch (navErr) {
        if (await sess.isLoginPage(page)) {
          sess.resetSessionState();
          const retry = await sess.ensureLoggedIn(page, {
            url,
            user: workerCfg.user,
            password: workerCfg.password,
            timeoutMs: workerCfg.timeoutMs,
            force: true,
          });
          if (!retry.ok) {
            throw new errors.SuperFlexSessionExpiredError(retry.error);
          }
          await navigateMenuPath(page);
          await waitForCreateButton(page);
        } else {
          throw navErr;
        }
      }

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
      await brw.waitMs(1200);
      await dismissToasts(page);
      await waitForSpinnerGone(page, 6000);

      const paperTracker = createPaperListTracker(page);
      let tableRes;
      let pageMsgs = { alerts: [], toastTexts: [] };

      try {
        const movRes = await selectNativeOrPrimeDropdown(
          page,
          selectors.FORM.movementTypeSelectors,
          selectors.FORM.movementTypeValue,
          ['Seleccione el tipo de movimiento', 'OFICINA - USUARIO']
        );
        if (!movRes.ok) {
          if (attempt === 0 && (await sess.isLoginPage(page))) {
            logger.warn(
              'Sesión expirada antes de seleccionar tipo de movimiento; reautenticando',
              { company }
            );
            sess.resetSessionState();
            const retry = await sess.ensureLoggedIn(page, {
              url,
              user: workerCfg.user,
              password: workerCfg.password,
              timeoutMs: workerCfg.timeoutMs,
              force: true,
            });
            if (!retry.ok) {
              throw new errors.SuperFlexSessionExpiredError(retry.error);
            }
            continue;
          }
          throw new errors.SuperFlexError(
            'MOVEMENT_TYPE_ERROR',
            `No se pudo seleccionar Tipo movimientos "${selectors.FORM.movementTypeValue}".`
          );
        }

        await page
          .waitForFunction(
            () => {
              const inp = document.querySelector('input[placeholder*="Origen"]');
              if (!inp) return true;
              return !!inp.value && inp.value.trim().length > 0;
            },
            { timeout: 8000 }
          )
          .catch(() => {});
        await waitForSpinnerGone(page, 8000);
        if (isRemoteHttp) {
          await paperTracker.waitForResponse(responseWaitMs);
        }
        await waitForSpinnerGone(page, 4000);
        await brw.waitMs(300);
        tableRes = await readAvailablePaperTableOnly(page);
        pageMsgs = await readPageMessages(page).catch(() => ({ alerts: [], toastTexts: [] }));
      } finally {
        await paperTracker.detach();
      }

      const apiState = paperTracker.state;

      if (attempt === 0 && (apiState.authError || (await sess.isLoginPage(page)))) {
        logger.warn(
          'Sesión SuperFlex expirada durante consulta de inventario; reautenticando',
          { company, httpStatus: apiState.httpStatus }
        );
        sess.resetSessionState();
        const retry = await sess.ensureLoggedIn(page, {
          url,
          user: workerCfg.user,
          password: workerCfg.password,
          timeoutMs: workerCfg.timeoutMs,
          force: true,
        });
        if (!retry.ok) {
          throw new errors.SuperFlexSessionExpiredError(retry.error);
        }
        continue;
      }

      if (apiState.httpError) {
        logger.warn('Consulta de inventario SuperFlex devolvió error HTTP', {
          company,
          httpStatus: apiState.httpStatus,
          authError: apiState.authError,
        });
        return {
          ok: false,
          company,
          mac,
          errorCode: apiState.authError ? 'SESSION_EXPIRED' : 'INVENTORY_API_ERROR',
          error: `SuperFlex respondió HTTP ${apiState.httpStatus} consultando papelería disponible.`,
          inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
        };
      }

      if (apiState.incompletePagination) {
        logger.warn('Listado de papelería SuperFlex con paginación incompleta', {
          company,
          receivedRows: Array.isArray(apiState.records) ? apiState.records.length : 0,
          totalRegistros: apiState.totalRegistros,
        });
        return {
          ok: false,
          company,
          mac,
          errorCode: 'INVENTORY_INCOMPLETE_PAGINATION',
          error: `Listado incompleto (${apiState.records.length} de ${apiState.totalRegistros} registros).`,
          inventory: {
            confirmed: false,
            availableRolls: null,
            rowCount: Array.isArray(apiState.records) ? apiState.records.length : 0,
          },
        };
      }

      let records = null;
      let source = null;

      if (Array.isArray(apiState.records)) {
        if (
          apiState.records.length === 0 &&
          Array.isArray(pageMsgs.alerts) &&
          pageMsgs.alerts.length > 0
        ) {
          logger.warn('Respuesta vacía acompañada de alertas en pantalla; descartando lectura', {
            company,
            alerts: pageMsgs.alerts,
          });
          return {
            ok: false,
            company,
            mac,
            errorCode: 'INVENTORY_API_ERROR',
            error: `SuperFlex mostró alerta durante la consulta: ${pageMsgs.alerts.join(' | ')}`,
            inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
          };
        }
        records = apiState.records;
        source = 'api';
      } else if (isRemoteHttp) {
        if (tableRes && tableRes.found && Array.isArray(tableRes.allRecords) && tableRes.allRecords.length > 0) {
          records = tableRes.allRecords;
          source = 'dom_non_empty';
        } else {
          logger.warn('Consulta periódica de inventario sin respuesta HTTP 200 confirmada de consultar-papeleria', {
            company,
            seenApiResponse: apiState.seen,
            httpStatus: apiState.httpStatus,
            parseError: apiState.parseError,
            domReason: tableRes && tableRes.reason,
          });
          return {
            ok: false,
            company,
            mac,
            errorCode: 'INVENTORY_NOT_CONFIRMED',
            error: 'No se recibió respuesta HTTP 200 confirmada de consultar-papeleria.',
            inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
          };
        }
      } else if (tableRes && tableRes.found) {
        records = tableRes.allRecords || [];
        source = 'dom_mock';
      } else if (tableRes && tableRes.reason === 'empty' && tableRes.explicitEmpty) {
        records = [];
        source = 'dom_mock_empty';
      } else {
        return {
          ok: false,
          company,
          mac,
          errorCode: 'INVENTORY_NOT_CONFIRMED',
          error: 'No se pudo confirmar la tabla de papelería disponible.',
          inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
        };
      }

      const summary = inventoryCalculator.summarizeInventory(records, {
        ticketsPerRoll: alertCfg.ticketsPerRoll,
        rollsPerBox: alertCfg.rollsPerBox,
      });

      logger.info('Consulta periódica de inventario SuperFlex completada', {
        company,
        mac,
        source,
        httpStatus: apiState.httpStatus,
        totalRegistros: apiState.totalRegistros,
        availableRolls: summary.totalRolls,
        rowCount: summary.rowCount,
      });

      return {
        ok: true,
        company,
        mac,
        inventory: {
          confirmed: true,
          source,
          httpStatus: apiState.httpStatus,
          availableRolls: summary.totalRolls,
          rowCount: summary.rowCount,
        },
      };
    }

    return {
      ok: false,
      company,
      mac,
      errorCode: 'SESSION_EXPIRED',
      error: 'No fue posible completar la consulta tras reautenticación.',
      inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
    };
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (
      /protocolTimeout|Runtime\.callFunctionOn|timed out|Target closed|Session closed|Execution context|detached/i.test(
        msg
      )
    ) {
      logger.warn('Reiniciando navegador SuperFlex tras error en consulta de inventario', {
        company,
        error: msg,
      });
      await brw.closeBrowser().catch(() => {});
      sess.resetSessionState();
    }
    return {
      ok: false,
      company,
      mac,
      errorCode: err.code || 'INVENTORY_CHECK_FAILED',
      error: msg,
      inventory: { confirmed: false, availableRolls: null, rowCount: 0 },
    };
  }
}

module.exports = {
  parseAvailableQuantity,
  hasSufficientPaperQuantity,
  determineAssignmentConfig,
  executeAssignment,
  checkAvailableInventory,
};

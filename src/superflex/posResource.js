'use strict';

const config = require('../config');
const sel = require('../config/superflexPosSelectors');
const logger = require('../logger').child('superflex.posResource');
const browser = require('./browser');
const session = require('./session');
const trayClient = require('./trayClient');
const errors = require('./errors');
const { computeTargetAccessUrl } = require('../services/posResourceValidation');

/**
 * Automatización Puppeteer en SuperFlex 2.0 (Administración -> Recursos POS)
 * para alternar la URL del componente MF-URL-PRINCIPAL entre Módem y Radio.
 */

function norm(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function samePosPrefix(cellText, posId) {
  const re = new RegExp(`^${String(posId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\b|-)`);
  return re.test(String(cellText || '').trim());
}

async function waitForSpinnersGone(page, timeoutMs = 10000) {
  await page
    .waitForFunction(
      () => {
        const spinners = Array.from(
          document.querySelectorAll(
            '.p-progress-spinner, .p-progress-spinner-svg, p-progressspinner, .p-blockui, .ngx-spinner-overlay, .loading-overlay'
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

async function readToasts(page) {
  return page
    .evaluate(() => {
      const items = Array.from(
        document.querySelectorAll('.p-toast-message, .p-message, .ui-messages-error, [role="alert"]')
      );
      return items
        .map((el) => ({
          cls: el.className || '',
          text: (el.innerText || '').trim(),
          isError: /error|warn|danger/i.test(el.className || ''),
          isSuccess: /success/i.test(el.className || ''),
        }))
        .filter((x) => x.text);
    })
    .catch(() => []);
}

async function dismissToasts(page) {
  await page
    .evaluate(() => {
      document.querySelectorAll('.p-toast-icon-close').forEach((btn) => {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) btn.click();
      });
    })
    .catch(() => {});
}

async function clickControlByText(page, labelText, rootMode = 'document') {
  const target = norm(labelText);
  return page.evaluate(
    (t, mode) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();

      let root = document;
      if (mode === 'top-dialog') {
        const dlgs = document.querySelectorAll('.p-dialog, .p-confirm-dialog');
        if (!dlgs.length) return { ok: false, reason: 'no-dialog' };
        root = dlgs[dlgs.length - 1];
      }

      const els = Array.from(root.querySelectorAll('a, button, span.layout-menuitem-text')).filter(
        (el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const btn = el.closest('button');
          if (btn && (btn.disabled || btn.classList.contains('p-disabled'))) return false;
          if (el.disabled || el.classList.contains('p-disabled')) return false;
          return true;
        }
      );

      const exact = els.find((el) => normalize(el.innerText) === t);
      if (exact) {
        const clickable = exact.closest('a, button') || exact;
        clickable.click();
        return { ok: true, text: clickable.innerText.trim() };
      }
      const partial = els.find((el) => normalize(el.innerText).includes(t));
      if (partial) {
        const clickable = partial.closest('a, button') || partial;
        clickable.click();
        return { ok: true, text: clickable.innerText.trim() };
      }
      return { ok: false, reason: 'not-found' };
    },
    target,
    rootMode
  );
}

async function closeAnyOpenDialogs(page) {
  for (let i = 0; i < 3; i += 1) {
    const hasDlg = await page.evaluate(() => document.querySelectorAll('.p-dialog, .p-confirm-dialog').length > 0);
    if (!hasDlg) break;
    await page.evaluate(() => {
      const dlgs = document.querySelectorAll('.p-dialog, .p-confirm-dialog');
      const top = dlgs[dlgs.length - 1];
      if (!top) return;
      const closeBtn =
        top.querySelector('.p-dialog-header-close, button .pi-times')?.closest('button') ||
        Array.from(top.querySelectorAll('button')).find((b) =>
          /^(cancelar|cerrar)$/i.test(b.innerText.trim())
        );
      if (closeBtn) closeBtn.click();
    });
    await browser.waitMs(400);
  }
}

async function navigateToRecursosPos(page) {
  let formMeta = null;
  const onMeta = async (res) => {
    try {
      if (res.url().includes(sel.API_PATHS.formMeta) && res.status() < 400) {
        formMeta = await res.json().catch(() => null);
      }
    } catch (_) {}
  };
  page.on('response', onMeta);
  try {
    // Si ya estamos en Recursos POS, recargar limpiamente vía menú o limpiar filtros
    if (sel.MENU.moduleUrlRe.test(page.url() || '')) {
      const backBtn = await clickControlByText(page, sel.BUTTONS.cancelar);
      if (backBtn.ok) {
        await browser.waitMs(800);
      }
      await closeAnyOpenDialogs(page);
    }

    const rAdm = await clickControlByText(page, sel.MENU.administracion);
    if (!rAdm.ok) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        'No se encontró el menú Administración en SuperFlex.'
      );
    }
    await browser.waitMs(700);
    const rPos = await clickControlByText(page, sel.MENU.recursosPos);
    if (!rPos.ok) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        'No se encontró la opción Recursos POS dentro de Administración.'
      );
    }

    await page
      .waitForSelector(`button ${sel.FIELDS.searchButtonIcon}`, { timeout: 15000 })
      .catch(() => {});
    await browser.waitMs(900);
    await waitForSpinnersGone(page, 10000);
    return formMeta;
  } finally {
    page.off('response', onMeta);
  }
}

async function verifyCompanyContext(page, company) {
  const expectedName = sel.COMPANY_FULL_NAMES[String(company || '').toUpperCase()];
  if (!expectedName) return true;
  const bodyNorm = await page.evaluate(() =>
    String(document.body.innerText || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
  );
  return bodyNorm.includes(expectedName);
}

/**
 * Abre el modal "Buscador Punto Venta", filtra exactamente por Id punto de venta
 * (Enter) y selecciona la fila con coincidencia exacta td[1] === posId.
 */
async function searchAndSelectPos(page, posId, { waitForConsult = false } = {}) {
  const pOpen = page
    .waitForResponse(
      (r) => r.url().includes(sel.API_PATHS.searchData) && r.status() < 400,
      { timeout: 15000 }
    )
    .catch(() => null);

  const searchBtnRes = await page.evaluate((iconSel) => {
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.disabled && Boolean(b.querySelector(iconSel));
    });
    if (!btns.length) return { ok: false };
    btns[btns.length - 1].click();
    return { ok: true };
  }, sel.FIELDS.searchButtonIcon);

  if (!searchBtnRes.ok) {
    return { ok: false, errorCode: 'SEARCH_BUTTON_NOT_FOUND', error: 'No se encontró la lupa para buscar Punto de Venta.' };
  }

  await page.waitForSelector(sel.DIALOGS.searchInputInDialog, { timeout: 10000 }).catch(() => {});
  await pOpen;
  await browser.waitMs(500);
  await waitForSpinnersGone(page, 8000);

  const idInput = await page.$(sel.DIALOGS.searchInputInDialog);
  if (!idInput) {
    return { ok: false, errorCode: 'SEARCH_INPUT_NOT_FOUND', error: 'No se encontró el campo Id punto de venta en el buscador.' };
  }

  await idInput.click({ clickCount: 3 });
  await idInput.type(String(posId), { delay: 20 });

  const pSearch = page
    .waitForResponse(
      (r) => r.url().includes(sel.API_PATHS.searchData) && r.status() < 400,
      { timeout: 15000 }
    )
    .catch(() => null);
  await page.keyboard.press('Enter');
  await pSearch;
  await browser.waitMs(700);
  await waitForSpinnersGone(page, 8000);

  const rowsInspect = await page.evaluate((targetId) => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const dlg = dlgs[dlgs.length - 1];
    if (!dlg) return { ok: false, reason: 'no-dialog' };
    const rows = Array.from(dlg.querySelectorAll('table tbody tr')).map((tr, i) => ({
      i,
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim()),
    }));
    const exactMatches = rows.filter((r) => r.cells[1] === String(targetId));
    return { ok: true, rows, exactMatches };
  }, String(posId));

  if (!rowsInspect.ok) {
    return { ok: false, errorCode: 'SEARCH_DIALOG_CLOSED', error: 'El buscador de Punto de Venta se cerró inesperadamente.' };
  }
  if (!rowsInspect.exactMatches || rowsInspect.exactMatches.length === 0) {
    await closeAnyOpenDialogs(page);
    return {
      ok: false,
      errorCode: 'POS_NOT_FOUND',
      error: `No se encontró el Punto de Venta con Id exacto ${posId} en SuperFlex.`,
    };
  }

  const chosen =
    rowsInspect.exactMatches.find((r) => String(r.cells[2] || '').toUpperCase() === 'S') ||
    rowsInspect.exactMatches[0];

  const pConsult = waitForConsult
    ? page
        .waitForResponse(
          (r) => r.url().includes(sel.API_PATHS.consult) && r.status() < 400,
          { timeout: 15000 }
        )
        .catch(() => null)
    : null;

  await page.evaluate((rowIndex) => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const dlg = dlgs[dlgs.length - 1];
    const tr = dlg?.querySelectorAll('table tbody tr')[rowIndex];
    if (!tr) return;
    const radio = tr.querySelector('.p-radiobutton-box, input[type="radio"]') || tr.querySelector('td');
    if (radio) radio.click();
  }, chosen.i);

  if (pConsult) await pConsult;
  await page
    .waitForFunction(() => document.querySelectorAll('.p-dialog').length === 0, { timeout: 8000 })
    .catch(() => {});
  await browser.waitMs(800);
  await waitForSpinnersGone(page, 8000);

  return {
    ok: true,
    selectedRow: chosen.cells,
  };
}

async function readMainPosTable(page) {
  return page.evaluate(() => {
    const headers = Array.from(document.querySelectorAll('table thead th')).map((th) =>
      th.innerText.trim()
    );
    const rows = Array.from(document.querySelectorAll('table tbody tr')).map((tr, i) => ({
      i,
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim()),
      hasRadio: Boolean(tr.querySelector('.p-radiobutton-box, input[type="radio"]')),
    }));
    return { headers, rows };
  });
}

function findPrincipalRow(rows, posId) {
  return rows.find((r) => {
    // Columnas esperadas con permisos: ["", "Punto Venta", "Componente", "Acceso"]
    // Si no hubiera columna radio, cells tiene 3 elementos. Detectamos por contenido:
    const hasRadioCol = r.cells.length >= 4 || r.hasRadio;
    const posCol = hasRadioCol ? r.cells[1] : r.cells[0];
    const compCol = hasRadioCol ? r.cells[2] : r.cells[1];
    return (
      String(compCol || '').trim().toUpperCase() === sel.TARGET_COMPONENT &&
      samePosPrefix(posCol, posId)
    );
  });
}

async function selectPrincipalAndOpenEdit(page, rowIndex) {
  const clicked = await page.evaluate((idx) => {
    const tr = document.querySelectorAll('table tbody tr')[idx];
    if (!tr) return false;
    const radio = tr.querySelector('.p-radiobutton-box, input[type="radio"]') || tr.querySelector('td');
    if (!radio) return false;
    radio.click();
    return true;
  }, rowIndex);

  if (!clicked) {
    return { ok: false, errorCode: 'RADIO_SELECT_FAILED', error: 'No se pudo seleccionar el registro MF-URL-PRINCIPAL.' };
  }
  await browser.waitMs(600);

  const editClick = await clickControlByText(page, sel.BUTTONS.editar);
  if (!editClick.ok) {
    return {
      ok: false,
      errorCode: 'EDIT_BUTTON_NOT_FOUND',
      error: 'No se encontró o habilitó el botón Editar para MF-URL-PRINCIPAL.',
    };
  }

  await page
    .waitForFunction(
      (posPh) =>
        Boolean(document.querySelector(`input[placeholder="${posPh}"]`)) &&
        Array.from(document.querySelectorAll('input')).some((i) =>
          /acceso/i.test(i.placeholder || '')
        ),
      { timeout: 10000 },
      sel.FIELDS.editPosInputPlaceholder
    )
    .catch(() => {});
  await browser.waitMs(800);
  await waitForSpinnersGone(page, 8000);
  return { ok: true };
}

async function readEditFormState(page) {
  return page.evaluate((posPh) => {
    const posInput = document.querySelector(`input[placeholder="${posPh}"]`);
    const accessInput = Array.from(document.querySelectorAll('input')).find((i) =>
      /acceso/i.test(i.placeholder || '')
    );
    const saveBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getBoundingClientRect().width > 0 && /^guardar$/i.test(b.innerText.trim())
    );
    return {
      hasPosInput: Boolean(posInput),
      posValue: posInput ? posInput.value : '',
      hasAccessInput: Boolean(accessInput),
      accessValue: accessInput ? accessInput.value : '',
      saveButtonPresent: Boolean(saveBtn),
      saveButtonDisabled: saveBtn ? Boolean(saveBtn.disabled || saveBtn.classList.contains('p-disabled')) : true,
    };
  }, sel.FIELDS.editPosInputPlaceholder);
}

async function setAccessUrlInput(page, targetUrl) {
  const handle = await page.evaluateHandle(() => {
    return Array.from(document.querySelectorAll('input')).find(
      (i) => i.getBoundingClientRect().width > 0 && /acceso/i.test(i.placeholder || '')
    );
  });
  const el = handle.asElement();
  if (!el) {
    await handle.dispose();
    return false;
  }

  await el.click({ clickCount: 3 });
  await page.keyboard.down('Control').catch(() => {});
  await page.keyboard.press('KeyA').catch(() => {});
  await page.keyboard.up('Control').catch(() => {});
  await page.keyboard.press('Backspace').catch(() => {});
  await el.type(String(targetUrl), { delay: 12 });
  await page.evaluate((input, val) => {
    if (input.value !== val) {
      input.value = val;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
  }, el, String(targetUrl));
  await handle.dispose();
  await browser.waitMs(400);
  return true;
}

async function clickSaveAndConfirm(page) {
  await dismissToasts(page);

  const apiEvents = [];
  const onRes = async (res) => {
    try {
      const u = res.url();
      const method = res.request().method();
      if (u.includes(sel.API_PATHS.update) && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
        if (u.includes('consultar') || u.includes('obtener-data')) return;
        const body = await res.json().catch(() => null);
        apiEvents.push({
          status: res.status(),
          url: u,
          method,
          body,
        });
      }
    } catch (_) {}
  };
  page.on('response', onRes);

  let firstSaveStatus = 'NOT_CLICKED';
  let confirmSaveStatus = 'NOT_SHOWN';
  let superflexMessage = null;

  try {
    const firstClick = await clickControlByText(page, sel.BUTTONS.guardar);
    if (!firstClick.ok) {
      return {
        ok: false,
        firstSaveStatus: 'FAILED',
        confirmSaveStatus: 'NOT_SHOWN',
        errorCode: 'SAVE_BUTTON_DISABLED',
        error: 'El botón Guardar del formulario de edición no se habilitó.',
      };
    }
    firstSaveStatus = 'CLICKED';
    await browser.waitMs(1200);
    await waitForSpinnersGone(page, 10000);

    // Verificar si apareció ventana de confirmación con botón Guardar / Sí / Confirmar
    const dialogInfo = await page.evaluate(() => {
      const dlgs = Array.from(document.querySelectorAll('.p-dialog, .p-confirm-dialog'));
      if (!dlgs.length) return { present: false };
      const top = dlgs[dlgs.length - 1];
      const btns = Array.from(top.querySelectorAll('button')).filter(
        (b) => b.getBoundingClientRect().width > 0 && !b.disabled && !b.classList.contains('p-disabled')
      );
      const confirmBtn =
        btns.find((b) => /^guardar$/i.test(b.innerText.trim())) ||
        btns.find((b) => /^(si|sí|confirmar|aceptar)$/i.test(b.innerText.trim()));
      if (confirmBtn) {
        const label = confirmBtn.innerText.trim();
        confirmBtn.click();
        return { present: true, clicked: true, label, dialogText: top.innerText.trim().slice(0, 300) };
      }
      return {
        present: true,
        clicked: false,
        dialogText: top.innerText.trim().slice(0, 300),
        buttons: btns.map((b) => b.innerText.trim()),
      };
    });

    if (dialogInfo.present) {
      if (!dialogInfo.clicked) {
        return {
          ok: false,
          firstSaveStatus,
          confirmSaveStatus: 'FAILED',
          errorCode: 'CONFIRM_BUTTON_NOT_FOUND',
          error: `Apareció diálogo de confirmación pero no se encontró botón Guardar/Confirmar (${JSON.stringify(dialogInfo.buttons || [])}).`,
        };
      }
      confirmSaveStatus = `CLICKED:${dialogInfo.label}`;
      await page
        .waitForFunction(() => document.querySelectorAll('.p-dialog, .p-confirm-dialog').length === 0, {
          timeout: 12000,
        })
        .catch(() => {});
      await browser.waitMs(1500);
      await waitForSpinnersGone(page, 12000);
    } else if (apiEvents.length > 0 && apiEvents[0].status < 400) {
      firstSaveStatus = `HTTP_${apiEvents[0].status}`;
    }

    const lastApi = apiEvents.length > 0 ? apiEvents[apiEvents.length - 1] : null;
    if (lastApi) {
      if (dialogInfo.present && dialogInfo.clicked) {
        confirmSaveStatus = `HTTP_${lastApi.status}`;
      } else {
        firstSaveStatus = `HTTP_${lastApi.status}`;
      }
    }

    const toasts = await readToasts(page);
    if (toasts.length > 0) {
      superflexMessage = toasts.map((t) => t.text).join(' | ');
    }

    const errToast = toasts.find((t) => t.isError);
    if (errToast || (lastApi && lastApi.status >= 400)) {
      return {
        ok: false,
        firstSaveStatus,
        confirmSaveStatus,
        superflexMessage,
        errorCode: 'SAVE_REJECTED',
        error:
          (errToast && errToast.text) ||
          (lastApi && lastApi.body && (lastApi.body.message || lastApi.body.error)) ||
          `Error guardando cambios en SuperFlex (HTTP ${lastApi ? lastApi.status : 'desconocido'}).`,
      };
    }

    return {
      ok: true,
      firstSaveStatus,
      confirmSaveStatus,
      superflexMessage,
    };
  } finally {
    page.off('response', onRes);
  }
}

async function verifySavedAccessUrl(page, posId) {
  // Tras guardar, SuperFlex regresa a la lista o permanece con botón Consultar.
  if (!sel.MENU.moduleUrlRe.test(page.url() || '')) {
    await navigateToRecursosPos(page);
  }
  const stillInEdit = await page.evaluate(
    (ph) => Boolean(document.querySelector(`input[placeholder="${ph}"]`)),
    sel.FIELDS.editPosInputPlaceholder
  );
  if (stillInEdit) {
    await clickControlByText(page, sel.BUTTONS.cancelar);
    await browser.waitMs(800);
  }

  const selCheck = await searchAndSelectPos(page, posId, { waitForConsult: true });
  if (!selCheck.ok) return { ok: false, error: selCheck.error };

  const table = await readMainPosTable(page);
  const row = findPrincipalRow(table.rows, posId);
  if (!row) {
    return { ok: false, error: `No se encontró ${sel.TARGET_COMPONENT} al verificar estado guardado.` };
  }
  const hasRadioCol = row.cells.length >= 4 || row.hasRadio;
  const actualUrl = String((hasRadioCol ? row.cells[3] : row.cells[2]) || '').trim();
  return { ok: true, actualUrl };
}

/**
 * Ejecuta el cambio Módem <-> Radio para un Punto de Venta en la empresa configurada
 * de este worker (SERVIRED o MULTIRED).
 *
 * @param {object} opts
 * @param {string} opts.posId
 * @param {'MODEM'|'RADIO'} opts.operation
 * @param {string} [opts.messageId]
 */
async function executePosResourceChange(opts = {}, deps = {}) {
  const company = String(opts.company || config.superflex.worker.company || '').toUpperCase();
  const posId = String(opts.posId || '').trim();
  const operation = String(opts.operation || '').trim().toUpperCase();
  const workerCfg = config.superflex.worker;
  const url = config.superflex.url;

  const brw = deps.browser || browser;
  const sess = deps.session || session;
  const tray = deps.trayClient || trayClient;

  let page = null;
  let mac = null;
  let previousUrl = null;
  let newUrl = null;
  let firstSaveStatus = 'NOT_STARTED';
  let confirmSaveStatus = 'NOT_STARTED';

  try {
    if (!url || !workerCfg.user || !workerCfg.password) {
      throw new errors.SuperFlexNotConfiguredError(
        'Faltan SUPERFLEX_URL, SUPERFLEX_USER o SUPERFLEX_PASSWORD en el entorno.'
      );
    }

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
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        firstSaveStatus,
        confirmSaveStatus,
        errorCode: 'LOGIN_FAILED',
        error: loginRes.error || 'No se pudo iniciar sesión en SuperFlex.',
      };
    }

    let formMeta = null;
    try {
      formMeta = await navigateToRecursosPos(page);
    } catch (navErr) {
      if (await sess.isLoginPage(page)) {
        sess.resetSessionState();
        const retryLogin = await sess.ensureLoggedIn(page, {
          url,
          user: workerCfg.user,
          password: workerCfg.password,
          timeoutMs: workerCfg.timeoutMs,
          force: true,
        });
        if (!retryLogin.ok) {
          throw new errors.SuperFlexSessionExpiredError(retryLogin.error);
        }
        formMeta = await navigateToRecursosPos(page);
      } else {
        throw navErr;
      }
    }

    const companyOk = await verifyCompanyContext(page, company);
    if (!companyOk) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        errorCode: 'COMPANY_MISMATCH',
        error: `La sesión de SuperFlex no corresponde a la empresa ${company}.`,
      };
    }

    if (formMeta && formMeta.privilegios && formMeta.privilegios.puedeActualizar === false) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        errorCode: 'PERMISSION_DENIED',
        error: `El usuario de SuperFlex para ${company} no tiene permiso de actualización en Recursos POS.`,
      };
    }

    // Paso 3: Buscar Punto de Venta y seleccionar coincidencia exacta
    const firstSearch = await searchAndSelectPos(page, posId, { waitForConsult: true });
    if (!firstSearch.ok) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        firstSaveStatus,
        confirmSaveStatus,
        errorCode: firstSearch.errorCode,
        error: firstSearch.error,
      };
    }

    // Paso 4: Localizar exclusivamente MF-URL-PRINCIPAL
    const table = await readMainPosTable(page);
    const principalRow = findPrincipalRow(table.rows, posId);
    if (!principalRow) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        errorCode: 'COMPONENT_NOT_FOUND',
        error: `No se encontró el registro ${sel.TARGET_COMPONENT} para el Punto de Venta ${posId}.`,
      };
    }

    const hasRadioCol = principalRow.cells.length >= 4 || principalRow.hasRadio;
    previousUrl = String((hasRadioCol ? principalRow.cells[3] : principalRow.cells[2]) || '').trim();

    const urlPlan = computeTargetAccessUrl(previousUrl, company, operation);
    if (!urlPlan.ok) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl: null,
        firstSaveStatus: 'SKIPPED',
        confirmSaveStatus: 'SKIPPED',
        errorCode: urlPlan.errorCode,
        error: urlPlan.error,
      };
    }

    newUrl = urlPlan.targetUrl;

    if (urlPlan.alreadyConfigured) {
      logger.info('MF-URL-PRINCIPAL ya tenía la configuración solicitada; omitiendo edición', {
        company,
        posId,
        operation,
        url: newUrl,
      });
      return {
        ok: true,
        alreadyConfigured: true,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        firstSaveStatus: 'NOT_NEEDED',
        confirmSaveStatus: 'NOT_NEEDED',
        superflexMessage: `El registro ${sel.TARGET_COMPONENT} ya se encontraba configurado en ${newUrl}.`,
      };
    }

    // Paso 4b: Abrir edición de MF-URL-PRINCIPAL
    const openEdit = await selectPrincipalAndOpenEdit(page, principalRow.i);
    if (!openEdit.ok) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: openEdit.errorCode,
        error: openEdit.error,
      };
    }

    // Verificar Acceso (*) en el formulario antes de modificarlo
    const formBefore = await readEditFormState(page);
    if (!formBefore.hasPosInput || !formBefore.hasAccessInput) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: 'EDIT_FORM_UNEXPECTED',
        error: 'El formulario de edición de Recursos POS no mostró los campos esperados.',
      };
    }

    // Paso 5: Seleccionar nuevamente el Punto de Venta en el formulario de edición
    const secondSearch = await searchAndSelectPos(page, posId, { waitForConsult: false });
    if (!secondSearch.ok) {
      await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: secondSearch.errorCode,
        error: `Error confirmando Punto de Venta dentro de MF-URL-PRINCIPAL: ${secondSearch.error}`,
      };
    }

    const formAfterPos = await readEditFormState(page);
    if (!samePosPrefix(formAfterPos.posValue, posId)) {
      await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: 'POS_CONFIRMATION_MISMATCH',
        error: `El Punto de Venta cargado en edición (${formAfterPos.posValue}) no coincide con ${posId}.`,
      };
    }

    // Revalidar Acceso (*) cargado en el formulario de edición
    const editAccessCheck = computeTargetAccessUrl(formAfterPos.accessValue, company, operation);
    if (!editAccessCheck.ok || editAccessCheck.targetUrl !== newUrl) {
      await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl: formAfterPos.accessValue || previousUrl,
        newUrl,
        errorCode: editAccessCheck.errorCode || 'UNEXPECTED_URL',
        error:
          editAccessCheck.error ||
          'El valor de Acceso (*) dentro de edición no coincide con la tabla.',
      };
    }

    // Paso 6: Modificar campo Acceso (*)
    const setOk = await setAccessUrlInput(page, newUrl);
    if (!setOk) {
      await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: 'ACCESS_INPUT_NOT_FOUND',
        error: 'No se pudo escribir la nueva URL en el campo Acceso (*).',
      };
    }

    const formBeforeSave = await readEditFormState(page);
    if (String(formBeforeSave.accessValue || '').trim() !== newUrl) {
      await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        errorCode: 'ACCESS_INPUT_MISMATCH',
        error: `El campo Acceso (*) quedó con "${formBeforeSave.accessValue}" en lugar de "${newUrl}".`,
      };
    }

    // Paso 7: Guardar cambios (primer Guardar + ventana de confirmación)
    const saveRes = await clickSaveAndConfirm(page);
    firstSaveStatus = saveRes.firstSaveStatus;
    confirmSaveStatus = saveRes.confirmSaveStatus;

    // Consultar estado real guardado en SuperFlex independientemente del toast/respuesta
    // (evita duplicar o reportar fallo falso si el backend sí guardó).
    const verifyRes = await verifySavedAccessUrl(page, posId).catch(() => ({ ok: false }));

    if (!saveRes.ok) {
      if (verifyRes.ok && String(verifyRes.actualUrl || '').trim().toLowerCase() === newUrl.toLowerCase()) {
        logger.warn('El guardado reportó alerta/error pero la verificación confirmó la URL objetivo', {
          company,
          posId,
          operation,
          newUrl,
          saveError: saveRes.error,
        });
        return {
          ok: true,
          alreadyConfigured: false,
          company,
          mac,
          posId,
          operation,
          componentName: sel.TARGET_COMPONENT,
          previousUrl,
          newUrl,
          firstSaveStatus,
          confirmSaveStatus,
          superflexMessage: saveRes.superflexMessage || 'Cambio verificado tras consulta.',
        };
      }
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        firstSaveStatus,
        confirmSaveStatus,
        superflexMessage: saveRes.superflexMessage || null,
        errorCode: saveRes.errorCode || 'SAVE_FAILED',
        error: saveRes.error,
      };
    }

    if (verifyRes.ok && String(verifyRes.actualUrl || '').trim().toLowerCase() !== newUrl.toLowerCase()) {
      return {
        ok: false,
        company,
        mac,
        posId,
        operation,
        componentName: sel.TARGET_COMPONENT,
        previousUrl,
        newUrl,
        firstSaveStatus,
        confirmSaveStatus,
        superflexMessage: saveRes.superflexMessage || null,
        errorCode: 'POST_SAVE_VERIFICATION_FAILED',
        error: `Tras guardar, MF-URL-PRINCIPAL quedó con "${verifyRes.actualUrl}" en lugar de "${newUrl}".`,
      };
    }

    logger.info('Cambio Módem/Radio en Recursos POS completado y verificado', {
      company,
      posId,
      operation,
      previousUrl,
      newUrl,
      firstSaveStatus,
      confirmSaveStatus,
    });

    return {
      ok: true,
      alreadyConfigured: false,
      company,
      mac,
      posId,
      operation,
      componentName: sel.TARGET_COMPONENT,
      previousUrl,
      newUrl,
      firstSaveStatus,
      confirmSaveStatus,
      superflexMessage: saveRes.superflexMessage || 'Configuración actualizada correctamente.',
    };
  } catch (err) {
    logger.error('Error automatizando Recursos POS en SuperFlex', {
      company,
      posId,
      operation,
      error: err.message,
      code: err.code,
    });
    if (page) {
      await brw.saveDebugScreenshot(page, `pos-resource-err-${company.toLowerCase()}-${posId}`).catch(() => {});
    }
    return {
      ok: false,
      company,
      mac,
      posId,
      operation,
      componentName: sel.TARGET_COMPONENT,
      previousUrl,
      newUrl,
      firstSaveStatus,
      confirmSaveStatus,
      errorCode: err.code || 'UNEXPECTED',
      error: err.message,
    };
  }
}

module.exports = {
  executePosResourceChange,
  samePosPrefix,
  findPrincipalRow,
};

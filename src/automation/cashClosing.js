'use strict';

const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const config = require('../config');
const sel = require('../config/cashClosingSelectors');
const logger = require('../logger').child('automation.cashClosing');

/**
 * Automatización Puppeteer independiente para el cierre y apertura diaria
 * de cajas en BusinessNET (Módulo de Apuestas -> Procesos caja -> Cierre caja diaria zona).
 *
 * Crea y cierra su propio navegador en cada ejecución para no interferir
 * con la cola de traslados ni requerir mantener una sesión permanente abierta.
 */

const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveChromeExecutable() {
  const configured = config.automation && config.automation.chromePath;
  if (configured && fs.existsSync(configured)) return configured;
  const candidates = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

async function waitAjaxIdle(page, timeoutMs = 15000) {
  await waitMs(400);
  await page
    .waitForFunction(
      () => {
        if (window.PrimeFaces && window.PrimeFaces.ajax && window.PrimeFaces.ajax.Queue) {
          const q = window.PrimeFaces.ajax.Queue;
          if (typeof q.isEmpty === 'function' && !q.isEmpty()) return false;
          if (Array.isArray(q.requests) && q.requests.length > 0) return false;
        }
        const overlays = Array.from(
          document.querySelectorAll('.ui-blockui, .ui-dialog-docking-zone .ui-blockui, #ajaxStatus_start')
        );
        return !overlays.some((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
        });
      },
      { timeout: timeoutMs }
    )
    .catch(() => {});
  await waitMs(350);
}

async function readPrimeMessages(page) {
  return page
    .evaluate(() => {
      const msgs = [];
      const selectors = [
        '.ui-growl-item-container',
        '.ui-messages-info',
        '.ui-messages-warn',
        '.ui-messages-error',
        '.ui-messages-fatal',
      ];
      for (const s of selectors) {
        for (const el of document.querySelectorAll(s)) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          const cls = el.className || '';
          const isError =
            /error|fatal/i.test(cls) ||
            Boolean(el.querySelector('.ui-growl-image-error, .ui-messages-error-icon'));
          const isWarn =
            !isError &&
            (/warn/i.test(cls) || Boolean(el.querySelector('.ui-growl-image-warn, .ui-messages-warn-icon')));
          msgs.push({ text, isError, isWarn });
        }
      }
      return msgs;
    })
    .catch(() => []);
}

async function dismissWarningDialog(page) {
  const clicked = await page
    .evaluate((btnSel, dlgSel) => {
      const dlg = document.querySelector(dlgSel);
      if (!dlg || dlg.getBoundingClientRect().width === 0) return false;
      const btn =
        document.querySelector(btnSel) ||
        Array.from(dlg.querySelectorAll('button')).find(
          (b) => b.getBoundingClientRect().width > 0 && b.innerText.trim().toUpperCase() === 'SI'
        );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    }, sel.NAV.warningYesButton, sel.NAV.warningDialog)
    .catch(() => false);
  if (clicked) {
    await waitAjaxIdle(page);
  }
  return clicked;
}

async function setInputText(page, inputSel, value) {
  await page.waitForSelector(inputSel, { visible: true, timeout: 15000 });
  await page.evaluate(
    (s, val) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`Campo no encontrado: ${s}`);
      el.focus();
      el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
    },
    inputSel,
    String(value)
  );
  await waitMs(250);
}

async function setPrimeCalendarDate(page, inputSel, dateDisplay) {
  const match = String(dateDisplay || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    throw new Error(`Formato de fecha inválido para calendario PrimeFaces: ${dateDisplay}`);
  }
  const day = String(Number.parseInt(match[1], 10));
  const monthIdx = String(Number.parseInt(match[2], 10) - 1);
  const year = String(Number.parseInt(match[3], 10));

  await page.waitForSelector(inputSel, { visible: true, timeout: 15000 });

  const clickedTrigger = await page.evaluate((s) => {
    const el = document.querySelector(s);
    const btn =
      el && el.parentElement
        ? el.parentElement.querySelector('button.ui-datepicker-trigger')
        : null;
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }, inputSel);

  if (clickedTrigger) {
    const dpVisible = await page
      .waitForSelector('#ui-datepicker-div', { visible: true, timeout: 4000 })
      .then(() => true)
      .catch(() => false);

    if (dpVisible) {
      const hasYearSelect = await page.$('#ui-datepicker-div select.ui-datepicker-year');
      if (hasYearSelect) {
        const curYear = await page.evaluate(
          () => document.querySelector('#ui-datepicker-div select.ui-datepicker-year')?.value || ''
        );
        if (curYear !== year) {
          await page.select('#ui-datepicker-div select.ui-datepicker-year', year).catch(() => {});
          await waitMs(200);
        }
      }

      const hasMonthSelect = await page.$('#ui-datepicker-div select.ui-datepicker-month');
      if (hasMonthSelect) {
        const curMonth = await page.evaluate(
          () => document.querySelector('#ui-datepicker-div select.ui-datepicker-month')?.value || ''
        );
        if (curMonth !== monthIdx) {
          await page.select('#ui-datepicker-div select.ui-datepicker-month', monthIdx).catch(() => {});
          await waitMs(200);
        }
      }

      await page.evaluate((targetDay) => {
        const cells = Array.from(
          document.querySelectorAll('#ui-datepicker-div tbody td:not(.ui-datepicker-other-month)')
        );
        for (const td of cells) {
          const link = td.querySelector('a.ui-state-default');
          if (link && link.textContent.trim() === targetDay) {
            link.click();
            return true;
          }
        }
        return false;
      }, day);

      await waitMs(350);
      await waitAjaxIdle(page, 15000);
    }
  }

  const currentVal = await page.evaluate(
    (s) => document.querySelector(s)?.value?.trim() || '',
    inputSel
  );
  if (currentVal !== dateDisplay) {
    await setInputText(page, inputSel, dateDisplay);
    await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (el) el.focus();
    }, inputSel);
    await page.keyboard.press('Enter').catch(() => {});
    await waitAjaxIdle(page, 15000);
  }
}

async function waitOverlaysGone(page, timeoutMs = 8000) {
  await page
    .waitForFunction(
      () => {
        const overlays = Array.from(document.querySelectorAll('.ui-widget-overlay'));
        return !overlays.some((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
        });
      },
      { timeout: timeoutMs }
    )
    .catch(() => {});
}

async function closeDialogIfOpen(page, dialogSel) {
  const isVisible = await page
    .evaluate((dSel) => {
      const dlg = document.querySelector(dSel);
      if (!dlg) return false;
      const r = dlg.getBoundingClientRect();
      const st = window.getComputedStyle(dlg);
      return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
    }, dialogSel)
    .catch(() => false);

  if (!isVisible) return;

  const closeSel = `${dialogSel} .ui-dialog-titlebar-close`;
  const clicked = await page
    .click(closeSel)
    .then(() => true)
    .catch(() => false);
  if (!clicked) {
    await page
      .evaluate((cSel) => {
        const btn = document.querySelector(cSel);
        if (btn) btn.click();
      }, closeSel)
      .catch(() => {});
  }

  await page
    .waitForFunction(
      (dSel) => {
        const dlg = document.querySelector(dSel);
        if (!dlg) return true;
        const r = dlg.getBoundingClientRect();
        const st = window.getComputedStyle(dlg);
        return r.width === 0 || r.height === 0 || st.display === 'none' || st.visibility === 'hidden';
      },
      { timeout: 6000 },
      dialogSel
    )
    .catch(() => {});
  await waitOverlaysGone(page, 6000);
}

async function clickButtonDirect(page, buttonSel) {
  await page.waitForSelector(buttonSel, { timeout: 15000 });
  const result = await page.evaluate((s) => {
    const btn = document.querySelector(s);
    if (!btn) return { ok: false, reason: 'not-found' };
    if (btn.disabled) return { ok: false, reason: 'disabled' };
    if (typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
    btn.click();
    return { ok: true };
  }, buttonSel);
  if (!result.ok) {
    throw new Error(`No se pudo pulsar el botón ${buttonSel} (${result.reason}).`);
  }
}

async function openDialogByButton(page, buttonSel, expectedInsideSel) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await waitOverlaysGone(page, 8000);
    await page.waitForSelector(buttonSel, { visible: true, timeout: 15000 });
    await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    }, buttonSel);
    await waitMs(250);

    if (attempt === 1) {
      await page.click(buttonSel).catch(() => {});
    } else {
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el) el.click();
      }, buttonSel);
    }

    await waitMs(800);
    await waitAjaxIdle(page, 15000);

    const visibleNow = await page
      .waitForSelector(expectedInsideSel, { visible: true, timeout: 6000 })
      .then(() => true)
      .catch(() => false);
    if (visibleNow) return;

    logger.warn('Diálogo aún no visible tras pulsar botón; reintentando', {
      buttonSel,
      expectedInsideSel,
      attempt,
    });
    await waitMs(600);
  }
  await page.waitForSelector(expectedInsideSel, { visible: true, timeout: 15000 });
}

async function setFilterInputAndSearch(page, filterSel, value) {
  await page.waitForSelector(filterSel, { visible: true, timeout: 15000 });
  const currentVal = await page.evaluate((s) => document.querySelector(s)?.value || '', filterSel);
  const nextVal = value !== undefined && value !== null ? String(value) : '';
  if (currentVal === nextVal && nextVal === '') {
    return;
  }
  await page.click(filterSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  if (nextVal !== '') {
    await page.type(filterSel, nextVal, { delay: 25 });
  }
  await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (el) {
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter', keyCode: 13 }));
    }
  }, filterSel);
  await waitMs(1200);
  await waitAjaxIdle(page, 20000);
  await waitMs(400);
}

async function selectFilterDropdown(page, selectSel, optionValue) {
  await page.waitForSelector(selectSel, { timeout: 15000 });
  await page.select(selectSel, optionValue);
  await waitMs(800);
  await waitAjaxIdle(page, 20000);
  await waitMs(400);
}

async function selectPrimeOneMenu(page, containerSel, selectSel, targetValue, targetLabelHint) {
  await page.waitForSelector(containerSel, { visible: true, timeout: 15000 });
  const triggerSel = `${containerSel} .ui-selectonemenu-trigger, ${containerSel} label.ui-selectonemenu-label`;
  await page.click(triggerSel);
  await waitMs(350);

  const rawId = containerSel.replace(/\\/g, '').replace(/^#/, '');
  const panelSel = `#${rawId.replace(/:/g, '\\:')}_panel`;

  const picked = await page.evaluate(
    (pSel, sSel, val, hint) => {
      const selEl = document.querySelector(sSel);
      const opts = selEl ? Array.from(selEl.options) : [];
      const targetIdx = opts.findIndex(
        (o) =>
          o.value === String(val) ||
          (hint && o.text.trim().toLowerCase().includes(String(hint).toLowerCase()))
      );
      if (targetIdx < 0) {
        return {
          ok: false,
          available: opts.map((o) => ({ value: o.value, text: o.text.trim() })),
        };
      }
      const panel = document.querySelector(pSel);
      const items = panel ? Array.from(panel.querySelectorAll('li.ui-selectonemenu-item')) : [];
      const item =
        items[targetIdx] ||
        items.find((li) => hint && li.innerText.trim().toLowerCase().includes(String(hint).toLowerCase()));
      if (item) {
        item.click();
        return { ok: true, selectedValue: selEl?.value || null, text: item.innerText.trim() };
      }
      return { ok: false, available: opts.map((o) => ({ value: o.value, text: o.text.trim() })) };
    },
    panelSel,
    selectSel,
    targetValue,
    targetLabelHint
  );

  if (!picked.ok) {
    throw new Error(
      `No se pudo seleccionar opción (${targetValue}/${targetLabelHint}) en ${containerSel}. Disponibles: ${JSON.stringify(
        picked.available
      )}`
    );
  }
  await waitAjaxIdle(page);
  return picked;
}

async function selectZoneFromTerritoriosDialog(
  page,
  { lupaSel, dialogSel, tableSel, filterSel, zoneCode, expectedName, codeInputSel, nameInputSel }
) {
  await page.waitForSelector(lupaSel, { visible: true, timeout: 15000 });
  await page.click(lupaSel);
  await page
    .waitForFunction(
      (dSel) => {
        const d = document.querySelector(dSel);
        return d && d.getBoundingClientRect().width > 0 && window.getComputedStyle(d).display !== 'none';
      },
      { timeout: 15000 },
      dialogSel
    )
    .catch(() => {});
  await waitAjaxIdle(page);

  if (filterSel) {
    await setFilterInputAndSearch(page, filterSel, zoneCode);
  }

  const picked = await page.evaluate(
    (tSel, code) => {
      const table = document.querySelector(tSel);
      if (!table) return { ok: false, reason: 'no-table' };
      const rows = Array.from(table.querySelectorAll('tbody tr[data-rk]'));
      const row = rows.find((tr) => String(tr.getAttribute('data-rk') || '').trim() === String(code));
      if (!row) {
        return {
          ok: false,
          reason: 'zone-row-not-found',
          visibleRks: rows.map((tr) => tr.getAttribute('data-rk')),
        };
      }
      const btn = row.querySelector('button[id$=":btn3"], button');
      if (!btn) return { ok: false, reason: 'no-select-button' };
      btn.click();
      return { ok: true };
    },
    tableSel,
    zoneCode
  );

  if (!picked.ok) {
    throw new Error(
      `No se encontró la zona ${zoneCode} (${expectedName}) en el diálogo Territorios: ${JSON.stringify(picked)}`
    );
  }
  await waitAjaxIdle(page);

  const loaded = await page.evaluate(
    (cSel, nSel) => ({
      code: cSel ? document.querySelector(cSel)?.value?.trim() || '' : '',
      name: nSel ? document.querySelector(nSel)?.value?.trim() || '' : '',
    }),
    codeInputSel,
    nameInputSel
  );

  if (codeInputSel && loaded.code !== String(zoneCode)) {
    throw new Error(
      `La zona cargada (${loaded.code}) no coincide con la esperada (${zoneCode}).`
    );
  }
  if (expectedName && loaded.name && !loaded.name.toUpperCase().includes(expectedName.toUpperCase())) {
    throw new Error(
      `El nombre de zona cargado ("${loaded.name}") no corresponde a "${expectedName}".`
    );
  }
  return loaded;
}

async function loginAndOpenModule(page, credentials, timeoutMs) {
  if (!credentials.url || !credentials.user || !credentials.password) {
    throw new Error(
      'Faltan CASH_CLOSING_BNET_URL, CASH_CLOSING_BNET_USER o CASH_CLOSING_BNET_PASSWORD en el entorno.'
    );
  }

  await page.goto(credentials.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await waitMs(1200);

  await page.waitForSelector(sel.LOGIN.usernameField, { visible: true, timeout: timeoutMs });
  await page.click(sel.LOGIN.usernameField, { clickCount: 3 });
  await page.type(sel.LOGIN.usernameField, credentials.user, { delay: 30 });
  await page.click(sel.LOGIN.passwordField, { clickCount: 3 });
  await page.type(sel.LOGIN.passwordField, credentials.password, { delay: 30 });

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {}),
    page.click(sel.LOGIN.submitButton),
  ]);
  await waitMs(1500);

  const atHome = await page.$(sel.LOGIN.homeForm);
  if (!atHome) {
    const msgs = await readPrimeMessages(page);
    throw new Error(
      `No fue posible iniciar sesión en BusinessNET (${msgs.map((m) => m.text).join(' | ') || 'credenciales o pantalla inesperada'}).`
    );
  }

  // Entrar a Módulo de Apuestas
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {}),
    page.evaluate((linkSel, textHint) => {
      const btn =
        document.querySelector(linkSel) ||
        Array.from(document.querySelectorAll('a')).find((a) =>
          (a.innerText || '').toLowerCase().includes(textHint.toLowerCase())
        );
      if (!btn) throw new Error('No se encontró el botón Módulo de Apuestas.');
      btn.click();
    }, sel.NAV.apuestasLink, sel.NAV.apuestasText),
  ]);
  await waitMs(2000);

  // Navegar a Procesos caja -> Cierre caja diaria zona
  const clickedMenu = await page.evaluate((menuSel) => {
    const link =
      document.querySelector(menuSel) ||
      Array.from(document.querySelectorAll('a')).find((a) =>
        /cierre\s+caja\s+diaria\s+zona/i.test(a.innerText || '')
      );
    if (!link) return false;
    link.click();
    return true;
  }, sel.NAV.cierreMenuSelector);

  if (clickedMenu) {
    await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
  } else {
    const origin = new URL(credentials.url).origin;
    await page.goto(`${origin}${sel.NAV.cierreUrlPath}`, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });
  }
  await waitMs(2200);
  await waitAjaxIdle(page);
  await dismissWarningDialog(page);
}

/**
 * Cierra explícitamente la sesión activa en BusinessNET antes de cerrar el navegador
 * para liberar la sesión del usuario en el servidor. Nunca propaga excepciones.
 */
async function logoutBusinessNet(page) {
  try {
    if (!page || page.isClosed()) return;
    const currentUrl = page.url() || '';
    if (!currentUrl || /login\.xhtml/i.test(currentUrl)) return;

    await closeDialogIfOpen(page, sel.TAB2_DAILY.dialog).catch(() => {});
    await closeDialogIfOpen(page, sel.TAB2_ZONES.dialog).catch(() => {});
    await dismissWarningDialog(page).catch(() => {});

    const clicked = await page
      .evaluate(() => {
        const candidates = Array.from(document.querySelectorAll('a, button')).filter((el) =>
          /cerrar\s*sesi[oó]n/i.test((el.innerText || el.title || '').trim())
        );
        if (candidates.length === 0) return null;
        const visible = candidates.find((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
        });
        const target = visible || candidates[0];
        target.click();
        return { id: target.id || null, text: (target.innerText || '').trim() };
      })
      .catch(() => null);

    if (clicked) {
      await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await waitMs(500);
      logger.info('Sesión cerrada en BusinessNET', { finalUrl: page.url() });
    }
  } catch (err) {
    logger.warn('No se pudo cerrar explícitamente la sesión en BusinessNET', { error: err.message });
  }
}

async function switchTab(page, tabSel, expectedVisibleSelector = null) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (attempt > 1) {
      logger.warn('Recargando pantalla de cierre de cajas antes de reintentar cambio de pestaña', {
        tabSel,
        attempt,
      });
      await page.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await waitMs(1500);
      await waitAjaxIdle(page, 25000);
    }

    await dismissWarningDialog(page);
    await page.waitForSelector(tabSel, { visible: true, timeout: 15000 });
    await page.click(tabSel);
    await waitMs(1000);
    await waitAjaxIdle(page, 25000);
    await dismissWarningDialog(page);

    if (!expectedVisibleSelector) return;

    const visibleNow = await page
      .waitForSelector(expectedVisibleSelector, { visible: true, timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    if (visibleNow) return;

    logger.warn('Pestaña aún no muestra el contenido esperado; reintentando cambio de pestaña', {
      tabSel,
      expectedVisibleSelector,
      attempt,
    });
    await waitMs(1000);
  }

  await page.waitForSelector(expectedVisibleSelector, { visible: true, timeout: 15000 });
}

async function readDailyPeriodsRows(page, { fechaIni = '', estado = sel.STATE_VALUES.ALL } = {}) {
  await selectFilterDropdown(page, sel.TAB2_DAILY.filterEstado, estado);
  await setFilterInputAndSearch(page, sel.TAB2_DAILY.filterFechaIni, fechaIni);
  return page.evaluate((tableSel) => {
    const dt = document.querySelector(tableSel);
    if (!dt) return [];
    return Array.from(dt.querySelectorAll('tbody tr[data-rk]')).map((tr, domIdx) => {
      const cells = Array.from(tr.querySelectorAll(':scope > td')).map((td) =>
        td.innerText.replace(/\s+/g, ' ').trim()
      );
      const editBtn = tr.querySelector('button[id$=":btnEditarPromociones"]');
      return {
        domIdx,
        rk: tr.getAttribute('data-rk'),
        fechaInicio: cells[1] || '',
        fechaFinal: cells[2] || '',
        tipoPeriodo: cells[3] || '',
        estado: cells[4] || '',
        fechaSistema: cells[5] || '',
        loginRegistro: cells[6] || '',
        editButtonId: editBtn ? editBtn.id : null,
      };
    });
  }, sel.TAB2_DAILY.table);
}

async function readZonePeriodsRows(
  page,
  { zona = '', fecha = '', estado = sel.STATE_VALUES.ALL } = {}
) {
  await selectFilterDropdown(page, sel.TAB2_ZONES.filterEstado, estado);
  await setFilterInputAndSearch(page, sel.TAB2_ZONES.filterZona, zona);
  await setFilterInputAndSearch(page, sel.TAB2_ZONES.filterFecha, fecha);
  return page.evaluate((tableSel) => {
    const dt = document.querySelector(tableSel);
    if (!dt) return [];
    return Array.from(dt.querySelectorAll('tbody tr[data-rk]')).map((tr, domIdx) => {
      const cells = Array.from(tr.querySelectorAll(':scope > td')).map((td) =>
        td.innerText.replace(/\s+/g, ' ').trim()
      );
      const editBtn = tr.querySelector('button[id$=":btnEditarPromociones"]');
      return {
        domIdx,
        rk: tr.getAttribute('data-rk'),
        zona: cells[0] || '',
        nombreZona: cells[1] || '',
        fechaCajasDiarias: cells[2] || '',
        estado: cells[3] || '',
        fechaSistema: cells[4] || '',
        loginVendedor: cells[5] || '',
        editButtonId: editBtn ? editBtn.id : null,
      };
    });
  }, sel.TAB2_ZONES.table);
}

async function closeMovementForZone(page, { code, name }, closeDateDisplay) {
  await selectPrimeOneMenu(
    page,
    sel.TAB1.procesoContainer,
    sel.TAB1.procesoSelect,
    sel.TAB1.procesoValue,
    '35-Cierre diario'
  );
  await selectZoneFromTerritoriosDialog(page, {
    lupaSel: sel.TAB1.zonaLupaButton,
    dialogSel: sel.TAB1.territoriosDialog,
    tableSel: sel.TAB1.territoriosTable,
    filterSel: sel.TAB1.territoriosCodeFilter,
    zoneCode: code,
    expectedName: name,
    codeInputSel: sel.TAB1.zonaCodigoInput,
    nameInputSel: sel.TAB1.zonaNombreInput,
  });
  await setInputText(page, sel.TAB1.fechaInput, closeDateDisplay);

  const actualDate = await page.evaluate(
    (s) => document.querySelector(s)?.value?.trim() || '',
    sel.TAB1.fechaInput
  );
  if (actualDate !== closeDateDisplay) {
    throw new Error(`La fecha cargada (${actualDate}) no coincide con ${closeDateDisplay}.`);
  }

  await page.click(sel.TAB1.procesarButton);
  await waitMs(1500);
  await waitAjaxIdle(page, 60000);
  await dismissWarningDialog(page);

  const msgs = await readPrimeMessages(page);
  const errMsg = msgs.find((m) => m.isError);
  if (errMsg) {
    throw new Error(`BusinessNET reportó error al cerrar ${name} (${code}): ${errMsg.text}`);
  }
  return {
    ok: true,
    zoneCode: code,
    zoneName: name,
    messages: msgs.map((m) => m.text),
  };
}

async function closeDailyPeriodIfOpen(page, closeDateDisplay) {
  const rows = await readDailyPeriodsRows(page, {
    fechaIni: closeDateDisplay,
    estado: sel.STATE_VALUES.ALL,
  });
  const matching = rows.filter(
    (r) =>
      r.fechaInicio === closeDateDisplay &&
      r.fechaFinal === closeDateDisplay &&
      /diari/i.test(r.tipoPeriodo)
  );
  if (matching.length === 0) {
    throw new Error(
      `No se encontró el período diario general del día anterior (${closeDateDisplay}) para cerrar.`
    );
  }
  const openRows = matching.filter((r) => /^abierto$/i.test(r.estado));
  if (openRows.length === 0) {
    if (matching.some((r) => /^cerrado$/i.test(r.estado))) {
      return { ok: true, status: 'SKIPPED_ALREADY_CLOSED' };
    }
    throw new Error(
      `El período diario del ${closeDateDisplay} tiene un estado inesperado: ${matching
        .map((r) => r.estado)
        .join(', ')}`
    );
  }

  const target = openRows[0];
  if (!target.editButtonId) {
    throw new Error(`El registro diario del ${closeDateDisplay} no tiene botón Editar visible.`);
  }
  try {
    await openDialogByButton(
      page,
      '#' + target.editButtonId.replace(/:/g, '\\:'),
      sel.TAB2_DAILY.dialogEstadoContainer
    );

    await selectPrimeOneMenu(
      page,
      sel.TAB2_DAILY.dialogEstadoContainer,
      sel.TAB2_DAILY.dialogEstadoSelect,
      sel.STATE_VALUES.CERRADO,
      'Cerrado'
    );
    await clickButtonDirect(page, sel.TAB2_DAILY.dialogSaveButton);
    await waitAjaxIdle(page);
    await waitMs(600);
    await waitAjaxIdle(page);

    const msgs = await readPrimeMessages(page);
    const errMsg = msgs.find((m) => m.isError || m.isWarn);
    if (errMsg) {
      throw new Error(`Error guardando cierre de período diario ${closeDateDisplay}: ${errMsg.text}`);
    }
  } finally {
    await closeDialogIfOpen(page, sel.TAB2_DAILY.dialog);
  }

  const verify = await readDailyPeriodsRows(page, {
    fechaIni: closeDateDisplay,
    estado: sel.STATE_VALUES.CERRADO,
  });
  const isClosed = verify.some(
    (r) => r.fechaInicio === closeDateDisplay && r.fechaFinal === closeDateDisplay && /^cerrado$/i.test(r.estado)
  );
  if (!isClosed) {
    throw new Error(`El período diario ${closeDateDisplay} no quedó en estado Cerrado tras guardar.`);
  }
  return { ok: true, status: 'SUCCESS' };
}

async function closeZonePeriodIfOpen(page, { code, name }, closeDateDisplay) {
  const rows = await readZonePeriodsRows(page, {
    zona: code,
    fecha: closeDateDisplay,
    estado: sel.STATE_VALUES.ALL,
  });
  const matching = rows.filter(
    (r) => r.zona === String(code) && r.fechaCajasDiarias === closeDateDisplay
  );
  if (matching.length === 0) {
    throw new Error(
      `No se encontró período de zona ${code} (${name}) para la fecha ${closeDateDisplay}.`
    );
  }
  const openRows = matching.filter((r) => /^abierto$/i.test(r.estado));
  if (openRows.length === 0) {
    if (matching.some((r) => /^cerrado$/i.test(r.estado))) {
      return { ok: true, status: 'SKIPPED_ALREADY_CLOSED' };
    }
    throw new Error(
      `El período de zona ${name} (${closeDateDisplay}) tiene estado inesperado: ${matching
        .map((r) => r.estado)
        .join(', ')}`
    );
  }

  const target = openRows[0];
  if (!target.editButtonId) {
    throw new Error(`La fila de ${name} (${closeDateDisplay}) no tiene botón Editar visible.`);
  }
  try {
    await openDialogByButton(
      page,
      '#' + target.editButtonId.replace(/:/g, '\\:'),
      sel.TAB2_ZONES.dialogEstadoContainer
    );

    await selectPrimeOneMenu(
      page,
      sel.TAB2_ZONES.dialogEstadoContainer,
      sel.TAB2_ZONES.dialogEstadoSelect,
      sel.STATE_VALUES.CERRADO,
      'Cerrado'
    );
    await clickButtonDirect(page, sel.TAB2_ZONES.dialogSaveButton);
    await waitAjaxIdle(page);
    await waitMs(600);
    await waitAjaxIdle(page);

    const msgs = await readPrimeMessages(page);
    const errMsg = msgs.find((m) => m.isError || m.isWarn);
    if (errMsg) {
      throw new Error(`Error cerrando período de ${name} (${closeDateDisplay}): ${errMsg.text}`);
    }
  } finally {
    await closeDialogIfOpen(page, sel.TAB2_ZONES.dialog);
  }

  const verify = await readZonePeriodsRows(page, {
    zona: code,
    fecha: closeDateDisplay,
    estado: sel.STATE_VALUES.CERRADO,
  });
  const isClosed = verify.some(
    (r) => r.zona === String(code) && r.fechaCajasDiarias === closeDateDisplay && /^cerrado$/i.test(r.estado)
  );
  if (!isClosed) {
    throw new Error(`El período de zona ${name} (${closeDateDisplay}) no quedó Cerrado tras guardar.`);
  }
  return { ok: true, status: 'SUCCESS' };
}

async function openDailyPeriodIfNeeded(page, openDateDisplay) {
  const existing = await readDailyPeriodsRows(page, {
    fechaIni: openDateDisplay,
    estado: sel.STATE_VALUES.ALL,
  });
  const matching = existing.filter(
    (r) =>
      r.fechaInicio === openDateDisplay &&
      r.fechaFinal === openDateDisplay &&
      /diari/i.test(r.tipoPeriodo)
  );
  if (matching.length > 0) {
    if (matching.some((r) => /^abierto$/i.test(r.estado))) {
      return { ok: true, status: 'ALREADY_OPEN' };
    }
    throw new Error(
      `Ya existe período diario para ${openDateDisplay} en estado ${matching[0].estado}; no se duplicará.`
    );
  }

  try {
    await openDialogByButton(page, sel.TAB2_DAILY.addButton, sel.TAB2_DAILY.dialogFechaIni);

    await setPrimeCalendarDate(page, sel.TAB2_DAILY.dialogFechaIni, openDateDisplay);
    await setPrimeCalendarDate(page, sel.TAB2_DAILY.dialogFechaFin, openDateDisplay);
    await selectPrimeOneMenu(
      page,
      sel.TAB2_DAILY.dialogTipoContainer,
      sel.TAB2_DAILY.dialogTipoSelect,
      sel.PERIOD_TYPE_VALUES.DIARIA,
      'Diaria'
    );
    await selectPrimeOneMenu(
      page,
      sel.TAB2_DAILY.dialogEstadoContainer,
      sel.TAB2_DAILY.dialogEstadoSelect,
      sel.STATE_VALUES.ABIERTO,
      'Abierto'
    );
    await clickButtonDirect(page, sel.TAB2_DAILY.dialogSaveButton);
    await waitAjaxIdle(page);
    await waitMs(600);
    await waitAjaxIdle(page);

    const msgs = await readPrimeMessages(page);
    if (msgs.length > 0) {
      logger.info('Mensajes tras guardar período diario', {
        openDateDisplay,
        messages: msgs.map((m) => m.text),
      });
    }
    const errMsg = msgs.find((m) => m.isError || m.isWarn);
    if (errMsg) {
      throw new Error(`Error creando período diario ${openDateDisplay}: ${errMsg.text}`);
    }
  } finally {
    await closeDialogIfOpen(page, sel.TAB2_DAILY.dialog);
  }

  const verify = await readDailyPeriodsRows(page, {
    fechaIni: openDateDisplay,
    estado: sel.STATE_VALUES.ABIERTO,
  });
  const isOpen = verify.some(
    (r) => r.fechaInicio === openDateDisplay && r.fechaFinal === openDateDisplay && /^abierto$/i.test(r.estado)
  );
  if (!isOpen) {
    throw new Error(`El período diario ${openDateDisplay} no apareció como Abierto tras guardar.`);
  }
  return { ok: true, status: 'SUCCESS' };
}

async function openZonePeriodIfNeeded(page, { code, name }, openDateDisplay) {
  const existing = await readZonePeriodsRows(page, {
    zona: code,
    fecha: openDateDisplay,
    estado: sel.STATE_VALUES.ALL,
  });
  const matching = existing.filter(
    (r) => r.zona === String(code) && r.fechaCajasDiarias === openDateDisplay
  );
  if (matching.length > 0) {
    if (matching.some((r) => /^abierto$/i.test(r.estado))) {
      return { ok: true, status: 'ALREADY_OPEN' };
    }
    throw new Error(
      `Ya existe período de zona ${name} para ${openDateDisplay} en estado ${matching[0].estado}; no se duplicará.`
    );
  }

  try {
    await openDialogByButton(page, sel.TAB2_ZONES.addButton, sel.TAB2_ZONES.dialogZonaLupa);

    await selectZoneFromTerritoriosDialog(page, {
      lupaSel: sel.TAB2_ZONES.dialogZonaLupa,
      dialogSel: sel.TAB2_ZONES.territoriosDialog,
      tableSel: sel.TAB2_ZONES.territoriosTable,
      filterSel: sel.TAB2_ZONES.territoriosCodeFilter,
      zoneCode: code,
      expectedName: name,
      codeInputSel: sel.TAB2_ZONES.dialogZonaInput,
      nameInputSel: sel.TAB2_ZONES.dialogZonaNombre,
    });

    await setPrimeCalendarDate(page, sel.TAB2_ZONES.dialogFechaInput, openDateDisplay);
    await selectPrimeOneMenu(
      page,
      sel.TAB2_ZONES.dialogEstadoContainer,
      sel.TAB2_ZONES.dialogEstadoSelect,
      sel.STATE_VALUES.ABIERTO,
      'Abierto'
    );
    await clickButtonDirect(page, sel.TAB2_ZONES.dialogSaveButton);
    await waitMs(800);
    await waitAjaxIdle(page, 20000);
    await waitMs(800);
    await waitAjaxIdle(page, 15000);

    const msgs = await readPrimeMessages(page);
    if (msgs.length > 0) {
      logger.info('Mensajes tras guardar período de zona', {
        zoneCode: code,
        zoneName: name,
        openDateDisplay,
        messages: msgs.map((m) => m.text),
      });
    }
    const errMsg = msgs.find((m) => m.isError || m.isWarn);
    if (errMsg) {
      throw new Error(`Error creando período de zona ${name} (${openDateDisplay}): ${errMsg.text}`);
    }
  } finally {
    await closeDialogIfOpen(page, sel.TAB2_ZONES.dialog);
  }

  const verify = await readZonePeriodsRows(page, {
    zona: code,
    fecha: openDateDisplay,
    estado: sel.STATE_VALUES.ABIERTO,
  });
  const isOpen = verify.some(
    (r) => r.zona === String(code) && r.fechaCajasDiarias === openDateDisplay && /^abierto$/i.test(r.estado)
  );
  if (!isOpen) {
    throw new Error(`El período de zona ${name} (${openDateDisplay}) no apareció Abierto tras guardar.`);
  }
  return { ok: true, status: 'SUCCESS' };
}

/**
 * Ejecuta el flujo completo de cierre del día anterior y apertura del día actual
 * en BusinessNET, tomando la captura de pantalla final tras verificar ambos estados.
 */
async function executeCashClosingFlow({
  closeDateDisplay,
  openDateDisplay,
  screenshotPath,
  credentials = config.cashClosing,
  zones = config.cashClosing.zones,
} = {}) {
  const result = {
    ok: false,
    closeMultiredStatus: 'PENDING',
    closeServiredStatus: 'PENDING',
    closeDailyPeriodStatus: 'PENDING',
    closeZonePeriodsStatus: 'PENDING',
    openDailyPeriodStatus: 'PENDING',
    openServiredStatus: 'PENDING',
    openMultiredStatus: 'PENDING',
    finalValidationStatus: 'PENDING',
    screenshotPath: null,
    failedStage: null,
    error: null,
  };

  let browser = null;
  let page = null;
  let stage = 'LOGIN';
  try {
    const exe = resolveChromeExecutable();
    const timeoutMs = Number(credentials.timeoutMs || 45000);
    browser = await puppeteer.launch({
      ...(exe ? { executablePath: exe } : {}),
      headless: config.automation ? config.automation.headless !== false : true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--window-size=1440,1024',
      ],
      defaultViewport: { width: 1440, height: 1024 },
    });

    page = await browser.newPage();
    page.setDefaultTimeout(timeoutMs);

    logger.info('Iniciando sesión en BusinessNET para cierre y apertura de cajas', {
      closeDateDisplay,
      openDateDisplay,
    });
    await loginAndOpenModule(page, credentials, timeoutMs);

    // Inspección previa en pestaña 2 para evitar repetir cierres de zonas ya cerradas
    await switchTab(page, sel.TABS.cajasDiariasPorZonas, sel.TAB2_DAILY.filterFechaIni);
    const preZoneRows = await readZonePeriodsRows(page, {
      fecha: closeDateDisplay,
      estado: sel.STATE_VALUES.CERRADO,
    });
    const multiredAlreadyClosed = preZoneRows.some(
      (r) => r.zona === String(zones.MULTIRED.code) && r.fechaCajasDiarias === closeDateDisplay
    );
    const serviredAlreadyClosed = preZoneRows.some(
      (r) => r.zona === String(zones.SERVIRED.code) && r.fechaCajasDiarias === closeDateDisplay
    );

    // 1. Parte 1: Cierre de movimientos del día anterior (Tab 1)
    if (!multiredAlreadyClosed || !serviredAlreadyClosed) {
      await switchTab(page, sel.TABS.cajasDiarias, sel.TAB1.procesoContainer);
    }

    stage = 'CLOSE_MULTIRED';
    if (multiredAlreadyClosed) {
      result.closeMultiredStatus = 'SKIPPED_ALREADY_CLOSED';
    } else {
      await closeMovementForZone(page, zones.MULTIRED, closeDateDisplay);
      result.closeMultiredStatus = 'SUCCESS';
    }

    stage = 'CLOSE_SERVIRED';
    if (serviredAlreadyClosed) {
      result.closeServiredStatus = 'SKIPPED_ALREADY_CLOSED';
    } else {
      await closeMovementForZone(page, zones.SERVIRED, closeDateDisplay);
      result.closeServiredStatus = 'SUCCESS';
    }

    // 2. Parte 2: Cerrar períodos del día anterior (Tab 2)
    stage = 'CLOSE_DAILY_PERIOD';
    await switchTab(page, sel.TABS.cajasDiariasPorZonas, sel.TAB2_DAILY.filterFechaIni);
    const dailyClose = await closeDailyPeriodIfOpen(page, closeDateDisplay);
    result.closeDailyPeriodStatus = dailyClose.status;

    stage = 'CLOSE_ZONE_PERIODS';
    const multiredClosePeriod = await closeZonePeriodIfOpen(page, zones.MULTIRED, closeDateDisplay);
    const serviredClosePeriod = await closeZonePeriodIfOpen(page, zones.SERVIRED, closeDateDisplay);
    result.closeZonePeriodsStatus =
      multiredClosePeriod.status === 'SKIPPED_ALREADY_CLOSED' &&
      serviredClosePeriod.status === 'SKIPPED_ALREADY_CLOSED'
        ? 'SKIPPED_ALREADY_CLOSED'
        : 'SUCCESS';

    // 3. Parte 3: Apertura del día actual (Tab 2)
    stage = 'OPEN_DAILY_PERIOD';
    const dailyOpen = await openDailyPeriodIfNeeded(page, openDateDisplay);
    result.openDailyPeriodStatus = dailyOpen.status;

    stage = 'OPEN_SERVIRED';
    const serviredOpen = await openZonePeriodIfNeeded(page, zones.SERVIRED, openDateDisplay);
    result.openServiredStatus = serviredOpen.status;

    stage = 'OPEN_MULTIRED';
    const multiredOpen = await openZonePeriodIfNeeded(page, zones.MULTIRED, openDateDisplay);
    result.openMultiredStatus = multiredOpen.status;

    // 4. Parte 4: Validación final (mostrar exclusivamente registros ABIERTOS y comprobar ayer CERRADO)
    stage = 'FINAL_VALIDATION';
    const closedDailyVerify = await readDailyPeriodsRows(page, {
      fechaIni: closeDateDisplay,
      estado: sel.STATE_VALUES.CERRADO,
    });
    const closedZonesVerify = await readZonePeriodsRows(page, {
      fecha: closeDateDisplay,
      estado: sel.STATE_VALUES.CERRADO,
    });
    const prevClosedOk =
      closedDailyVerify.some((r) => r.fechaInicio === closeDateDisplay && /^cerrado$/i.test(r.estado)) &&
      closedZonesVerify.some((r) => r.zona === String(zones.SERVIRED.code) && r.fechaCajasDiarias === closeDateDisplay) &&
      closedZonesVerify.some((r) => r.zona === String(zones.MULTIRED.code) && r.fechaCajasDiarias === closeDateDisplay);
    if (!prevClosedOk) {
      throw new Error(`No se confirmó que todos los períodos de ${closeDateDisplay} quedaron cerrados.`);
    }

    // Limpiar filtros de texto y dejar solo Estado = Abierto en ambas tablas para validar y capturar
    const openDailyRows = await readDailyPeriodsRows(page, {
      fechaIni: '',
      estado: sel.STATE_VALUES.ABIERTO,
    });
    const openZoneRows = await readZonePeriodsRows(page, {
      zona: '',
      fecha: '',
      estado: sel.STATE_VALUES.ABIERTO,
    });

    const hasOpenDaily = openDailyRows.some(
      (r) =>
        r.fechaInicio === openDateDisplay &&
        r.fechaFinal === openDateDisplay &&
        /diari/i.test(r.tipoPeriodo) &&
        /^abierto$/i.test(r.estado)
    );
    const hasOpenServired = openZoneRows.some(
      (r) =>
        r.zona === String(zones.SERVIRED.code) &&
        r.fechaCajasDiarias === openDateDisplay &&
        /^abierto$/i.test(r.estado)
    );
    const hasOpenMultired = openZoneRows.some(
      (r) =>
        r.zona === String(zones.MULTIRED.code) &&
        r.fechaCajasDiarias === openDateDisplay &&
        /^abierto$/i.test(r.estado)
    );

    if (!hasOpenDaily || !hasOpenServired || !hasOpenMultired) {
      throw new Error(
        `Validación final incompleta para ${openDateDisplay}: diario=${hasOpenDaily}, SERVIRED=${hasOpenServired}, MULTIRED=${hasOpenMultired}`
      );
    }
    result.finalValidationStatus = 'SUCCESS';

    // 5. Parte 5: Captura automática del pantallazo
    stage = 'SCREENSHOT';
    await dismissWarningDialog(page);
    await page.evaluate(() => {
      document.querySelectorAll('.ui-growl-item-container').forEach((el) => {
        el.style.display = 'none';
      });
      window.scrollTo(0, 0);
    });
    await waitMs(400);

    fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: true });
    result.screenshotPath = screenshotPath;
    result.ok = true;
    return result;
  } catch (err) {
    result.failedStage = stage;
    result.error = err.message;
    if (stage === 'CLOSE_MULTIRED') result.closeMultiredStatus = 'FAILED';
    else if (stage === 'CLOSE_SERVIRED') result.closeServiredStatus = 'FAILED';
    else if (stage === 'CLOSE_DAILY_PERIOD') result.closeDailyPeriodStatus = 'FAILED';
    else if (stage === 'CLOSE_ZONE_PERIODS') result.closeZonePeriodsStatus = 'FAILED';
    else if (stage === 'OPEN_DAILY_PERIOD') result.openDailyPeriodStatus = 'FAILED';
    else if (stage === 'OPEN_SERVIRED') result.openServiredStatus = 'FAILED';
    else if (stage === 'OPEN_MULTIRED') result.openMultiredStatus = 'FAILED';
    else if (stage === 'FINAL_VALIDATION') result.finalValidationStatus = 'FAILED';
    logger.error('Error en automatización de cierre/apertura de cajas', {
      stage,
      closeDateDisplay,
      openDateDisplay,
      error: err.message,
    });
    return result;
  } finally {
    if (page) {
      await logoutBusinessNet(page);
    }
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

module.exports = {
  executeCashClosingFlow,
};

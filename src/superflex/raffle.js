'use strict';

const config = require('../config');
const sel = require('../config/superflexRaffleSelectors');
const logger = require('../logger').child('superflex.raffle');
const browser = require('./browser');
const session = require('./session');
const trayClient = require('./trayClient');
const errors = require('./errors');
const { isExactLotteryCodeMatch, normalizeLotteryCode } = require('../services/raffleService');

/**
 * Automatización Puppeteer en SuperFlex 2.0 para crear, configurar y aprobar
 * rifas/tómbolas en SERVIRED y MULTIRED.
 */

function norm(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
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
        const dlgs = document.querySelectorAll('.p-dialog');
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

async function selectPrimeDropdown(page, labelHintOrIdx, desiredValue, rootMode = 'document') {
  const opened = await page.evaluate(
    (hintOrIdx, mode) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();

      let root = document;
      if (mode === 'top-dialog') {
        const dlgs = document.querySelectorAll('.p-dialog');
        if (!dlgs.length) return { ok: false, reason: 'no-dialog' };
        root = dlgs[dlgs.length - 1];
      }

      const dds = Array.from(root.querySelectorAll('p-dropdown')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !el.classList.contains('p-disabled');
      });

      let target = null;
      if (typeof hintOrIdx === 'number') {
        target = dds[hintOrIdx] || null;
      } else {
        const hNorm = normalize(hintOrIdx);
        target =
          dds.find((dd) => {
            const lbl = dd.closest('.p-field, .field, [class*="col-"]')?.querySelector('label');
            return lbl && normalize(lbl.innerText).includes(hNorm);
          }) ||
          dds.find((dd) => normalize(dd.innerText).includes(hNorm));
      }

      if (!target) return { ok: false, reason: 'dropdown-not-found', count: dds.length };
      const trigger = target.querySelector('.p-dropdown-trigger, .p-dropdown-label') || target;
      trigger.click();
      return { ok: true };
    },
    labelHintOrIdx,
    rootMode
  );

  if (!opened.ok) return opened;

  await page
    .waitForFunction(
      () => document.querySelectorAll('.p-dropdown-item, li[role="option"]').length > 0,
      { timeout: 4000 }
    )
    .catch(() => {});
  await browser.waitMs(250);

  const picked = await page.evaluate((desired) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const target = normalize(desired);
    const items = Array.from(
      document.querySelectorAll('.p-dropdown-item, li[role="option"]')
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const avail = items.map((el) => el.innerText.trim());
    const exact = items.find((el) => normalize(el.innerText) === target);
    const partial = !exact && items.find((el) => normalize(el.innerText).includes(target));
    const chosen = exact || partial;
    if (!chosen) return { ok: false, reason: 'option-not-found', avail };
    chosen.click();
    return { ok: true, selected: chosen.innerText.trim() };
  }, desiredValue);

  await browser.waitMs(500);
  await waitForSpinnersGone(page, 6000);
  return picked;
}

async function setInputBySelectorOrLabel(page, { selector = null, labelHint = null, placeholderHint = null, value, rootMode = 'document' }) {
  const foundSelector = await page.evaluate(
    (opts) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();

      let root = document;
      if (opts.rootMode === 'top-dialog') {
        const dlgs = document.querySelectorAll('.p-dialog');
        if (!dlgs.length) return null;
        root = dlgs[dlgs.length - 1];
      }

      const inputs = Array.from(root.querySelectorAll('input')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !el.disabled && !el.readOnly;
      });

      let target = null;
      if (opts.selector) {
        const candidate = root.querySelector(opts.selector);
        if (candidate && candidate.getBoundingClientRect().width > 0 && !candidate.disabled) {
          target = candidate;
        }
      }
      if (!target && opts.placeholderHint) {
        const ph = normalize(opts.placeholderHint);
        target = inputs.find((el) => normalize(el.getAttribute('placeholder')).includes(ph)) || null;
      }
      if (!target && opts.labelHint) {
        const lh = normalize(opts.labelHint);
        target =
          inputs.find((el) => {
            const lbl = el.closest('.p-field, .field, [class*="col-"]')?.querySelector('label');
            return lbl && normalize(lbl.innerText).includes(lh);
          }) || null;
      }
      if (!target) return null;

      target.setAttribute('data-rf-target', '1');
      return '[data-rf-target="1"]';
    },
    { selector, labelHint, placeholderHint, rootMode }
  );

  if (!foundSelector) {
    return { ok: false, reason: 'input-not-found' };
  }

  await page.click(foundSelector, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(foundSelector, String(value), { delay: 20 });
  await page.evaluate((selStr) => {
    const el = document.querySelector(selStr);
    if (el) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      el.removeAttribute('data-rf-target');
    }
  }, foundSelector);
  await browser.waitMs(200);
  return { ok: true };
}

async function setCalendarInput(page, labelHint, calendarIndexFallback, value, rootMode = 'document') {
  const marked = await page.evaluate(
    (hint, fallbackIdx, mode) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
      let root = document;
      if (mode === 'top-dialog') {
        const dlgs = document.querySelectorAll('.p-dialog');
        if (!dlgs.length) return false;
        root = dlgs[dlgs.length - 1];
      }
      const cals = Array.from(root.querySelectorAll('p-calendar')).filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const h = normalize(hint);
      let cal =
        cals.find((c) => {
          const lbl = c.closest('.p-field, .field, [class*="col-"]')?.querySelector('label');
          return lbl && normalize(lbl.innerText).includes(h);
        }) || cals[fallbackIdx];
      const inp = cal && cal.querySelector('input');
      if (!inp) return false;
      inp.setAttribute('data-rf-cal', '1');
      return true;
    },
    labelHint,
    calendarIndexFallback,
    rootMode
  );
  if (!marked) return { ok: false, reason: 'calendar-not-found' };

  await page.click('[data-rf-cal="1"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('[data-rf-cal="1"]', String(value), { delay: 20 });
  await page.keyboard.press('Tab');
  await page.evaluate(() => {
    const el = document.querySelector('[data-rf-cal="1"]');
    if (el) {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      el.removeAttribute('data-rf-cal');
    }
    const h = document.querySelector('h1, h2, h3, .p-card-title');
    if (h) h.click();
  });
  await browser.waitMs(250);
  return { ok: true };
}

async function setTimeOnlyPicker(page, targetHHMM = '05:00') {
  const [targetHStr, targetMStr] = String(targetHHMM || '05:00').split(':');
  const targetH = Number.isInteger(Number(targetHStr)) ? Number(targetHStr) : 5;
  const targetM = Number.isInteger(Number(targetMStr)) ? Number(targetMStr) : 0;

  const hasClockBtn = await page.$(
    `sf-calendar-prime[inputid="timeonly"] button, ${sel.FORM.horaId} + button`
  );
  if (!hasClockBtn) {
    return setInputBySelectorOrLabel(page, {
      selector: sel.FORM.horaId,
      labelHint: 'Hora activación',
      value: targetHHMM || '05:00',
    });
  }

  const readCurrentTime = () =>
    page
      .$eval(sel.FORM.horaId, (el) => String(el.value || '').trim())
      .catch(() => '');

  const parseHM = (str) => {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(str || '').trim());
    if (!m) return null;
    return { h: Number(m[1]), m: Number(m[2]) };
  };

  await hasClockBtn.click();
  await page
    .waitForSelector('.p-timepicker', { timeout: 5000 })
    .catch(() => {});
  await browser.waitMs(350);

  let cur = parseHM(await readCurrentTime());
  if (!cur) {
    // Primer clic en flecha arriba inicializa el control cuando viene vacío
    await page.click('.p-timepicker .p-hour-picker button:first-child').catch(() => {});
    await browser.waitMs(150);
    cur = parseHM(await readCurrentTime());
  }

  if (cur && cur.h !== targetH) {
    const upSteps = (targetH - cur.h + 24) % 24;
    const downSteps = (cur.h - targetH + 24) % 24;
    const hourBtnSel =
      upSteps <= downSteps
        ? '.p-timepicker .p-hour-picker button:first-child'
        : '.p-timepicker .p-hour-picker button:last-child';
    const steps = Math.min(upSteps, downSteps);
    for (let i = 0; i < steps; i += 1) {
      await page.click(hourBtnSel);
      await browser.waitMs(60);
    }
  }

  cur = parseHM(await readCurrentTime());
  if (cur && cur.m !== targetM) {
    const upSteps = (targetM - cur.m + 60) % 60;
    const downSteps = (cur.m - targetM + 60) % 60;
    const minBtnSel =
      upSteps <= downSteps
        ? '.p-timepicker .p-minute-picker button:first-child'
        : '.p-timepicker .p-minute-picker button:last-child';
    const steps = Math.min(upSteps, downSteps);
    for (let i = 0; i < steps; i += 1) {
      await page.click(minBtnSel);
      await browser.waitMs(45);
    }
  }

  await page.keyboard.press('Escape').catch(() => {});
  await page
    .evaluate((horaSel) => {
      const h = document.querySelector('h1, h2, h3, .p-card-title');
      if (h) h.click();
      const el = document.querySelector(horaSel);
      if (el) {
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    }, sel.FORM.horaId)
    .catch(() => {});
  await browser.waitMs(300);

  const finalVal = await readCurrentTime();
  const finalParsed = parseHM(finalVal);
  if (!finalParsed || finalParsed.h !== targetH || finalParsed.m !== targetM) {
    return {
      ok: false,
      error: `Hora activación quedó en "${finalVal}" en lugar de "${String(targetH).padStart(2, '0')}:${String(targetM).padStart(2, '0')}".`,
    };
  }
  return { ok: true, value: finalVal };
}

async function setPrimeCheckbox(page, labelText, desiredState) {
  return page.evaluate((targetLabel, desired) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const target = normalize(targetLabel);
    const cbs = Array.from(document.querySelectorAll('p-checkbox')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const cb = cbs.find((el) => {
      const txt = normalize(el.parentElement?.innerText || el.innerText || '');
      return txt.includes(target);
    });
    if (!cb) return { ok: false, reason: 'checkbox-not-found', label: targetLabel };
    const isChecked =
      !!cb.querySelector('.p-checkbox-box.p-highlight') ||
      !!cb.querySelector('input:checked');
    if (isChecked !== Boolean(desired)) {
      const clickTarget = cb.querySelector('.p-checkbox-box, input') || cb;
      clickTarget.click();
    }
    return { ok: true, label: targetLabel, desired: Boolean(desired) };
  }, labelText, desiredState);
}

async function navigateToRafflesModule(page, leafName) {
  if (sel.MENU.formularioUrlRe.test(page.url() || '')) {
    await clickControlByText(page, sel.BUTTONS.cancelar).catch(() => {});
    await browser.waitMs(800);
  }

  const targetUrlRe =
    norm(leafName).includes('aprobacion') ? sel.MENU.aprobacionUrlRe : sel.MENU.solicitudUrlRe;
  if (targetUrlRe.test(page.url() || '')) {
    await waitForSpinnersGone(page, 6000);
    return;
  }

  const steps = [sel.MENU.root, sel.MENU.sub, leafName];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const nextStep = steps[i + 1] || null;

    const isVisibleByText = (targetText) =>
      page.evaluate((t) => {
        const normalize = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const target = normalize(t);
        return Array.from(document.querySelectorAll('a, span.layout-menuitem-text')).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && normalize(el.innerText).includes(target);
        });
      }, targetText);

    // Si ya está visible el siguiente nivel (o la hoja final), el padre ya está desplegado:
    // no hacer clic para evitar colapsarlo.
    if (await isVisibleByText(leafName)) {
      await clickControlByText(page, leafName);
      await browser.waitMs(1500);
      await waitForSpinnersGone(page, 8000);
      return;
    }
    if (nextStep && (await isVisibleByText(nextStep))) {
      continue;
    }

    // Esperar brevemente por si el menú lateral aún está cargando tras iniciar sesión
    await page
      .waitForFunction(
        (t) => {
          const normalize = (v) =>
            String(v || '')
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          const target = normalize(t);
          return Array.from(document.querySelectorAll('a, span.layout-menuitem-text')).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && normalize(el.innerText).includes(target);
          });
        },
        { timeout: 6000 },
        step
      )
      .catch(() => {});

    const res = await clickControlByText(page, step);
    if (!res.ok) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró el menú "${step}" en SuperFlex Rifas/Tómbolas.`
      );
    }
    await browser.waitMs(step === leafName ? 1800 : 900);
    await waitForSpinnersGone(page, 8000);
  }
}

async function checkExistingRaffleOnList(page, payload) {
  let latestList = null;
  const onListRes = async (res) => {
    try {
      if (!res.url().includes('/solicitar-rifa-tombola/listar') || res.status() >= 400) return;
      const json = await res.json().catch(() => null);
      if (json && Array.isArray(json.listado)) {
        latestList = json.listado;
      }
    } catch (_) {}
  };
  page.on('response', onListRes);
  try {
    const firstListPromise = page
      .waitForResponse(
        (res) => res.url().includes('/solicitar-rifa-tombola/listar') && res.status() < 400,
        { timeout: 15000 }
      )
      .catch(() => null);
    await clickControlByText(page, sel.BUTTONS.consultar);
    await firstListPromise;
    await browser.waitMs(800);
    await waitForSpinnersGone(page, 8000);

    const movedLast = await page.evaluate(() => {
      const btn = document.querySelector(
        'button.p-paginator-last:not([disabled]):not(.p-disabled)'
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (movedLast) {
      await browser.waitMs(1200);
      await waitForSpinnersGone(page, 8000);
    }
  } finally {
    page.off('response', onListRes);
  }

  const matchesFromApi = Array.isArray(latestList)
    ? latestList.filter(
        (r) =>
          String(r.fechaActivacion || '').trim() === payload.fechaActivacion &&
          norm(r.productoNombre) === norm(payload.producto) &&
          norm(r.subproductoNombre) === norm(payload.subproducto) &&
          norm(r.estado) !== 'rechazado'
      )
    : [];

  if (matchesFromApi.length > 0) {
    const exactName = matchesFromApi.find((r) => norm(r.nombre) === norm(payload.nombre));
    return exactName || matchesFromApi[matchesFromApi.length - 1];
  }

  // Fallback DOM de la última página
  const domRow = await page.evaluate((fechaTarget, prodTarget, subTarget) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const rows = Array.from(document.querySelectorAll('table tbody tr'));
    for (const tr of rows.reverse()) {
      const tds = Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim());
      if (
        tds[1] === fechaTarget &&
        normalize(tds[2]) === normalize(prodTarget) &&
        normalize(tds[3]) === normalize(subTarget) &&
        normalize(tds[7]) !== 'rechazado'
      ) {
        return {
          fechaActivacion: tds[1],
          productoNombre: tds[2],
          subproductoNombre: tds[3],
          nombre: tds[4],
          estado: tds[7],
        };
      }
    }
    return null;
  }, payload.fechaActivacion, payload.producto, payload.subproducto);

  return domRow;
}

async function selectCompanyInHierarchyModal(page, payload) {
  const prevCount = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  const openBtn = await clickControlByText(page, sel.BUTTONS.jerarquia);
  if (!openBtn.ok) {
    return { ok: false, error: 'No se encontró el botón Configuración de Rifas y Tómbolas Por Jerarquía.' };
  }

  await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length > n, { timeout: 6000 }, prevCount)
    .catch(() => {});
  await browser.waitMs(600);

  const pickJer = await selectPrimeDropdown(page, 0, payload.jerarquiaTipo || 'Empresa', 'top-dialog');
  if (!pickJer.ok) {
    return { ok: false, error: `No se pudo seleccionar la jerarquía "${payload.jerarquiaTipo}".` };
  }

  const dlgCountBeforeSearch = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  const clickedSearch = await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const btn = top && top.querySelector('button .pi-search')?.closest('button');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (!clickedSearch) {
    return { ok: false, error: 'No se encontró el botón de búsqueda de empresa en Jerarquía.' };
  }

  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length > n,
      { timeout: 6000 },
      dlgCountBeforeSearch
    )
    .catch(() => {});
  await waitForSpinnersGone(page, 8000);
  await browser.waitMs(800);

  const pickedCompany = await page.evaluate((targetName) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const t = normalize(targetName);
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    const match =
      rows.find((tr) =>
        Array.from(tr.querySelectorAll('td')).some((td) => normalize(td.innerText) === t)
      ) ||
      rows.find((tr) =>
        Array.from(tr.querySelectorAll('td')).some((td) => normalize(td.innerText).includes(t))
      );
    if (!match) {
      return {
        ok: false,
        available: rows.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim())),
      };
    }
    const selEl =
      match.querySelector('.p-radiobutton-box, .p-checkbox-box, input[type="radio"], button') ||
      match;
    selEl.click();
    return {
      ok: true,
      row: Array.from(match.querySelectorAll('td')).map((td) => td.innerText.trim()),
    };
  }, payload.companyName);

  if (!pickedCompany.ok) {
    return {
      ok: false,
      error: `No se encontró la empresa "${payload.companyName}" en el buscador de jerarquía.`,
    };
  }
  await browser.waitMs(600);

  const addRes = await clickControlByText(page, sel.BUTTONS.adicionar, 'top-dialog');
  if (!addRes.ok) {
    return { ok: false, error: 'No se pudo pulsar Adicionar en configuración de jerarquía.' };
  }
  await browser.waitMs(700);

  const rowAdded = await page.evaluate((targetName) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    return rows.some((tr) => normalize(tr.innerText).includes(normalize(targetName)));
  }, payload.companyName);

  if (!rowAdded) {
    return { ok: false, error: 'La empresa seleccionada no apareció en la tabla de jerarquía.' };
  }

  const confRes = await clickControlByText(page, sel.BUTTONS.confirmar, 'top-dialog');
  if (!confRes.ok) {
    return { ok: false, error: 'No se pudo confirmar la configuración de jerarquía.' };
  }
  await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length <= n, { timeout: 6000 }, prevCount)
    .catch(() => {});
  await browser.waitMs(500);
  return { ok: true };
}

async function selectExactLotteryInModal(page, expectedCode) {
  const expectedStr = normalizeLotteryCode(expectedCode);

  const dlgCountBefore = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  const clickedSearch = await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const btns = Array.from(top.querySelectorAll('button')).filter((b) =>
      b.querySelector('.pi-search')
    );
    if (btns[0]) {
      btns[0].click();
      return true;
    }
    return false;
  });
  if (!clickedSearch) {
    return { ok: false, error: 'No se encontró el botón buscador de Lotería en Premiación.' };
  }

  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length > n,
      { timeout: 6000 },
      dlgCountBefore
    )
    .catch(() => {});
  await waitForSpinnersGone(page, 8000);
  await browser.waitMs(600);

  // Filtrar en el campo Código de la cabecera
  const markedFilter = await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const inp = top && top.querySelector('table thead input, input');
    if (!inp) return false;
    inp.setAttribute('data-rf-lot-filter', '1');
    return true;
  });
  if (markedFilter) {
    await page.click('[data-rf-lot-filter="1"]', { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await page.type('[data-rf-lot-filter="1"]', expectedStr, { delay: 25 });
    await page.keyboard.press('Enter');
    await page.evaluate(() => {
      document.querySelector('[data-rf-lot-filter="1"]')?.removeAttribute('data-rf-lot-filter');
    });
    await browser.waitMs(1200);
    await waitForSpinnersGone(page, 8000);
  }

  let selectedLottery = null;
  const candidateCodesSeen = [];

  for (let pageIdx = 0; pageIdx < 8; pageIdx += 1) {
    const pageRows = await page.evaluate(() => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
      const dlgs = document.querySelectorAll('.p-dialog');
      const top = dlgs[dlgs.length - 1];
      const headers = Array.from(top.querySelectorAll('table thead th')).map((th) =>
        normalize(th.innerText)
      );
      const codeCol = headers.findIndex((h) => h === 'codigo');
      const nameCol = headers.findIndex((h) => h === 'nombre');
      const activeCol = headers.findIndex((h) => h === 'activo');

      const rows = Array.from(top.querySelectorAll('table tbody tr'));
      return {
        codeCol: codeCol >= 0 ? codeCol : 1,
        nameCol: nameCol >= 0 ? nameCol : 3,
        activeCol: activeCol >= 0 ? activeCol : 7,
        items: rows.map((tr, idx) => ({
          idx,
          cells: Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim()),
        })),
      };
    });

    for (const row of pageRows.items) {
      const codeCell = row.cells[pageRows.codeCol];
      if (!codeCell) continue;
      candidateCodesSeen.push(codeCell);
      if (isExactLotteryCodeMatch(codeCell, expectedStr)) {
        await page.evaluate((targetIdx) => {
          const dlgs = document.querySelectorAll('.p-dialog');
          const top = dlgs[dlgs.length - 1];
          const tr = top.querySelectorAll('table tbody tr')[targetIdx];
          if (tr) {
            const btn =
              tr.querySelector('.p-radiobutton-box, .p-checkbox-box, input[type="radio"], button') ||
              tr;
            btn.click();
          }
        }, row.idx);

        selectedLottery = {
          code: codeCell,
          name: row.cells[pageRows.nameCol] || '',
          active: row.cells[pageRows.activeCol] || '',
        };
        break;
      }
    }

    if (selectedLottery) break;

    const hasNext = await page.evaluate(() => {
      const dlgs = document.querySelectorAll('.p-dialog');
      const top = dlgs[dlgs.length - 1];
      const nextBtn = top.querySelector('button.p-paginator-next:not([disabled])');
      if (nextBtn) {
        nextBtn.click();
        return true;
      }
      return false;
    });
    if (!hasNext) break;
    await browser.waitMs(1200);
    await waitForSpinnersGone(page, 6000);
  }

  if (!selectedLottery) {
    return {
      ok: false,
      error: `No se encontró coincidencia exacta para el código de lotería ${expectedStr}. Códigos vistos: ${candidateCodesSeen.join(', ') || 'ninguno'}.`,
    };
  }

  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length <= n,
      { timeout: 6000 },
      dlgCountBefore
    )
    .catch(() => {});
  await browser.waitMs(700);

  // Verificar que el campo Lotería (*) en el formulario de Premiación quedó cargado
  const lotteryInputVal = await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const inp = top && top.querySelector('input[placeholder="Seleccione una opcion"]');
    return inp ? inp.value.trim() : '';
  });

  if (!lotteryInputVal) {
    return {
      ok: false,
      selectedLottery,
      error: 'El campo Lotería (*) no se cargó en Premiación tras seleccionar el registro.',
    };
  }

  return {
    ok: true,
    selectedLottery,
    lotteryInputVal,
  };
}

async function configurePremiacionModal(page, payload) {
  const prevCount = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  const openBtn = await clickControlByText(page, sel.BUTTONS.premiacion);
  if (!openBtn.ok) {
    return {
      ok: false,
      failedStage: 'LOTTERY_SELECTION',
      error: 'No se encontró el botón Configuración de Premiación.',
    };
  }

  await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length > n, { timeout: 6000 }, prevCount)
    .catch(() => {});
  await browser.waitMs(600);

  // 1) Lotería exacta
  const lotRes = await selectExactLotteryInModal(page, payload.expectedLotteryCode);
  if (!lotRes.ok) {
    return {
      ok: false,
      failedStage: 'LOTTERY_SELECTION',
      selectedLottery: lotRes.selectedLottery || null,
      error: lotRes.error,
    };
  }

  // 2) Fecha sorteo (*)
  const dlgBeforeDate = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const btns = Array.from(top.querySelectorAll('button')).filter((b) =>
      b.querySelector('.pi-search')
    );
    if (btns[1]) btns[1].click();
  });
  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length > n,
      { timeout: 6000 },
      dlgBeforeDate
    )
    .catch(() => {});
  await browser.waitMs(800);

  const pickedDate = await page.evaluate((isoDate, dmyDate) => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    const match =
      rows.find((tr) => {
        const t = tr.innerText.trim();
        return t.includes(isoDate) || t.includes(dmyDate);
      }) || (rows.length === 1 && !/no se encontr/i.test(rows[0].innerText) ? rows[0] : null);
    if (!match) {
      return {
        ok: false,
        available: rows.map((tr) => tr.innerText.trim()),
      };
    }
    const selEl =
      match.querySelector('.p-radiobutton-box, .p-checkbox-box, input[type="radio"], button') ||
      match;
    selEl.click();
    return { ok: true, selectedText: match.innerText.trim() };
  }, payload.fechaSorteo, payload.fechaActivacion);

  if (!pickedDate.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: `No se encontró la fecha de sorteo "${payload.fechaSorteo}" para la lotería ${payload.expectedLotteryCode}. Disponibles: ${(pickedDate.available || []).join(', ') || 'ninguna'}.`,
    };
  }

  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length <= n,
      { timeout: 6000 },
      dlgBeforeDate
    )
    .catch(() => {});
  await browser.waitMs(500);

  // 3) Tipo Premio (*)
  const tipoPremioPick = await selectPrimeDropdown(
    page,
    0,
    payload.tipoPremio || 'PREMIO MAYOR',
    'top-dialog'
  );
  if (!tipoPremioPick.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: `No se pudo seleccionar Tipo Premio "${payload.tipoPremio}".`,
    };
  }

  // 4) Premio (*)
  const dlgBeforePremio = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const btns = Array.from(top.querySelectorAll('button')).filter((b) =>
      b.querySelector('.pi-search')
    );
    if (btns[2]) btns[2].click();
  });
  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length > n,
      { timeout: 6000 },
      dlgBeforePremio
    )
    .catch(() => {});
  await browser.waitMs(800);

  const pickedPremio = await page.evaluate((targetCode, targetName) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const tc = normalize(targetCode);
    const tn = normalize(targetName);
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    const match =
      rows.find((tr) => {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => normalize(td.innerText));
        return (tc && tds[1] === tc) || (tn && tds[2] === tn);
      }) ||
      rows.find((tr) => normalize(tr.innerText).includes(tn)) ||
      rows.find((tr) => normalize(tr.innerText).includes('300 MIL'));
    if (!match) {
      return { ok: false, avail: rows.map((tr) => tr.innerText.trim()) };
    }
    const selEl =
      match.querySelector('.p-radiobutton-box, .p-checkbox-box, input[type="radio"], button') ||
      match;
    selEl.click();
    return {
      ok: true,
      row: Array.from(match.querySelectorAll('td')).map((td) => td.innerText.trim()),
    };
  }, payload.prizeCode, payload.prizeName);

  if (!pickedPremio.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: `No se encontró el premio "${payload.prizeName}" (${payload.prizeCode}) en el buscador.`,
    };
  }
  await page
    .waitForFunction(
      (n) => document.querySelectorAll('.p-dialog').length <= n,
      { timeout: 6000 },
      dlgBeforePremio
    )
    .catch(() => {});
  await browser.waitMs(500);

  // 5) Posición (*)
  const posRes = await setInputBySelectorOrLabel(page, {
    placeholderHint: sel.FORM.posicionPlaceholder,
    labelHint: 'Posición',
    value: String(payload.posicion || '1234'),
    rootMode: 'top-dialog',
  });
  if (!posRes.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: 'No se pudo ingresar la Posición en Premiación.',
    };
  }

  // 6) Adicionar y verificar fila en la tabla
  const addRes = await clickControlByText(page, sel.BUTTONS.adicionar, 'top-dialog');
  if (!addRes.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: 'No se pudo pulsar Adicionar en Premiación.',
    };
  }
  await browser.waitMs(800);

  const tableOk = await page.evaluate((posExpected) => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    return rows.some(
      (tr) => tr.querySelectorAll('td').length >= 4 && tr.innerText.includes(String(posExpected))
    );
  }, payload.posicion || '1234');

  if (!tableOk) {
    const toasts = await readToasts(page);
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      superflexMessage: toasts.map((t) => t.text).join(' | ') || null,
      error: 'El premio no se agregó a la tabla inferior de Premiación.',
    };
  }

  const confRes = await clickControlByText(page, sel.BUTTONS.confirmar, 'top-dialog');
  if (!confRes.ok) {
    return {
      ok: false,
      failedStage: 'PRIZE_CONFIGURATION',
      selectedLottery: lotRes.selectedLottery,
      error: 'No se pudo confirmar la configuración de Premiación.',
    };
  }
  await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length <= n, { timeout: 6000 }, prevCount)
    .catch(() => {});
  await browser.waitMs(500);

  return {
    ok: true,
    selectedLottery: lotRes.selectedLottery,
  };
}

async function configureMinQuantityModal(page, payload) {
  const prevCount = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
  const openBtn = await clickControlByText(page, sel.BUTTONS.cantidadMinima);
  if (!openBtn.ok) {
    return {
      ok: false,
      error: 'El botón Configuración Cantidad Mínima de Venta Por Jerarquía no está disponible.',
    };
  }

  const appeared = await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length > n, { timeout: 6000 }, prevCount)
    .then(() => true)
    .catch(() => false);
  await browser.waitMs(600);

  if (!appeared) {
    return {
      ok: false,
      error: 'No se abrió el modal de Cantidad Mínima de Venta Por Jerarquía.',
    };
  }

  const minQtyValue = String(payload.cantidadMinimaVenta ?? 5000);

  // Si ya estaba configurada exactamente la cantidad mínima requerida para Empresa, confirmar sin duplicar
  const alreadyConfigured = await page.evaluate((qtyStr) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    return rows.some((tr) => {
      const tds = Array.from(tr.querySelectorAll('td')).map((td) =>
        normalize(td.innerText).replace(/[.,\s]/g, '')
      );
      return (
        tds.length >= 4 &&
        normalize(tr.innerText).includes('EMPRESA') &&
        tds.some((c) => c === qtyStr)
      );
    });
  }, minQtyValue);

  if (alreadyConfigured) {
    await clickControlByText(page, sel.BUTTONS.confirmar, 'top-dialog');
    await page
      .waitForFunction((n) => document.querySelectorAll('.p-dialog').length <= n, { timeout: 6000 }, prevCount)
      .catch(() => {});
    await browser.waitMs(400);
    return { ok: true, alreadyConfigured: true };
  }

  // Si había una fila previa de EMPRESA con otro valor (ej. 500 antiguo), seleccionarla con radio y pulsar Eliminar
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const selectedStale = await page
      .evaluate((qtyStr) => {
        const normalize = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase();
        const dlgs = document.querySelectorAll('.p-dialog');
        const top = dlgs[dlgs.length - 1];
        if (!top) return false;
        const rows = Array.from(top.querySelectorAll('table tbody tr'));
        const stale = rows.find((tr) => {
          const tds = Array.from(tr.querySelectorAll('td')).map((td) =>
            normalize(td.innerText).replace(/[.,\s]/g, '')
          );
          return tds.length >= 4 && normalize(tr.innerText).includes('EMPRESA') && !tds.includes(qtyStr);
        });
        if (!stale) return false;
        const radio = stale.querySelector('.p-radiobutton-box, input[type="radio"]');
        if (!radio) return false;
        radio.click();
        return true;
      }, minQtyValue)
      .catch(() => false);
    if (!selectedStale) break;
    await browser.waitMs(450);
    await clickControlByText(page, 'Eliminar', 'top-dialog').catch(() => {});
    await browser.waitMs(450);
  }

  const pickJer = await selectPrimeDropdown(page, 0, payload.jerarquiaTipo || 'Empresa', 'top-dialog');
  if (!pickJer.ok) {
    return { ok: false, error: 'No se pudo seleccionar Empresa en Cantidad Mínima.' };
  }

  // Seleccionar empresa si hay buscador o dropdown
  const hasSearchBtn = await page.evaluate(() => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const btn = top && top.querySelector('button .pi-search')?.closest('button');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });

  if (hasSearchBtn) {
    const subPrev = await page.evaluate(() => document.querySelectorAll('.p-dialog').length);
    await page
      .waitForFunction((n) => document.querySelectorAll('.p-dialog').length > n, { timeout: 6000 }, subPrev)
      .catch(() => {});
    await waitForSpinnersGone(page, 6000);
    await browser.waitMs(600);

    const compPicked = await page.evaluate((targetName) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
      const t = normalize(targetName);
      const dlgs = document.querySelectorAll('.p-dialog');
      const top = dlgs[dlgs.length - 1];
      const rows = Array.from(top.querySelectorAll('table tbody tr'));
      const match =
        rows.find((tr) => normalize(tr.innerText).includes(t)) || rows[0];
      if (!match) return false;
      const selEl =
        match.querySelector('.p-radiobutton-box, .p-checkbox-box, input[type="radio"], button') ||
        match;
      selEl.click();
      return true;
    }, payload.companyName);

    if (!compPicked) {
      return { ok: false, error: `No se pudo seleccionar "${payload.companyName}" en Cantidad Mínima.` };
    }
    await page
      .waitForFunction((n) => document.querySelectorAll('.p-dialog').length <= n, { timeout: 6000 }, subPrev)
      .catch(() => {});
    await browser.waitMs(500);
  }

  // Ingresar cantidad mínima (p-inputnumber dentro del modal, sin tocar Buscador)
  const qtySet = await setInputBySelectorOrLabel(page, {
    selector: 'p-inputnumber input',
    labelHint: 'Cantidad Mínima',
    placeholderHint: 'Cantidad Mínima',
    value: minQtyValue,
    rootMode: 'top-dialog',
  });
  if (!qtySet.ok) {
    return { ok: false, error: 'No se encontró el campo Cantidad mínima de venta.' };
  }

  const addRes = await clickControlByText(page, sel.BUTTONS.adicionar, 'top-dialog');
  if (!addRes.ok) {
    return { ok: false, error: 'No se pudo pulsar Adicionar en Cantidad Mínima.' };
  }
  await browser.waitMs(700);

  const rowAdded = await page.evaluate((qtyStr) => {
    const dlgs = document.querySelectorAll('.p-dialog');
    const top = dlgs[dlgs.length - 1];
    const rows = Array.from(top.querySelectorAll('table tbody tr'));
    return rows.some(
      (tr) =>
        tr.querySelectorAll('td').length >= 2 &&
        tr.innerText.replace(/[.,]/g, '').includes(qtyStr)
    );
  }, minQtyValue);

  if (!rowAdded) {
    return { ok: false, error: 'El registro de cantidad mínima no apareció en la tabla inferior.' };
  }

  const confRes = await clickControlByText(page, sel.BUTTONS.confirmar, 'top-dialog');
  if (!confRes.ok) {
    return { ok: false, error: 'No se pudo confirmar la cantidad mínima de venta.' };
  }
  await page
    .waitForFunction((n) => document.querySelectorAll('.p-dialog').length <= n, { timeout: 6000 }, prevCount)
    .catch(() => {});
  await browser.waitMs(500);

  return { ok: true };
}

async function saveOrUpdateRaffleForm(page, mode = 'guardar') {
  let saveApiResp = null;
  const onSaveRes = async (res) => {
    try {
      const u = res.url();
      if (!u.includes('/api-admin-ms-rifas-tombolas/')) return;
      const m = res.request().method();
      if ((m === 'POST' || m === 'PUT') && !/listar|consultar/i.test(u)) {
        const json = await res.json().catch(() => null);
        saveApiResp = { status: res.status(), url: u, json };
      }
    } catch (_) {}
  };
  page.on('response', onSaveRes);
  try {
    await dismissToasts(page);
    const primaryLabel = mode === 'actualizar' ? sel.BUTTONS.actualizar : sel.BUTTONS.guardar;
    let btnRes = await clickControlByText(page, primaryLabel);
    if (!btnRes.ok && mode === 'actualizar') {
      btnRes = await clickControlByText(page, sel.BUTTONS.guardar);
    }
    if (!btnRes.ok && mode === 'guardar') {
      btnRes = await clickControlByText(page, sel.BUTTONS.crear);
    }
    if (!btnRes.ok) {
      return { ok: false, notFound: true, error: `No se encontró el botón ${primaryLabel} en el formulario.` };
    }
    await browser.waitMs(2500);
    await waitForSpinnersGone(page, 10000);
  } finally {
    page.off('response', onSaveRes);
  }

  const toasts = await readToasts(page);
  const errToast = toasts.find((t) => t.isError);
  if (errToast || (saveApiResp && saveApiResp.status >= 400)) {
    const msg =
      (errToast && errToast.text) ||
      (saveApiResp && saveApiResp.json && saveApiResp.json.mensaje) ||
      `HTTP ${saveApiResp && saveApiResp.status}`;
    return { ok: false, superflexMessage: msg, toasts, error: msg };
  }
  return {
    ok: true,
    superflexMessage:
      (saveApiResp && saveApiResp.json && saveApiResp.json.mensaje) ||
      toasts.map((t) => t.text).join(' | ') ||
      null,
    toasts,
  };
}

async function openPendingRaffleForEdit(page, payload) {
  if (sel.MENU.formularioUrlRe.test(page.url() || '')) {
    return { ok: true, alreadyInForm: true };
  }

  const selectRadioOnCurrentPage = () =>
    page.evaluate((fechaTarget, nombreTarget) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
      const rows = Array.from(document.querySelectorAll('table tbody tr'));
      const candidates = rows.filter((tr) => {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim());
        return tds[1] === fechaTarget && normalize(tds[7]) === 'PENDIENTE';
      });
      const exactMatches = candidates.filter((tr) => {
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim());
        return normalize(tds[4]) === normalize(nombreTarget);
      });
      const pool = exactMatches.length > 0 ? exactMatches : candidates;
      const match = pool.length > 0 ? pool[pool.length - 1] : null;
      if (!match) return false;
      const radio =
        match.querySelector('.p-radiobutton-box, input[type="radio"]') ||
        match.querySelector('td');
      if (radio) {
        radio.click();
        return true;
      }
      return false;
    }, payload.fechaActivacion, payload.nombre);

  let selectedRadio = false;
  if (sel.MENU.solicitudUrlRe.test(page.url() || '')) {
    selectedRadio = await selectRadioOnCurrentPage();
  }

  if (!selectedRadio) {
    if (!sel.MENU.solicitudUrlRe.test(page.url() || '')) {
      await navigateToRafflesModule(page, sel.MENU.solicitud);
    }
    await checkExistingRaffleOnList(page, payload);
    selectedRadio = await selectRadioOnCurrentPage();
  }

  if (!selectedRadio) {
    return { ok: false, error: 'No se pudo seleccionar el registro PENDIENTE para editar.' };
  }
  await browser.waitMs(700);

  const editClick = await clickControlByText(page, 'Editar');
  if (!editClick.ok) {
    return { ok: false, error: 'No se encontró o habilitó el botón Editar tras seleccionar la rifa PENDIENTE.' };
  }
  await page
    .waitForFunction(() => /\/formulario/i.test(window.location.href), { timeout: 8000 })
    .catch(() => {});
  await browser.waitMs(1500);
  await waitForSpinnersGone(page, 8000);
  return { ok: true };
}

async function approvePendingRaffle(page, payload) {
  await navigateToRafflesModule(page, sel.MENU.aprobacion);
  await waitForSpinnersGone(page, 8000);
  await browser.waitMs(700);

  // Filtros: Estado = PENDIENTE, Fecha solicitud, Producto = RIFA, Subproducto = VENTA RIFAS, Nombre
  await selectPrimeDropdown(page, 0, 'PENDIENTE');
  await setCalendarInput(page, 'Fecha solicitud', 0, payload.fechaActivacion);
  await selectPrimeDropdown(page, 1, payload.producto || 'RIFA');
  await browser.waitMs(600);
  await selectPrimeDropdown(page, 2, payload.subproducto || 'VENTA RIFAS');
  await setInputBySelectorOrLabel(page, {
    placeholderHint: 'Escribir Nombre',
    value: payload.nombre,
  });

  let pendingRowsApi = null;
  const onAprobListRes = async (res) => {
    try {
      if (!res.url().includes('/api-admin-ms-rifas-tombolas/') || res.status() >= 400) return;
      if (res.url().includes('listar') || res.url().includes('consultar')) {
        const json = await res.json().catch(() => null);
        if (json && Array.isArray(json.listado)) {
          pendingRowsApi = json.listado;
        }
      }
    } catch (_) {}
  };
  page.on('response', onAprobListRes);
  try {
    await clickControlByText(page, sel.BUTTONS.consultar);
    await browser.waitMs(2000);
    await waitForSpinnersGone(page, 8000);
  } finally {
    page.off('response', onAprobListRes);
  }

  const matchRow = await page.evaluate(
    (fechaTarget, nombreTarget, prodTarget, subTarget) => {
      const normalize = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
      const rows = Array.from(document.querySelectorAll('table tbody tr'));
      for (let i = 0; i < rows.length; i += 1) {
        const tr = rows[i];
        const tds = Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim());
        if (tds.length < 5) continue;
        if (
          normalize(tds[1]) === normalize(prodTarget) &&
          normalize(tds[2]) === normalize(subTarget) &&
          normalize(tds[3]) === normalize(nombreTarget)
        ) {
          return { idx: i, cells: tds };
        }
      }
      return {
        idx: -1,
        available: rows.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.innerText.trim())),
      };
    },
    payload.fechaActivacion,
    payload.nombre,
    payload.producto,
    payload.subproducto
  );

  if (matchRow.idx < 0) {
    return {
      ok: false,
      error: `No se encontró la solicitud PENDIENTE "${payload.nombre}" para aprobar. Filas visibles: ${JSON.stringify(matchRow.available)}`,
    };
  }

  // Click únicamente el botón verde de aprobar (NUNCA Rechazar)
  let approveApiResp = null;
  const onApproveRes = async (res) => {
    try {
      const u = res.url();
      if (!u.includes('/api-admin-ms-rifas-tombolas/')) return;
      if (/aprobar/i.test(u) || res.request().method() === 'POST' || res.request().method() === 'PUT') {
        if (/listar|consultar/i.test(u)) return;
        const json = await res.json().catch(() => null);
        approveApiResp = { status: res.status(), url: u, json };
      }
    } catch (_) {}
  };
  page.on('response', onApproveRes);
  try {
    const clickedApprove = await page.evaluate((rowIdx) => {
      const tr = document.querySelectorAll('table tbody tr')[rowIdx];
      if (!tr) return false;
      const headers = Array.from(document.querySelectorAll('table thead th')).map((th) =>
        th.innerText.trim().toLowerCase()
      );
      const approveCol = headers.findIndex((h) => h.includes('aprobar'));
      const targetCell = approveCol >= 0 ? tr.querySelectorAll('td')[approveCol] : tr;
      const btn =
        targetCell?.querySelector('button, a') ||
        tr.querySelector('button .pi-check, button .fa-check')?.closest('button');
      if (!btn) return false;
      btn.click();
      return true;
    }, matchRow.idx);

    if (!clickedApprove) {
      return { ok: false, error: 'No se encontró el botón Aprobar en la fila de la rifa.' };
    }

    await browser.waitMs(1200);
    // Si aparece diálogo de confirmación, pulsar Sí / Aceptar / Confirmar
    await page
      .evaluate(() => {
        const confirmDlg = document.querySelector('.p-confirm-dialog, .p-dialog');
        if (!confirmDlg) return;
        const btns = Array.from(confirmDlg.querySelectorAll('button')).filter(
          (b) => b.getBoundingClientRect().width > 0
        );
        const yes = btns.find((b) => /^(si|sí|aceptar|confirmar|aprobar)$/i.test(b.innerText.trim()));
        if (yes) yes.click();
      })
      .catch(() => {});

    await browser.waitMs(2200);
    await waitForSpinnersGone(page, 8000);
  } finally {
    page.off('response', onApproveRes);
  }

  const toasts = await readToasts(page);
  const errToast = toasts.find((t) => t.isError);
  if (errToast || (approveApiResp && approveApiResp.status >= 400)) {
    return {
      ok: false,
      superflexMessage:
        (errToast && errToast.text) ||
        (approveApiResp && approveApiResp.json && approveApiResp.json.mensaje) ||
        `HTTP ${approveApiResp && approveApiResp.status}`,
      error: 'SuperFlex rechazó la aprobación de la rifa.',
    };
  }

  // Re-consultar en Solicitud o Aprobación para confirmar estado APROBADO
  await navigateToRafflesModule(page, sel.MENU.solicitud);
  const verified = await checkExistingRaffleOnList(page, payload);
  const approvedOk = verified && norm(verified.estado) === 'aprobado';
  const raffleId =
    (verified && verified.id) ||
    (Array.isArray(pendingRowsApi) && pendingRowsApi[0] && pendingRowsApi[0].id) ||
    null;

  if (!approvedOk) {
    return {
      ok: false,
      raffleId,
      superflexMessage: toasts.map((t) => t.text).join(' | ') || null,
      error: `La rifa no quedó en estado APROBADO tras aprobar (estado actual: ${(verified && verified.estado) || 'no encontrado'}).`,
    };
  }

  return {
    ok: true,
    raffleId,
    superflexMessage:
      (approveApiResp && approveApiResp.json && approveApiResp.json.mensaje) ||
      toasts.map((t) => t.text).join(' | ') ||
      'Aprobada correctamente',
  };
}

async function executeCreateAndApproveRaffle({ payload, deps = {} }) {
  const workerCfg = deps.workerCfg || config.superflex.worker;
  const url = deps.url || config.superflex.url;
  const tray = deps.trayClient || trayClient;
  const brw = deps.browser || browser;
  const sess = deps.session || session;
  const company = workerCfg.company || payload.company || 'SUPERFLEX';

  let page = null;
  let mac = null;
  let selectedLottery = null;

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
        failedStage: 'LOGIN',
        errorCode: 'LOGIN_FAILED',
        error: loginRes.error || 'No se pudo iniciar sesión en SuperFlex.',
        stages: {
          lotterySelection: 'FAILED',
          creation: 'FAILED',
          configuration: 'FAILED',
          approval: 'FAILED',
        },
      };
    }

    // 1) Navegar a Solicitud de Rifas y Tombolas y verificar si ya existe
    try {
      await navigateToRafflesModule(page, sel.MENU.solicitud);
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
        await navigateToRafflesModule(page, sel.MENU.solicitud);
      } else {
        throw navErr;
      }
    }

    const existing = await checkExistingRaffleOnList(page, payload);
    if (existing && norm(existing.estado) === 'aprobado') {
      logger.info('La rifa ya existe aprobada en SuperFlex; evitando duplicado', {
        company,
        fecha: payload.fechaActivacion,
        nombre: existing.nombre,
        raffleId: existing.id,
      });
      return {
        ok: true,
        company,
        mac,
        alreadyExists: true,
        raffleId: existing.id || null,
        selectedLotteryCode: String(payload.expectedLotteryCode),
        selectedLotteryName: null,
        superflexMessage: `Rifa existente ya aprobada: ${existing.nombre}`,
        stages: {
          lotterySelection: 'SKIPPED_ALREADY_APPROVED',
          creation: 'SKIPPED_ALREADY_APPROVED',
          configuration: 'SKIPPED_ALREADY_APPROVED',
          approval: 'ALREADY_APPROVED',
        },
      };
    }

    // Si ya existe como PENDIENTE, abrir edición para asegurar Cantidad Mínima, actualizar y aprobar
    if (existing && norm(existing.estado) === 'pendiente') {
      logger.info('Se encontró solicitud PENDIENTE previa; completando cantidad mínima y aprobando', {
        company,
        nombre: existing.nombre,
        raffleId: existing.id,
      });
      const pendingPayload = {
        ...payload,
        nombre: existing.nombre || payload.nombre,
      };
      const editPending = await openPendingRaffleForEdit(page, pendingPayload);
      if (!editPending.ok) {
        return {
          ok: false,
          company,
          mac,
          raffleId: existing.id || null,
          selectedLotteryCode: String(payload.expectedLotteryCode),
          failedStage: 'MIN_QUANTITY_CONFIGURATION',
          error: editPending.error,
          stages: {
            lotterySelection: 'SUCCESS',
            creation: 'SUCCESS',
            configuration: 'FAILED',
            approval: 'PENDING',
          },
        };
      }
      const timePending = await setTimeOnlyPicker(page, payload.horaActivacion || '05:00');
      if (!timePending.ok) {
        logger.warn('No se pudo ajustar Hora activación al editar rifa pendiente', {
          company,
          error: timePending.error,
        });
      }
      const cantPending = await configureMinQuantityModal(page, pendingPayload);
      if (!cantPending.ok) {
        return {
          ok: false,
          company,
          mac,
          raffleId: existing.id || null,
          selectedLotteryCode: String(payload.expectedLotteryCode),
          failedStage: 'MIN_QUANTITY_CONFIGURATION',
          error: cantPending.error,
          stages: {
            lotterySelection: 'SUCCESS',
            creation: 'SUCCESS',
            configuration: 'FAILED',
            approval: 'PENDING',
          },
        };
      }
      if (!cantPending.alreadyConfigured) {
        const updPending = await saveOrUpdateRaffleForm(page, 'actualizar');
        if (!updPending.ok && !updPending.notFound) {
          return {
            ok: false,
            company,
            mac,
            raffleId: existing.id || null,
            selectedLotteryCode: String(payload.expectedLotteryCode),
            failedStage: 'UPDATE',
            superflexMessage: updPending.superflexMessage || updPending.error,
            error: `SuperFlex rechazó la actualización de la solicitud pendiente: ${updPending.error}`,
            stages: {
              lotterySelection: 'SUCCESS',
              creation: 'SUCCESS',
              configuration: 'FAILED',
              approval: 'PENDING',
            },
          };
        }
      }
      const apprExisting = await approvePendingRaffle(page, pendingPayload);
      return {
        ok: apprExisting.ok,
        company,
        mac,
        raffleId: apprExisting.raffleId || existing.id || null,
        selectedLotteryCode: String(payload.expectedLotteryCode),
        superflexMessage: apprExisting.superflexMessage || null,
        failedStage: apprExisting.ok ? null : 'APPROVAL',
        error: apprExisting.ok ? null : apprExisting.error,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'SUCCESS',
          approval: apprExisting.ok ? 'SUCCESS' : 'FAILED',
        },
      };
    }

    // 2) Crear solicitud nueva
    const crearBtn = await clickControlByText(page, sel.BUTTONS.crear);
    if (!crearBtn.ok) {
      return {
        ok: false,
        company,
        mac,
        failedStage: 'CREATION_FORM',
        error: 'No se encontró el botón Crear en Solicitud de Rifas y Tómbolas.',
        stages: {
          lotterySelection: 'PENDING',
          creation: 'FAILED',
          configuration: 'PENDING',
          approval: 'PENDING',
        },
      };
    }
    await browser.waitMs(1800);
    await waitForSpinnersGone(page, 8000);
    await dismissToasts(page);

    // Producto y Subproducto
    const prodPick = await selectPrimeDropdown(page, 0, payload.producto || 'RIFA');
    if (!prodPick.ok) {
      throw new Error(`No se pudo seleccionar Producto "${payload.producto}".`);
    }
    await browser.waitMs(800);

    const subPick = await selectPrimeDropdown(page, 1, payload.subproducto || 'VENTA RIFAS');
    if (!subPick.ok) {
      throw new Error(`No se pudo seleccionar Subproducto "${payload.subproducto}".`);
    }
    await browser.waitMs(1000);

    // Campos generales
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.nombrePlaceholder,
      labelHint: 'Nombre (*)',
      value: payload.nombre,
    });
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.nombreCortoPlaceholder,
      labelHint: 'Nombre corto',
      value: payload.nombreCorto,
    });
    await setCalendarInput(page, 'Fecha activación', 0, payload.fechaActivacion);
    const timeRes = await setTimeOnlyPicker(page, payload.horaActivacion || '05:00');
    if (!timeRes.ok) {
      throw new Error(timeRes.error || 'No se pudo establecer la Hora activación a 05:00.');
    }
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.valorPlaceholder,
      labelHint: 'Valor',
      value: String(payload.valor ?? 500),
    });
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.cifrasPlaceholder,
      labelHint: 'Cifras',
      value: String(payload.cifras ?? 4),
    });
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.seriePlaceholder,
      labelHint: 'Serie',
      value: String(payload.serie ?? '1'),
    });
    await setInputBySelectorOrLabel(page, {
      placeholderHint: sel.FORM.colillaPlaceholder,
      labelHint: 'Cantidad por colilla',
      value: String(payload.cantidadPorColilla ?? 1),
    });
    if (payload.cantNumero) {
      await setInputBySelectorOrLabel(page, {
        placeholderHint: sel.FORM.cantNumPlaceholder,
        labelHint: 'Cant. Número',
        value: String(payload.cantNumero),
      });
    }

    // Checkboxes y Tipo Números (PAR en SERVIRED, IMPAR en MULTIRED)
    await setPrimeCheckbox(page, 'Tecnología PC', payload.tecnologiaPc !== false);
    await setPrimeCheckbox(page, 'Móvil', Boolean(payload.movil));
    await setPrimeCheckbox(page, 'Obligatorio Aleatorio', payload.obligatorioAleatorio !== false);
    await setPrimeCheckbox(page, 'Activar', payload.activar !== false);
    await setPrimeCheckbox(
      page,
      'Aplica Redencion PuntosFlex',
      payload.aplicaRedencionPuntosFlex !== false
    );
    await setPrimeCheckbox(page, 'Asignar Incentivo', Boolean(payload.asignarIncentivo));
    await setPrimeCheckbox(page, 'Activar Reserva', Boolean(payload.activarReserva));

    const tipoNumPick = await selectPrimeDropdown(page, 2, payload.tipoNumeros || 'AMBOS');
    if (!tipoNumPick.ok) {
      return {
        ok: false,
        company,
        mac,
        failedStage: 'CONFIGURATION',
        error: `No se pudo seleccionar Tipo Números "${payload.tipoNumeros}".`,
        stages: {
          lotterySelection: 'PENDING',
          creation: 'FAILED',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // 3) Configuración de Jerarquía
    const jerRes = await selectCompanyInHierarchyModal(page, payload);
    if (!jerRes.ok) {
      return {
        ok: false,
        company,
        mac,
        failedStage: 'HIERARCHY_CONFIGURATION',
        error: jerRes.error,
        stages: {
          lotterySelection: 'PENDING',
          creation: 'FAILED',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // 4) Configuración de Premiación (incluye selección EXACTA de lotería)
    const premRes = await configurePremiacionModal(page, payload);
    selectedLottery = premRes.selectedLottery || null;
    if (!premRes.ok) {
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: premRes.failedStage || 'PRIZE_CONFIGURATION',
        superflexMessage: premRes.superflexMessage || null,
        error: premRes.error,
        stages: {
          lotterySelection: premRes.failedStage === 'LOTTERY_SELECTION' ? 'FAILED' : 'SUCCESS',
          creation: 'FAILED',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // 5) Primer guardado: registrar solicitud antes de Cantidad Mínima
    const firstSaveRes = await saveOrUpdateRaffleForm(page, 'guardar');
    if (!firstSaveRes.ok) {
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'SAVE',
        superflexMessage: firstSaveRes.superflexMessage || firstSaveRes.error,
        error: `SuperFlex no permitió guardar la rifa: ${firstSaveRes.error}`,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'FAILED',
          configuration: 'SUCCESS',
          approval: 'PENDING',
        },
      };
    }

    // Reabrir en modo edición si SuperFlex redirigió al listado tras Guardar
    const editReady = await openPendingRaffleForEdit(page, payload);
    if (!editReady.ok) {
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'MIN_QUANTITY_CONFIGURATION',
        superflexMessage: firstSaveRes.superflexMessage || null,
        error: editReady.error,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // 6) Cantidad Mínima de Venta Por Jerarquía (requiere solicitud previamente registrada)
    const cantRes = await configureMinQuantityModal(page, payload);
    if (!cantRes.ok) {
      const toasts = await readToasts(page);
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'MIN_QUANTITY_CONFIGURATION',
        superflexMessage: toasts.map((t) => t.text).join(' | ') || firstSaveRes.superflexMessage || null,
        error: cantRes.error,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // 7) Actualizar solicitud tras configurar Cantidad Mínima (si hay botón Actualizar/Guardar activo)
    const updateSaveRes = await saveOrUpdateRaffleForm(page, 'actualizar');
    if (!updateSaveRes.ok && !updateSaveRes.notFound) {
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'UPDATE',
        superflexMessage: updateSaveRes.superflexMessage || updateSaveRes.error,
        error: `SuperFlex rechazó la actualización tras configurar cantidad mínima: ${updateSaveRes.error}`,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'FAILED',
          approval: 'PENDING',
        },
      };
    }

    // Verificar existencia tras guardar/actualizar
    await navigateToRafflesModule(page, sel.MENU.solicitud);
    const savedRow = await checkExistingRaffleOnList(page, payload);
    if (!savedRow) {
      return {
        ok: false,
        company,
        mac,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'SAVE_VERIFICATION',
        superflexMessage: (updateSaveRes && updateSaveRes.superflexMessage) || firstSaveRes.superflexMessage || null,
        error: 'No se pudo confirmar que la rifa recién guardada exista en el listado.',
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'FAILED',
          configuration: 'SUCCESS',
          approval: 'PENDING',
        },
      };
    }

    // 8) Aprobación de Rifas y Tómbolas
    const apprRes = await approvePendingRaffle(page, payload);
    if (!apprRes.ok) {
      return {
        ok: false,
        company,
        mac,
        raffleId: apprRes.raffleId || savedRow.id || null,
        selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
        selectedLotteryName: selectedLottery ? selectedLottery.name : null,
        failedStage: 'APPROVAL',
        superflexMessage: apprRes.superflexMessage || null,
        error: apprRes.error,
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'SUCCESS',
          approval: 'FAILED',
        },
      };
    }

    return {
      ok: true,
      company,
      mac,
      raffleId: apprRes.raffleId || savedRow.id || null,
      selectedLotteryCode: selectedLottery ? selectedLottery.code : String(payload.expectedLotteryCode),
      selectedLotteryName: selectedLottery ? selectedLottery.name : null,
      superflexMessage: apprRes.superflexMessage || (updateSaveRes && updateSaveRes.superflexMessage) || firstSaveRes.superflexMessage || 'OK',
      stages: {
        lotterySelection: 'SUCCESS',
        creation: 'SUCCESS',
        configuration: 'SUCCESS',
        approval: 'SUCCESS',
      },
    };
  } catch (err) {
    if (page) {
      await brw.captureEvidence(page, 'raffle-error').catch(() => null);
    }
    const msg = String((err && err.message) || err);
    if (
      /protocolTimeout|Runtime\.callFunctionOn|timed out|Target closed|Session closed|Execution context|detached/i.test(
        msg
      )
    ) {
      await brw.closeBrowser().catch(() => {});
      sess.resetSessionState();
    }
    return {
      ok: false,
      company,
      mac,
      selectedLotteryCode: selectedLottery ? selectedLottery.code : null,
      selectedLotteryName: selectedLottery ? selectedLottery.name : null,
      failedStage: 'UNEXPECTED',
      error: msg,
      stages: {
        lotterySelection: selectedLottery ? 'SUCCESS' : 'FAILED',
        creation: 'FAILED',
        configuration: 'FAILED',
        approval: 'FAILED',
      },
    };
  }
}

module.exports = {
  executeCreateAndApproveRaffle,
};

'use strict';

const config = require('../config');
const selectors = require('../config/superflexSecuritySelectors');
const logger = require('../logger').child('superflex.passwordReset');
const browser = require('./browser');
const trayClient = require('./trayClient');
const errors = require('./errors');
const { normText, getOrigin, firstVisibleSelector } = require('./domHelpers');

let lastSecuritySessionActive = false;

function resetSecuritySessionState() {
  lastSecuritySessionActive = false;
}

function isSessionExpiredResponse(status, apiMessage) {
  if (status === 401 || status === 403) return true;
  const msg = String(apiMessage || '');
  if (!msg) return false;
  return /sesi(?:o|ó|Ã³|\uFFFD)n.*expir|vuelva\s+a\s+iniciar\s+sesi|token.*expir|unauthorized|no\s+autorizado/i.test(
    msg
  );
}

if (typeof browser.onBrowserReset === 'function') {
  browser.onBrowserReset(resetSecuritySessionState);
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
      (spinnerSels) => {
        const spinners = Array.from(document.querySelectorAll((spinnerSels || []).join(',')));
        return !spinners.some((el) => {
          const r = el.getBoundingClientRect();
          const st = window.getComputedStyle(el);
          return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
        });
      },
      { timeout: timeoutMs },
      selectors.EDIT_USER.spinnerSelectors
    )
    .catch(() => {});
}

async function isSecurityLoginPage(page) {
  try {
    const hasPass = await firstVisibleSelector(page, selectors.LOGIN.passwordInput);
    if (hasPass) return true;
    const href = page.url() || '';
    if (/\/login(?:[?#]|$)/i.test(href)) {
      const hasUser = await firstVisibleSelector(page, selectors.LOGIN.usernameInput);
      return !!hasUser;
    }
    return false;
  } catch (_) {
    return false;
  }
}

async function isSecuritySessionActive(page) {
  try {
    if (await isSecurityLoginPage(page)) return false;
    const foundIndicator = await firstVisibleSelector(
      page,
      selectors.LOGIN.sessionActiveIndicator
    );
    if (foundIndicator) return true;
    const hasText = await page.evaluate((texts) => {
      const bodyText = (document.body ? document.body.innerText : '').toLowerCase();
      return (texts || []).some((t) => bodyText.includes(String(t).toLowerCase()));
    }, selectors.LOGIN.sessionActiveTexts);
    return !!hasText;
  } catch (_) {
    return false;
  }
}

async function waitForSubmitEnabled(page, timeoutMs = 5000) {
  await page
    .waitForFunction(
      (btnSels, btnTexts) => {
        for (const sel of btnSels || []) {
          for (const el of document.querySelectorAll(sel)) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && !el.disabled) return true;
          }
        }
        for (const el of document.querySelectorAll('button, input[type="submit"], a')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0 || el.disabled) continue;
          const txt = (el.innerText || el.value || '').trim().toLowerCase();
          if ((btnTexts || []).some((t) => txt.includes(t.toLowerCase()))) return true;
        }
        return false;
      },
      { timeout: timeoutMs },
      selectors.LOGIN.submitButton,
      selectors.LOGIN.submitButtonTexts
    )
    .catch(() => {});
}

async function performSecurityLogin(page, { user, password, timeoutMs }) {
  const waitTimeout = Math.min(timeoutMs || 15000, 15000);
  if ((page.url() || '').includes('codesa.com.co')) {
    await page
      .waitForFunction(
        () => document.body && document.body.innerText.includes('Version Instalada:'),
        { timeout: 8000 }
      )
      .catch(() => {});
    await browser.waitMs(800);
  }

  await page
    .waitForFunction(
      (userSels, passSels) => {
        const hasVis = (sels) =>
          (sels || []).some((sel) =>
            Array.from(document.querySelectorAll(sel)).some((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && !el.disabled;
            })
          );
        return hasVis(userSels) && hasVis(passSels);
      },
      { timeout: waitTimeout },
      selectors.LOGIN.usernameInput,
      selectors.LOGIN.passwordInput
    )
    .catch(() => {});

  const userSel = await firstVisibleSelector(page, selectors.LOGIN.usernameInput);
  const passSel = await firstVisibleSelector(page, selectors.LOGIN.passwordInput);
  if (!userSel || !passSel) {
    return { ok: false, error: 'Campos de login del módulo de seguridad no encontrados.' };
  }

  await page.click(userSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(userSel, String(user), { delay: 25 });
  await browser.waitMs(200);

  await page.click(passSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(passSel, String(password), { delay: 25 });
  await browser.waitMs(300);

  await waitForSubmitEnabled(page, 5000);

  let apiLoginError = null;
  const onLoginResponse = async (res) => {
    try {
      if (res.url().includes('/autenticacion-admin/login') && res.status() >= 400) {
        const data = await res.json().catch(() => null);
        if (data && data.mensaje) {
          apiLoginError = String(data.mensaje).trim();
        }
      }
    } catch {
      // ignorar errores leyendo respuesta
    }
  };

  page.on('response', onLoginResponse);
  try {
    const submitSel = await firstVisibleSelector(page, selectors.LOGIN.submitButton);
    if (submitSel) {
      await page.click(submitSel);
    } else {
      await page.evaluate((texts) => {
        const btns = Array.from(document.querySelectorAll('button, input[type="submit"], a'));
        const m = btns.find((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0 || el.disabled) return false;
          const txt = (el.innerText || el.value || '').trim().toLowerCase();
          return (texts || []).some((t) => txt.includes(t.toLowerCase()));
        });
        if (m) m.click();
      }, selectors.LOGIN.submitButtonTexts);
    }

    await page
      .waitForFunction(
        (activeSels, errSels) => {
          if (!/\/login(?:[?#]|$)/i.test(window.location.href)) return true;
          const hasVis = (sels) =>
            (sels || []).some((sel) =>
              Array.from(document.querySelectorAll(sel)).some((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              })
            );
          if (hasVis(activeSels)) return true;
          return (errSels || []).some((sel) => {
            const el = document.querySelector(sel);
            return el && el.innerText && el.innerText.trim().length > 0;
          });
        },
        { timeout: 15000 },
        selectors.LOGIN.sessionActiveIndicator,
        selectors.LOGIN.errorIndicator
      )
      .catch(() => {});

    await browser.settle(page, 5000);
    await browser.waitMs(1000);
  } finally {
    page.off('response', onLoginResponse);
  }

  if (await isSecuritySessionActive(page)) {
    lastSecuritySessionActive = true;
    return { ok: true };
  }

  const domErr = await page.evaluate((errSels) => {
    for (const sel of errSels || []) {
      const el = document.querySelector(sel);
      if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
    }
    return null;
  }, selectors.LOGIN.errorIndicator);

  lastSecuritySessionActive = false;
  return {
    ok: false,
    error:
      apiLoginError ||
      domErr ||
      'El módulo de seguridad de SuperFlex rechazó las credenciales o no cargó el menú.',
  };
}

async function ensureSecurityLoggedIn(page, opts = {}) {
  const url = opts.url || config.superflex.securityUrl;
  const user = opts.user || config.superflex.worker.user;
  const password = opts.password || config.superflex.worker.password;
  const timeoutMs = opts.timeoutMs || config.superflex.worker.timeoutMs || 30000;
  const forceRelogin = Boolean(opts.forceRelogin);

  if (forceRelogin) {
    resetSecuritySessionState();
    await page
      .evaluate(() => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch (_) {
          // ignorar restricciones de storage
        }
      })
      .catch(() => {});
  } else {
    const currentUrl = page.url() || '';
    const sameOrigin =
      currentUrl &&
      currentUrl !== 'about:blank' &&
      getOrigin(url) &&
      getOrigin(currentUrl) === getOrigin(url);

    if (sameOrigin && (await isSecuritySessionActive(page))) {
      logger.info('Reutilizando sesión activa de SuperFlex Security', { user, url: currentUrl });
      lastSecuritySessionActive = true;
      return { ok: true, reused: true };
    }
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await browser.settle(page, 6000);
  await browser.waitMs(1200);

  if (!forceRelogin && (await isSecuritySessionActive(page))) {
    logger.info('Sesión persistente de SuperFlex Security activa tras navegar', { user });
    lastSecuritySessionActive = true;
    return { ok: true, reused: true };
  }

  if (await isSecurityLoginPage(page)) {
    logger.info('Iniciando sesión en SuperFlex Security', { user, forceRelogin });
    const loginRes = await performSecurityLogin(page, { user, password, timeoutMs });
    return { ...loginRes, reused: false };
  }

  if (forceRelogin && (await isSecuritySessionActive(page))) {
    lastSecuritySessionActive = true;
    return { ok: true, reused: true };
  }

  lastSecuritySessionActive = false;
  return {
    ok: false,
    error: 'No se pudo determinar el estado de sesión en SuperFlex Security.',
  };
}

async function clickExactAnchorOrButton(page, targetText) {
  const target = normText(targetText);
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
        return Array.from(document.querySelectorAll('a, button')).some((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            !el.disabled &&
            !el.classList.contains('p-disabled') &&
            normalize(el.innerText) === t
          );
        });
      },
      { timeout: 8000 },
      target
    )
    .catch(() => {});

  return page.evaluate((t) => {
    const normalize = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const els = Array.from(document.querySelectorAll('a, button'));
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (
        r.width === 0 ||
        r.height === 0 ||
        el.disabled ||
        el.classList.contains('p-disabled')
      ) {
        continue;
      }
      if (normalize(el.innerText || el.textContent) === t) {
        el.click();
        return true;
      }
    }
    return false;
  }, target);
}

async function navigateToUsersAdmin(page) {
  // Si quedó abierta la pantalla de edición de un usuario anterior, cancelar primero
  const onEditPage = await page.evaluate((heading) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const t = norm(heading);
    return Array.from(document.querySelectorAll('h1, h2, h3, h4, .p-card-title')).some(
      (el) => el.getBoundingClientRect().width > 0 && norm(el.innerText).includes(t)
    );
  }, selectors.EDIT_USER.headingText);

  if (onEditPage) {
    await clickExactAnchorOrButton(page, selectors.EDIT_USER.cancelButtonText).catch(() => false);
    await browser.waitMs(800);
  }

  // Si ya estamos en "Administrar Usuarios" con el selector de Empresa visible, reutilizar
  const alreadyOnUsersList =
    /\/app\/admin\/usuario(?:[?#]|$)/i.test(page.url() || '') &&
    (await page.evaluate(() => {
      const dd = document.querySelector('p-dropdown');
      return !!(dd && dd.getBoundingClientRect().width > 0);
    }));

  if (alreadyOnUsersList) {
    return;
  }

  // En sesiones reutilizadas el submenú "Administración de usuarios" puede seguir visible
  const subAlreadyVisible = await page.evaluate((subTxt) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const t = norm(subTxt);
    return Array.from(document.querySelectorAll('a')).some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && norm(el.innerText) === t;
    });
  }, selectors.MENU.usersSubmenuText);

  if (!subAlreadyVisible) {
    const okRoot = await clickExactAnchorOrButton(page, selectors.MENU.rootText);
    if (!okRoot) {
      throw new errors.SuperFlexError(
        'MENU_NOT_FOUND',
        `No se encontró el menú "${selectors.MENU.rootText}" en SuperFlex Security.`
      );
    }
    await browser.waitMs(800);
  }

  const okSub = await clickExactAnchorOrButton(page, selectors.MENU.usersSubmenuText);
  if (!okSub) {
    throw new errors.SuperFlexError(
      'MENU_NOT_FOUND',
      `No se encontró la opción "${selectors.MENU.usersSubmenuText}" en SuperFlex Security.`
    );
  }

  await page
    .waitForFunction(() => !!document.querySelector('p-dropdown'), { timeout: 10000 })
    .catch(() => {});
  await waitForSpinnerGone(page, 8000);
  await browser.waitMs(600);
}

async function selectCompanyInUsersList(page, targetCompanyFull) {
  const alreadySelected = await page.evaluate((targetFull) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const dd = document.querySelector('p-dropdown');
    const hasFilter = document.querySelectorAll('table thead th input').length > 0;
    return !!(dd && norm(dd.innerText).includes(norm(targetFull)) && hasFilter);
  }, targetCompanyFull);

  if (alreadySelected) {
    return;
  }

  const opened = await page.evaluate(() => {
    const dds = Array.from(document.querySelectorAll('p-dropdown')).filter((dd) => {
      const r = dd.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        !dd.classList.contains('p-disabled') &&
        !dd.querySelector('.p-disabled')
      );
    });
    if (dds.length === 0) return false;
    const target =
      dds.find((dd) => /empresa|seleccione/i.test(dd.innerText || '')) || dds[0];
    const trigger = target.querySelector('.p-dropdown-trigger, .p-dropdown-label') || target;
    trigger.click();
    return true;
  });

  if (!opened) {
    throw new errors.SuperFlexError(
      'COMPANY_SELECT_FAILED',
      'No se encontró el selector de Empresa en Administración de Usuarios.'
    );
  }

  await page
    .waitForFunction(
      () =>
        document.querySelectorAll('.p-dropdown-item, li[role="option"], p-dropdownitem li')
          .length > 0,
      { timeout: 5000 }
    )
    .catch(() => {});
  await browser.waitMs(250);

  const picked = await page.evaluate((targetFull) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
    const target = norm(targetFull);
    const items = Array.from(
      document.querySelectorAll('.p-dropdown-item, li[role="option"], p-dropdownitem li')
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const match =
      items.find((li) => norm(li.innerText) === target) ||
      items.find((li) => norm(li.innerText).includes(target));
    if (!match) {
      return { ok: false, available: items.map((i) => i.innerText.trim()) };
    }
    match.click();
    return { ok: true, text: match.innerText.trim() };
  }, targetCompanyFull);

  if (!picked.ok) {
    throw new errors.SuperFlexError(
      'COMPANY_SELECT_FAILED',
      `No se encontró la empresa "${targetCompanyFull}" en Administración de Usuarios.`
    );
  }

  await page
    .waitForFunction(
      () => document.querySelectorAll('table thead th input').length > 0,
      { timeout: 10000 }
    )
    .catch(() => {});
  await waitForSpinnerGone(page, 8000);
  await browser.waitMs(500);
}

async function searchUserByDocument(page, cleanDoc) {
  const thSel = await page.evaluate((keyword) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    const ths = Array.from(document.querySelectorAll('table thead th'));
    const th = ths.find((t) => norm(t.innerText).includes(norm(keyword)));
    const inp = th ? th.querySelector('input') : null;
    if (!inp) return null;
    inp.setAttribute('data-sf-doc-filter', '1');
    return 'input[data-sf-doc-filter="1"]';
  }, selectors.USERS_LIST.identificationHeaderKeyword);

  if (!thSel) {
    throw new errors.SuperFlexError(
      'SEARCH_INPUT_NOT_FOUND',
      'No se encontró el campo de búsqueda por número de identificación en SuperFlex Security.'
    );
  }

  await dismissToasts(page);

  let identApiResponded = false;
  let identApiCount = null;
  let identApiStatus = null;
  let identApiError = null;
  const onIdentResponse = async (res) => {
    try {
      const u = res.url();
      if (!u.includes('/usuario/usuario-por-ident')) return;
      identApiResponded = true;
      identApiStatus = res.status();
      const data = await res.json().catch(() => null);
      if (identApiStatus >= 400) {
        identApiError = (data && data.mensaje) || `HTTP ${identApiStatus}`;
        identApiCount = 0;
      } else if (data && Array.isArray(data.listado)) {
        identApiCount = data.listado.length;
      }
    } catch {
      // ignorar
    }
  };

  page.on('response', onIdentResponse);
  try {
    await page.click(thSel, { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await page.type(thSel, cleanDoc, { delay: 30 });
    await page.keyboard.press('Enter');

    await page
      .waitForFunction(
        (doc, emptyInds) => {
          const rows = Array.from(document.querySelectorAll('table tbody tr'));
          const hasExact = rows.some((tr) =>
            Array.from(tr.querySelectorAll('td')).some((td) => td.innerText.trim() === doc)
          );
          if (hasExact) return true;
          const bodyNorm = (document.body ? document.body.innerText : '').toLowerCase();
          return (emptyInds || []).some((ind) => bodyNorm.includes(ind.toLowerCase()));
        },
        { timeout: 10000 },
        cleanDoc,
        selectors.USERS_LIST.emptyTableIndicators
      )
      .catch(() => {});

    await waitForSpinnerGone(page, 8000);
    await browser.waitMs(600);
  } finally {
    page.off('response', onIdentResponse);
  }

  const domExpiredText = await page
    .evaluate(() => {
      const texts = [];
      for (const el of document.querySelectorAll('.p-toast-detail, .p-toast-summary, .p-toast-message')) {
        if (el && el.innerText) texts.push(el.innerText);
      }
      if (document.body && document.body.innerText) {
        texts.push(document.body.innerText);
      }
      return texts.join(' ');
    })
    .catch(() => '');

  const sessionExpired =
    isSessionExpiredResponse(identApiStatus, identApiError) ||
    (await isSecurityLoginPage(page)) ||
    /sesi(?:o|ó|Ã³|\uFFFD)n\s+ha\s+expirado|vuelva\s+a\s+iniciar\s+sesi/i.test(domExpiredText);

  if (sessionExpired) {
    resetSecuritySessionState();
    throw new errors.SuperFlexSessionExpiredError(
      identApiError || 'La sesión de SuperFlex Security ha expirado.'
    );
  }

  if (identApiResponded && identApiCount === 0 && identApiError) {
    logger.info('Búsqueda de usuario en Security sin resultados', {
      document: cleanDoc,
      apiMessage: identApiError,
    });
  }
}

async function selectAndEditUser(page, cleanDoc) {
  const rowRes = await page.evaluate((doc, checkboxSels) => {
    const rows = Array.from(document.querySelectorAll('table tbody tr'));
    const match = rows.find((tr) =>
      Array.from(tr.querySelectorAll('td')).some((td) => td.innerText.trim() === doc)
    );
    if (!match) {
      return { found: false };
    }
    let box = null;
    for (const sel of checkboxSels || []) {
      box = match.querySelector(sel);
      if (box) break;
    }
    if (!box) {
      return { found: true, checked: false, reason: 'checkbox-not-found' };
    }
    const alreadyChecked =
      box.classList.contains('p-highlight') ||
      box.getAttribute('aria-checked') === 'true' ||
      box.checked === true ||
      Boolean(match.querySelector('input[type="checkbox"]:checked'));
    if (!alreadyChecked) {
      box.click();
    }
    return {
      found: true,
      checked: true,
      rowText: match.innerText.replace(/\s+/g, ' ').trim(),
    };
  }, cleanDoc, selectors.USERS_LIST.checkboxSelectors);

  if (!rowRes.found) {
    throw new errors.SuperFlexDocumentNotFoundError(cleanDoc);
  }
  if (!rowRes.checked) {
    throw new errors.SuperFlexError(
      'USER_SELECT_FAILED',
      `No se pudo seleccionar el usuario con documento ${cleanDoc}.`
    );
  }

  await page
    .waitForFunction(
      (btnText) => {
        const norm = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const t = norm(btnText);
        return Array.from(document.querySelectorAll('button')).some((b) => {
          const r = b.getBoundingClientRect();
          return (
            r.width > 0 &&
            r.height > 0 &&
            !b.disabled &&
            !b.classList.contains('p-disabled') &&
            norm(b.innerText) === t
          );
        });
      },
      { timeout: 5000 },
      selectors.USERS_LIST.editButtonText
    )
    .catch(() => {});

  const editClicked = await clickExactAnchorOrButton(page, selectors.USERS_LIST.editButtonText);
  if (!editClicked) {
    throw new errors.SuperFlexError(
      'EDIT_BUTTON_NOT_FOUND',
      'No fue posible hacer clic en el botón Editar tras seleccionar al usuario.'
    );
  }

  await page
    .waitForFunction(
      (editHeading, resetTxt) => {
        const norm = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const bodyNorm = norm(document.body ? document.body.innerText : '');
        return bodyNorm.includes(norm(editHeading)) && bodyNorm.includes(norm(resetTxt));
      },
      { timeout: 10000 },
      selectors.EDIT_USER.headingText,
      selectors.EDIT_USER.resetControlText
    )
    .catch(() => {});
  await waitForSpinnerGone(page, 8000);
  await browser.waitMs(400);
}

async function triggerAndConfirmReset(page, cleanDoc, { requestId, company }) {
  await dismissToasts(page);

  const clickedReset = await page.evaluate((targetText) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const target = norm(targetText);
    const candidates = Array.from(
      document.querySelectorAll('em, u, button, a, span[role="button"]')
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const t = norm(el.innerText || el.textContent);
      return t === target && !t.includes('cambio de contrasena');
    });

    // Preferir <em style="cursor: pointer"> que envuelve a <u>Restablecer contraseña</u>
    const preferred =
      candidates.find((el) => el.tagName === 'EM' && !!el.querySelector('u')) ||
      candidates.find((el) => el.tagName === 'U') ||
      candidates.find((el) => el.tagName === 'BUTTON' || el.tagName === 'A') ||
      candidates[0];

    if (!preferred) return { ok: false };
    preferred.click();
    return { ok: true, tag: preferred.tagName };
  }, selectors.EDIT_USER.resetControlText);

  if (!clickedReset.ok) {
    throw new errors.SuperFlexError(
      'RESET_CONTROL_NOT_FOUND',
      'No se encontró la opción "Restablecer contraseña" en Editar usuario.'
    );
  }

  // Esperar diálogo de confirmación ("Información" / "¿Está seguro de restablecer la contraseña?")
  const dialogAppeared = await page
    .waitForFunction(
      (dialogSels, acceptTxt) => {
        const norm = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const dialogs = Array.from(document.querySelectorAll((dialogSels || []).join(',')));
        return dialogs.some((dlg) => {
          const r = dlg.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          const btnOk = Array.from(dlg.querySelectorAll('button')).some(
            (b) => b.getBoundingClientRect().width > 0 && norm(b.innerText) === norm(acceptTxt)
          );
          return btnOk || norm(dlg.innerText).includes('restablecer');
        });
      },
      { timeout: 8000 },
      selectors.EDIT_USER.confirmDialogSelectors,
      selectors.EDIT_USER.confirmButtonText
    )
    .then(() => true)
    .catch(() => false);

  if (!dialogAppeared) {
    throw new errors.SuperFlexError(
      'RESET_DIALOG_NOT_FOUND',
      'No apareció la ventana de confirmación para restablecer la contraseña.'
    );
  }

  const ignoredEndpoints = [
    'validarToken',
    'fecha-hora',
    'admin-security/menu',
    'validar-acceso',
    'usuario-por-empresa',
    'usuario-por-ident',
  ];

  let resetApiOk = false;
  let resetApiMessage = null;
  let resetApiError = null;
  const pendingResetPromises = new Set();

  const onResetResponse = (res) => {
    const p = (async () => {
      try {
        const u = res.url();
        if (!u.includes('/mt-api/')) return;
        if (ignoredEndpoints.some((frag) => u.includes(frag))) return;
        const method = String(res.request().method() || '').toUpperCase();
        const isMutating = method === 'POST' || method === 'PUT' || method === 'PATCH';
        const data = await res.json().catch(() => null);
        const apiMsg =
          data && (data.mensaje || data.message || data.msj)
            ? String(data.mensaje || data.message || data.msj).trim()
            : null;

        if (res.status() >= 400) {
          if (!resetApiOk && apiMsg && !resetApiError) {
            resetApiError = apiMsg;
          }
          logger.warn('Respuesta de error al restablecer contraseña', {
            requestId,
            company,
            document: cleanDoc,
            status: res.status(),
            url: u,
            message: apiMsg,
          });
          return;
        }

        if (isMutating && res.status() >= 200 && res.status() < 300 && /restablec|clave|contrasena|password|usuario|security/i.test(u)) {
          logger.info('Respuesta HTTP exitosa al restablecer contraseña', {
            requestId,
            company,
            document: cleanDoc,
            method,
            status: res.status(),
            url: u,
            message: apiMsg,
          });
          resetApiOk = true;
          if (apiMsg) resetApiMessage = apiMsg;
        }
      } catch {
        // ignorar errores leyendo respuesta
      }
    })();
    pendingResetPromises.add(p);
    p.finally(() => pendingResetPromises.delete(p));
  };

  page.on('response', onResetResponse);
  try {
    const accepted = await page.evaluate(
      (dialogSels, acceptTxt) => {
        const norm = (v) =>
          String(v || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const t = norm(acceptTxt);
        const dialogs = Array.from(document.querySelectorAll((dialogSels || []).join(',')));
        for (const dlg of dialogs) {
          if (dlg.getBoundingClientRect().width === 0) continue;
          const btn = Array.from(dlg.querySelectorAll('button')).find(
            (b) =>
              b.getBoundingClientRect().width > 0 &&
              !b.disabled &&
              !b.classList.contains('p-disabled') &&
              norm(b.innerText) === t
          );
          if (btn) {
            btn.click();
            return true;
          }
        }
        return false;
      },
      selectors.EDIT_USER.confirmDialogSelectors,
      selectors.EDIT_USER.confirmButtonText
    );

    if (!accepted) {
      throw new errors.SuperFlexError(
        'RESET_ACCEPT_FAILED',
        'No se encontró o no estaba habilitado el botón Aceptar en la confirmación.'
      );
    }

    await page
      .waitForFunction(
        (dialogSels) => {
          const hasToast = !!document.querySelector(
            '.p-toast-message-success, .p-toast-message-info, .p-toast-message-error, .p-toast-message-warn, .p-message-success, .p-message-error'
          );
          if (hasToast) return true;
          const dialogs = Array.from(document.querySelectorAll((dialogSels || []).join(',')));
          const anyDialogOpen = dialogs.some((d) => {
            const r = d.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          return !anyDialogOpen;
        },
        { timeout: 12000 },
        selectors.EDIT_USER.confirmDialogSelectors
      )
      .catch(() => {});

    await waitForSpinnerGone(page, 8000);
    await browser.waitMs(600);
    await browser.settle(page, 5000);
  } finally {
    page.off('response', onResetResponse);
    await Promise.allSettled(Array.from(pendingResetPromises));
  }

  const toastState = await page.evaluate(() => {
    const collect = (sel) =>
      Array.from(document.querySelectorAll(sel))
        .map((e) => (e.innerText || '').trim())
        .filter(Boolean);
    return {
      successToasts: collect('.p-toast-message-success, .p-message-success, .alert-success'),
      infoToasts: collect('.p-toast-message-info'),
      errorToasts: Array.from(
        new Set(
          collect(
            '.p-toast-message-error, .p-toast-message-warn, .p-message-error, .ui-messages-error'
          )
        )
      ),
    };
  });

  if (resetApiError) {
    throw new errors.SuperFlexError('RESET_FAILED', resetApiError);
  }
  if (toastState.errorToasts.length > 0 && toastState.successToasts.length === 0) {
    throw new errors.SuperFlexError('RESET_FAILED', toastState.errorToasts.join(' | '));
  }

  const positiveInfoToast = toastState.infoToasts.find((t) =>
    /restablec|correcta|exito|éxito|satisfact|enviad|clave|contrasena|contraseña/i.test(t)
  );
  const confirmationMessage =
    toastState.successToasts[0] || positiveInfoToast || resetApiMessage || null;

  if (!resetApiOk && !confirmationMessage) {
    throw new errors.SuperFlexError(
      'RESET_NOT_CONFIRMED',
      'SuperFlex no confirmó el restablecimiento de la contraseña.'
    );
  }

  // Dejar la vista limpia regresando al listado
  await clickExactAnchorOrButton(page, selectors.EDIT_USER.cancelButtonText).catch(() => false);
  await browser.waitMs(400);

  return (
    confirmationMessage || 'Restablecimiento confirmado por SuperFlex Security.'
  );
}

/**
 * Ejecuta el procedimiento completo de restablecimiento de contraseña en
 * https://prod-superflex-security.codesa.com.co/sf-admin-web-security/login
 */
async function executePasswordReset({ document, requestId = null, deps = {} }) {
  const workerCfg = deps.workerCfg || config.superflex.worker;
  const securityUrl = deps.securityUrl || config.superflex.securityUrl;
  const tray = deps.trayClient || trayClient;
  const brw = deps.browser || browser;
  const company = String(workerCfg.company || '').trim().toUpperCase();
  const companyFullName = selectors.COMPANY_NAMES[company];

  let page = null;
  let mac = null;

  try {
    if (!securityUrl || !workerCfg.user || !workerCfg.password || !companyFullName) {
      throw new errors.SuperFlexNotConfiguredError(
        'Falta configuración de SuperFlex Security (URL, empresa o credenciales).'
      );
    }
    const macInfo = await tray.getMacInfo();
    if (!macInfo.reachable || !macInfo.mac) {
      throw new errors.SuperFlexTrayUnavailableError(
        `No fue posible obtener la dirección MAC desde superflex-tray-icon.jar (${macInfo.error || 'sin respuesta'}).`
      );
    }
    mac = macInfo.mac;

    logger.info('Iniciando restablecimiento de contraseña en SuperFlex Security', {
      requestId,
      company,
      document,
      mac,
    });

    page = brw.getSecurityPage ? await brw.getSecurityPage() : await brw.getPage();

    // 1) Iniciar o reutilizar sesión en el módulo de seguridad
    const loginRes = await ensureSecurityLoggedIn(page, {
      url: securityUrl,
      user: workerCfg.user,
      password: workerCfg.password,
      timeoutMs: workerCfg.timeoutMs,
    });
    if (!loginRes.ok) {
      throw new errors.SuperFlexLoginFailedError(loginRes.error);
    }

    // 2–4) Navegar, seleccionar empresa y buscar usuario (reintento automático si sesión expiró)
    const cleanDoc = String(document).trim();
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await navigateToUsersAdmin(page);
        await selectCompanyInUsersList(page, companyFullName);
        await searchUserByDocument(page, cleanDoc);
        break;
      } catch (stepErr) {
        const expired =
          stepErr instanceof errors.SuperFlexSessionExpiredError ||
          (await isSecurityLoginPage(page));
        if (attempt === 1 && expired) {
          logger.warn('Sesión expirada en SuperFlex Security; forzando nuevo login y reintentando', {
            requestId,
            company,
            document: cleanDoc,
            reason: stepErr.message,
          });
          const retry = await ensureSecurityLoggedIn(page, {
            url: securityUrl,
            user: workerCfg.user,
            password: workerCfg.password,
            timeoutMs: workerCfg.timeoutMs,
            forceRelogin: true,
          });
          if (!retry.ok) {
            throw new errors.SuperFlexSessionExpiredError(retry.error);
          }
          continue;
        }
        throw stepErr;
      }
    }

    // 5) Verificar coincidencia exacta, marcar check y pulsar Editar
    await selectAndEditUser(page, cleanDoc);

    // 6 & 7) Clic en "Restablecer contraseña" -> Aceptar -> Validar confirmación
    const confirmationMessage = await triggerAndConfirmReset(page, cleanDoc, {
      requestId,
      company,
    });

    logger.info('Restablecimiento de contraseña completado en SuperFlex Security', {
      requestId,
      company,
      document: cleanDoc,
      mac,
      confirmationMessage,
    });

    return {
      ok: true,
      company,
      document: cleanDoc,
      mac,
      confirmationMessage,
    };
  } catch (err) {
    if (page) {
      await brw.captureEvidence(page, `pwd_${err.code || 'error'}`).catch(() => null);
    }
    if (err instanceof errors.SuperFlexError) {
      if (err.code === 'SESSION_EXPIRED') {
        resetSecuritySessionState();
      }
      logger.warn('Error controlado en restablecimiento de contraseña', {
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
      resetSecuritySessionState();
    }
    if (/net::ERR|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|navigation/i.test(msg)) {
      return {
        ok: false,
        company,
        mac,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `SuperFlex Security no está accesible: ${msg}`,
      };
    }
    logger.error('Error inesperado en restablecimiento de contraseña', {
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
      error: `Error inesperado en SuperFlex Security: ${msg}`,
    };
  }
}

module.exports = {
  ensureSecurityLoggedIn,
  isSecurityLoginPage,
  isSecuritySessionActive,
  isSessionExpiredResponse,
  resetSecuritySessionState,
  navigateToUsersAdmin,
  selectCompanyInUsersList,
  searchUserByDocument,
  selectAndEditUser,
  waitForSpinnerGone,
  dismissToasts,
  clickExactAnchorOrButton,
  executePasswordReset,
};

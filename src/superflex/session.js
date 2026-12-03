'use strict';

const config = require('../config');
const selectors = require('../config/superflexSelectors');
const logger = require('../logger').child('superflex.session');
const { waitMs, settle } = require('./browser');

/**
 * Administración de sesión persistente de SuperFlex por empresa.
 * Si la sesión ya está activa en el perfil del navegador, continúa sin
 * volver a autenticarse; si expiró o está en el formulario de login,
 * inicia sesión automáticamente con las credenciales de la empresa.
 */

let lastSessionActive = false;

function getSessionState() {
  return { sessionActive: lastSessionActive };
}

function resetSessionState() {
  lastSessionActive = false;
}

async function firstVisibleSelector(page, candidateList) {
  return page.evaluate((candidates) => {
    for (const sel of candidates || []) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && !el.disabled) {
          return sel;
        }
      }
    }
    return null;
  }, candidateList);
}

async function isLoginPage(page) {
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

async function isSessionActive(page) {
  try {
    if (await isLoginPage(page)) return false;
    const foundIndicator = await firstVisibleSelector(
      page,
      selectors.LOGIN.sessionActiveIndicator
    );
    if (foundIndicator) return true;

    const hasMenuText = await page.evaluate((texts) => {
      const bodyText = (document.body ? document.body.innerText : '').toLowerCase();
      return (texts || []).some((t) => bodyText.includes(String(t).toLowerCase()));
    }, selectors.LOGIN.sessionActiveTexts);
    return !!hasMenuText;
  } catch (_) {
    return false;
  }
}

async function clickLoginSubmit(page) {
  const sel = await firstVisibleSelector(page, selectors.LOGIN.submitButton);
  if (sel) {
    await page.click(sel);
    return true;
  }
  return page.evaluate((texts) => {
    const candidates = Array.from(
      document.querySelectorAll('button, input[type="submit"], a')
    );
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const txt = (el.innerText || el.value || '').trim().toLowerCase();
      if ((texts || []).some((t) => txt.includes(t.toLowerCase()))) {
        el.click();
        return true;
      }
    }
    return false;
  }, selectors.LOGIN.submitButtonTexts);
}

async function readLoginError(page) {
  return page.evaluate((errorSelectors) => {
    for (const sel of errorSelectors || []) {
      const el = document.querySelector(sel);
      if (el && el.innerText && el.innerText.trim()) {
        return el.innerText.trim();
      }
    }
    return null;
  }, selectors.LOGIN.errorIndicator);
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
      { timeout: timeoutMs, polling: 200 },
      selectors.LOGIN.submitButton,
      selectors.LOGIN.submitButtonTexts
    )
    .catch(() => {});
}

async function performLogin(page, { user, password, timeoutMs }) {
  const waitTimeout = Math.min(timeoutMs || 15000, 15000);
  if ((page.url() || '').includes('codesa.com.co')) {
    await page
      .waitForFunction(
        () => document.body && document.body.innerText.includes('Version Instalada:'),
        { timeout: 8000, polling: 200 }
      )
      .catch(() => {});
    await waitMs(800);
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
      { timeout: waitTimeout, polling: 200 },
      selectors.LOGIN.usernameInput,
      selectors.LOGIN.passwordInput
    )
    .catch(() => {});

  const userSel = await firstVisibleSelector(page, selectors.LOGIN.usernameInput);
  const passSel = await firstVisibleSelector(page, selectors.LOGIN.passwordInput);
  if (!userSel || !passSel) {
    return { ok: false, error: 'Campos de login de SuperFlex no encontrados.' };
  }

  await page.click(userSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(userSel, String(user), { delay: 25 });
  await waitMs(200);

  await page.click(passSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(passSel, String(password), { delay: 25 });
  await waitMs(300);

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
      // ignorar errores leyendo respuesta de login
    }
  };

  page.on('response', onLoginResponse);
  try {
    await clickLoginSubmit(page);

    // Angular SPA hace transición sin recarga completa del documento: esperar a
    // salir de /login, aparición de menú/topbar o aparición de alerta de error.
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
        { timeout: 15000, polling: 200 },
        selectors.LOGIN.sessionActiveIndicator,
        selectors.LOGIN.errorIndicator
      )
      .catch(() => {});

    await settle(page, 5000);
    await waitMs(1000);
  } finally {
    page.off('response', onLoginResponse);
  }

  if (await isSessionActive(page)) {
    lastSessionActive = true;
    return { ok: true };
  }

  const errMsg = apiLoginError || (await readLoginError(page));
  lastSessionActive = false;
  return {
    ok: false,
    error: errMsg || 'SuperFlex rechazó las credenciales o no cargó el menú principal.',
  };
}

function getOrigin(urlStr) {
  try {
    return new URL(urlStr).origin;
  } catch (_) {
    return String(urlStr || '').split('/').slice(0, 3).join('/');
  }
}

/**
 * Garantiza que el navegador tenga una sesión activa en SuperFlex.
 * Reutiliza la sesión existente si sigue viva (incluso en rutas internas como
 * /sf-admin-web-comunes/...); si expiró, vuelve a loguearse.
 */
async function ensureLoggedIn(page, opts = {}) {
  const url = opts.url || config.superflex.url;
  const user = opts.user || config.superflex.worker.user;
  const password = opts.password || config.superflex.worker.password;
  const timeoutMs = opts.timeoutMs || config.superflex.worker.timeoutMs || 30000;

  const currentUrl = page.url() || '';
  const targetOrigin = getOrigin(url);
  const currentOrigin = getOrigin(currentUrl);
  const sameOrigin =
    currentUrl &&
    currentUrl !== 'about:blank' &&
    targetOrigin &&
    currentOrigin === targetOrigin;

  if (sameOrigin && (await isSessionActive(page))) {
    logger.info('Reutilizando sesión activa de SuperFlex', { user, url: currentUrl });
    lastSessionActive = true;
    return { ok: true, reused: true };
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settle(page, 6000);
  await waitMs(1200);

  if (await isSessionActive(page)) {
    logger.info('Sesión persistente de SuperFlex activa tras navegar', { user });
    lastSessionActive = true;
    return { ok: true, reused: true };
  }

  if (await isLoginPage(page)) {
    logger.info('Iniciando sesión en SuperFlex', { user });
    const loginRes = await performLogin(page, { user, password, timeoutMs });
    return { ...loginRes, reused: false };
  }

  lastSessionActive = false;
  return {
    ok: false,
    error: 'No se pudo determinar el estado de sesión en SuperFlex.',
  };
}

module.exports = {
  ensureLoggedIn,
  isLoginPage,
  isSessionActive,
  getSessionState,
  resetSessionState,
  firstVisibleSelector,
};

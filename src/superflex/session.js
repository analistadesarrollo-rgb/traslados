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
    return !!hasPass;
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
  const clickedByText = await page.evaluate((texts) => {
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
  return clickedByText;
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

async function performLogin(page, { user, password, timeoutMs }) {
  const userSel = await firstVisibleSelector(page, selectors.LOGIN.usernameInput);
  const passSel = await firstVisibleSelector(page, selectors.LOGIN.passwordInput);
  if (!userSel || !passSel) {
    return { ok: false, error: 'Campos de login de SuperFlex no encontrados.' };
  }

  await page.click(userSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(userSel, String(user), { delay: 30 });
  await waitMs(200);

  await page.click(passSel, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type(passSel, String(password), { delay: 30 });
  await waitMs(200);

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {}),
    clickLoginSubmit(page),
  ]);
  await settle(page, 6000);
  await waitMs(600);

  if (await isSessionActive(page)) {
    lastSessionActive = true;
    return { ok: true };
  }

  const errMsg = await readLoginError(page);
  lastSessionActive = false;
  return {
    ok: false,
    error: errMsg || 'SuperFlex rechazó las credenciales o no cargó el menú principal.',
  };
}

/**
 * Garantiza que el navegador tenga una sesión activa en SuperFlex.
 * Reutiliza la sesión existente si sigue viva; si expiró, vuelve a loguearse.
 */
async function ensureLoggedIn(page, opts = {}) {
  const url = opts.url || config.superflex.url;
  const user = opts.user || config.superflex.worker.user;
  const password = opts.password || config.superflex.worker.password;
  const timeoutMs = opts.timeoutMs || config.superflex.worker.timeoutMs || 30000;

  const currentUrl = page.url() || '';
  const sameHost =
    currentUrl &&
    url &&
    currentUrl !== 'about:blank' &&
    currentUrl.startsWith(url.split('/').slice(0, 3).join('/'));

  if (sameHost && (await isSessionActive(page))) {
    logger.info('Reutilizando sesión activa de SuperFlex', { user });
    lastSessionActive = true;
    return { ok: true, reused: true };
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await settle(page, 6000);
  await waitMs(500);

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

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../logger').child('superflex.browser');

/**
 * Gestión del navegador Puppeteer dedicado al entorno SuperFlex de una empresa.
 * Usa `userDataDir` persistente por contenedor para conservar la sesión entre
 * solicitudes de WhatsApp sin mezclarse con la otra empresa.
 */

let browser = null;
let sharedPage = null;
let securityPage = null;
const resetListeners = new Set();

function onBrowserReset(fn) {
  if (typeof fn === 'function') resetListeners.add(fn);
  return () => resetListeners.delete(fn);
}

function notifyBrowserReset() {
  for (const fn of resetListeners) {
    try {
      fn();
    } catch (_) {
      /* ignore */
    }
  }
}

function resolveChromePath() {
  if (config.automation.chromePath && fs.existsSync(config.automation.chromePath)) {
    return config.automation.chromePath;
  }
  const candidates = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome-stable',
    '/Program Files/Google/Chrome/Application/chrome.exe',
    '/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return config.automation.chromePath;
}

function cleanProfileLocks(profileDir) {
  if (!profileDir) return;
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      fs.rmSync(path.join(profileDir, name), { force: true });
    } catch {
      // ignorar si no existe o no se puede eliminar
    }
  }
}

async function getBrowser() {
  const puppeteer = require('puppeteer');
  if (browser && browser.isConnected()) return browser;

  const profileDir = config.superflex.worker.profileDir;
  fs.mkdirSync(profileDir, { recursive: true });
  cleanProfileLocks(profileDir);
  const executablePath = resolveChromePath();

  logger.info('Lanzando navegador SuperFlex', {
    company: config.superflex.worker.company || 'UNKNOWN',
    executablePath,
    profileDir,
    headless: config.superflex.worker.headless,
  });

  browser = await puppeteer.launch({
    headless: config.superflex.worker.headless,
    executablePath,
    userDataDir: profileDir,
    protocolTimeout: 60000,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--window-size=1366,900',
    ],
    defaultViewport: { width: 1366, height: 900 },
  });

  browser.on('disconnected', () => {
    logger.warn('Navegador SuperFlex desconectado');
    browser = null;
    sharedPage = null;
    securityPage = null;
    notifyBrowserReset();
  });

  return browser;
}

/**
 * Obtiene o reutiliza la pestaña persistente del entorno SuperFlex.
 */
async function getPage() {
  const b = await getBrowser();
  if (!sharedPage || sharedPage.isClosed()) {
    const pages = await b.pages();
    const reusable = pages.find((p) => p !== securityPage);
    sharedPage = reusable || (await b.newPage());
    sharedPage.setDefaultTimeout(config.superflex.worker.timeoutMs || 30000);
  }
  if (typeof sharedPage.bringToFront === 'function') {
    await sharedPage.bringToFront();
  }
  return sharedPage;
}

/**
 * Obtiene o reutiliza una pestaña dedicada al módulo de seguridad de SuperFlex,
 * independiente de `sharedPage` para no interferir con asignación de papelería.
 */
async function getSecurityPage() {
  const b = await getBrowser();
  if (!securityPage || securityPage.isClosed()) {
    securityPage = await b.newPage();
    securityPage.setDefaultTimeout(config.superflex.worker.timeoutMs || 30000);
  }
  if (typeof securityPage.bringToFront === 'function') {
    await securityPage.bringToFront();
  }
  return securityPage;
}

async function closeBrowser() {
  sharedPage = null;
  securityPage = null;
  notifyBrowserReset();
  if (browser && browser.isConnected()) {
    await browser.close();
  }
  browser = null;
}

function isLaunched() {
  return browser !== null && browser.isConnected();
}

async function captureEvidence(page, label) {
  let timer = null;
  try {
    fs.mkdirSync(path.resolve(config.root, 'screenshots'), { recursive: true });
    const company = (config.superflex.worker.company || 'sf').toLowerCase();
    const safeLabel = String(label).replace(/[^a-zA-Z0-9_-]/g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.resolve(
      config.root,
      'screenshots',
      `superflex-${company}-${safeLabel}-${stamp}.png`
    );
    await Promise.race([
      page.screenshot({ path: file, fullPage: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout capturando evidencia')), 10000);
      }),
    ]);
    logger.info('Evidencia SuperFlex guardada', { file, label });
    return file;
  } catch (err) {
    logger.warn('No se pudo guardar evidencia SuperFlex', { error: err.message });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function waitMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function settle(page, timeoutMs = 8000) {
  try {
    await page.waitForFunction(() => document.readyState === 'complete', {
      timeout: timeoutMs,
      polling: 200,
    });
  } catch (_) {
    /* ignore */
  }
}

module.exports = {
  getBrowser,
  getPage,
  getSecurityPage,
  closeBrowser,
  onBrowserReset,
  isLaunched,
  captureEvidence,
  cleanProfileLocks,
  waitMs,
  settle,
};

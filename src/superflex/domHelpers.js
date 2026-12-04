'use strict';

/**
 * Utilidades compartidas de automatización DOM para SuperFlex.
 */

function normText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function getOrigin(urlStr) {
  try {
    return new URL(urlStr).origin;
  } catch {
    return null;
  }
}

async function firstVisibleSelector(page, selectorList) {
  for (const sel of selectorList || []) {
    try {
      const visible = await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !el.disabled;
      }, sel);
      if (visible) return sel;
    } catch {
      // continuar
    }
  }
  return null;
}

async function dismissToasts(page) {
  await page.evaluate(() => {
    document
      .querySelectorAll('.p-toast-icon-close, .ui-growl-icon-close, .p-message-close')
      .forEach((btn) => {
        try {
          btn.click();
        } catch {
          /* ignore */
        }
      });
  }).catch(() => {});
}

async function waitForSpinnerGone(page, timeoutMs = 15000) {
  try {
    await page.waitForFunction(
      () => {
        const els = document.querySelectorAll(
          '.p-progress-spinner, .p-blockui, .ui-blockui, .spinner-border'
        );
        for (const el of els) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return false;
        }
        return true;
      },
      { timeout: timeoutMs }
    );
  } catch (err) {
    ignoreTimeout(err);
  }
}

function ignoreTimeout(err) {
  if (!err) return;
  const name = String(err.name || '');
  const msg = String(err.message || '');
  if (
    name === 'TimeoutError' ||
    /timeout|waiting for (selector|function)/i.test(msg)
  ) {
    return;
  }
  throw err;
}

module.exports = {
  normText,
  getOrigin,
  firstVisibleSelector,
  dismissToasts,
  waitForSpinnerGone,
  ignoreTimeout,
};

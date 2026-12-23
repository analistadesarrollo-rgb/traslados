'use strict';

const config = require('../config');
const selectors = require('../config/superflexSecuritySelectors');
const logger = require('../logger').child('superflex.userStatus');
const browser = require('./browser');
const trayClient = require('./trayClient');
const errors = require('./errors');
const pwd = require('./passwordReset');

/**
 * Bloquea o desbloquea (toggle checkbox "Activo") un usuario en SuperFlex Security
 * (sf-admin-web-security) para la empresa asignada a este worker (SERVIRED / MULTIRED).
 *
 * Selectores verificados en vivo sobre SERVIRED (PUT /usuario/actualizar):
 *  - Checkbox "Activo": <p-checkbox> cuyo contenedor padre tiene texto exacto "Activo"
 *  - Botón "Actualizar": <button type="submit">Actualizar</button>
 *  - Botón "Cancelar": <button type="button">Cancelar</button>
 */

async function readUserFullNameFromTable(page, cleanDoc) {
  return page
    .evaluate((doc) => {
      const rows = Array.from(document.querySelectorAll('table tbody tr'));
      const match = rows.find((tr) =>
        Array.from(tr.querySelectorAll('td')).some((td) => td.innerText.trim() === doc)
      );
      if (!match) return null;
      const cells = Array.from(match.querySelectorAll('td')).map((td) =>
        td.innerText.replace(/\s+/g, ' ').trim()
      );
      const name = [cells[2] || '', cells[3] || ''].filter(Boolean).join(' ').trim();
      return name || null;
    }, cleanDoc)
    .catch(() => null);
}

async function readActiveCheckboxState(page, labelText = selectors.EDIT_USER.activeCheckboxLabel) {
  return page.evaluate((targetLabel) => {
    const norm = (v) =>
      String(v || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    const expected = norm(targetLabel);
    const boxes = Array.from(document.querySelectorAll('p-checkbox'));
    const target = boxes.find((el) => {
      const container = el.closest('div, td, label, .field, .p-field') || el.parentElement;
      const txt = container ? norm(container.innerText) : '';
      return txt === expected;
    });
    if (!target) return { found: false, checked: null };
    const inp = target.querySelector('input[type="checkbox"]');
    const box = target.querySelector('.p-checkbox-box');
    const checked = inp
      ? Boolean(inp.checked)
      : box
        ? box.classList.contains('p-highlight')
        : false;
    return { found: true, checked };
  }, labelText);
}

async function setActiveCheckboxState(page, desiredActive, labelText = selectors.EDIT_USER.activeCheckboxLabel) {
  return page.evaluate(
    (want, targetLabel) => {
      const norm = (v) =>
        String(v || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
      const expected = norm(targetLabel);
      const boxes = Array.from(document.querySelectorAll('p-checkbox'));
      const target = boxes.find((el) => {
        const container = el.closest('div, td, label, .field, .p-field') || el.parentElement;
        const txt = container ? norm(container.innerText) : '';
        return txt === expected;
      });
      if (!target) return { ok: false, reason: 'active-checkbox-not-found' };
      const inp = target.querySelector('input[type="checkbox"]');
      const box = target.querySelector('.p-checkbox-box');
      const cur = inp
        ? Boolean(inp.checked)
        : box
          ? box.classList.contains('p-highlight')
          : false;
      if (cur !== want) {
        (box || target).click();
      }
      const after = inp
        ? Boolean(inp.checked)
        : box
          ? box.classList.contains('p-highlight')
          : false;
      return { ok: true, before: cur, after };
    },
    Boolean(desiredActive),
    labelText
  );
}

async function readToasts(page) {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll('.p-toast-detail, .p-toast-summary, .p-toast-message'))
        .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    )
    .catch(() => []);
}

async function safeCancelEdit(page) {
  await pwd.clickExactAnchorOrButton(page, selectors.EDIT_USER.cancelButtonText).catch(() => {});
  await pwd.waitForSpinnerGone(page, 4000).catch(() => {});
  await browser.waitMs(350);
}

async function navigateSearchAndOpenEdit(page, {
  securityUrl,
  workerCfg,
  companyFullName,
  company,
  cleanDoc,
  requestId,
}) {
  let userFullName = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await pwd.navigateToUsersAdmin(page);
      await pwd.selectCompanyInUsersList(page, companyFullName);
      await pwd.searchUserByDocument(page, cleanDoc);
      userFullName = await readUserFullNameFromTable(page, cleanDoc);
      await pwd.selectAndEditUser(page, cleanDoc);
      await pwd.waitForSpinnerGone(page, 8000);
      await browser.waitMs(400);
      return { userFullName };
    } catch (stepErr) {
      const expired =
        stepErr instanceof errors.SuperFlexSessionExpiredError ||
        (await pwd.isSecurityLoginPage(page));
      if (attempt === 1 && expired) {
        logger.warn('Sesión expirada en SuperFlex Security; forzando nuevo login', {
          requestId,
          company,
          document: cleanDoc,
          reason: stepErr.message,
        });
        const retry = await pwd.ensureSecurityLoggedIn(page, {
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
  return { userFullName };
}

/**
 * Cambia el estado "Activo" de un usuario en SuperFlex Security y verifica
 * mediante reconsulta que el cambio quedó realmente persistido.
 */
async function executeUserStatusChange({
  document,
  active,
  adoptIfAlreadyInactive = false,
  requestId = null,
  deps = {},
}) {
  const workerCfg = deps.workerCfg || config.superflex.worker;
  const securityUrl = deps.securityUrl || config.superflex.securityUrl;
  const tray = deps.trayClient || trayClient;
  const brw = deps.browser || browser;
  const company = String(workerCfg.company || '').trim().toUpperCase();
  const companyFullName = selectors.COMPANY_NAMES[company];
  const wantActive = Boolean(active);
  const cleanDoc = String(document || '').trim();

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

    logger.info('Iniciando cambio de estado de usuario en SuperFlex Security', {
      requestId,
      company,
      document: cleanDoc,
      targetActive: wantActive,
      mac,
    });

    page = brw.getSecurityPage ? await brw.getSecurityPage() : await brw.getPage();

    const loginRes = await pwd.ensureSecurityLoggedIn(page, {
      url: securityUrl,
      user: workerCfg.user,
      password: workerCfg.password,
      timeoutMs: workerCfg.timeoutMs,
    });
    if (!loginRes.ok) {
      throw new errors.SuperFlexLoginFailedError(loginRes.error);
    }

    // 1) Abrir edición del usuario y leer estado actual de "Activo"
    const { userFullName } = await navigateSearchAndOpenEdit(page, {
      securityUrl,
      workerCfg,
      companyFullName,
      company,
      cleanDoc,
      requestId,
    });

    const initialState = await readActiveCheckboxState(page);
    if (!initialState.found) {
      throw new errors.SuperFlexError(
        'ACTIVE_CHECKBOX_NOT_FOUND',
        'No se encontró el campo "Activo" en el formulario de edición de usuario.'
      );
    }

    // Protección: no apropiarse de bloqueos externos al bloquear manualmente;
    // en sincronización automática Oracle (adoptIfAlreadyInactive=true), se adopta como sincronizado.
    if (!wantActive && initialState.checked === false) {
      await safeCancelEdit(page);
      if (adoptIfAlreadyInactive) {
        return {
          ok: true,
          alreadyInactive: true,
          company,
          document: cleanDoc,
          userFullName,
          active: false,
          mac,
          confirmationMessage: 'Usuario ya inactivo en SuperFlex (sincronizado desde Oracle BNET).',
        };
      }
      return {
        ok: false,
        company,
        document: cleanDoc,
        userFullName,
        mac,
        errorCode: 'ALREADY_INACTIVE_EXTERNAL',
        error:
          'El usuario ya se encuentra inactivo en SuperFlex por una causa externa al módulo CARTERA. No se realizó ninguna modificación.',
      };
    }

    // Idempotencia segura al desbloquear si ya aparecía activo en SuperFlex
    if (wantActive && initialState.checked === true) {
      await safeCancelEdit(page);
      return {
        ok: true,
        alreadyActive: true,
        company,
        document: cleanDoc,
        userFullName,
        active: true,
        mac,
        confirmationMessage: 'El usuario ya se encontraba activo en SuperFlex.',
      };
    }

    // 2) Cambiar checkbox "Activo" y validar que cambió en el DOM
    const toggled = await setActiveCheckboxState(page, wantActive);
    if (!toggled.ok || toggled.after !== wantActive) {
      throw new errors.SuperFlexError(
        'ACTIVE_CHECKBOX_TOGGLE_FAILED',
        `No fue posible cambiar el estado "Activo" a ${wantActive ? 'marcado' : 'desmarcado'}.`
      );
    }
    await brw.waitMs(350);
    await pwd.dismissToasts(page);

    // 3) Pulsar "Actualizar" y esperar confirmación HTTP de PUT /usuario/actualizar
    let updateApi = null;
    const onUpdateResponse = async (res) => {
      try {
        if (!/\/usuario\/actualizar/i.test(res.url())) return;
        const status = res.status();
        const data = await res.json().catch(() => null);
        updateApi = { status, data };
      } catch (_) {
        // ignorar errores de lectura
      }
    };

    page.on('response', onUpdateResponse);
    try {
      const clicked = await pwd.clickExactAnchorOrButton(page, selectors.EDIT_USER.updateButtonText);
      if (!clicked) {
        throw new errors.SuperFlexError(
          'UPDATE_BUTTON_NOT_FOUND',
          'No se encontró el botón "Actualizar" en el formulario de usuario.'
        );
      }

      await page
        .waitForFunction(
          () => {
            const toasts = Array.from(document.querySelectorAll('.p-toast-detail, .p-toast-message'));
            return toasts.some((t) => (t.innerText || '').trim().length > 0);
          },
          { timeout: 12000 }
        )
        .catch(() => {});
      await pwd.waitForSpinnerGone(page, 10000);
      await brw.waitMs(1000);
    } finally {
      page.off('response', onUpdateResponse);
    }

    const toasts = await readToasts(page);
    const apiMsg = updateApi && updateApi.data && (updateApi.data.msj || updateApi.data.mensaje);
    if (updateApi) {
      const apiOk =
        updateApi.status >= 200 &&
        updateApi.status < 300 &&
        (!updateApi.data || updateApi.data.estado !== false);
      if (!apiOk) {
        throw new errors.SuperFlexError(
          'UPDATE_REJECTED',
          apiMsg || `SuperFlex rechazó la actualización (HTTP ${updateApi.status}).`
        );
      }
    }

    // 4) Reconsulta obligatoria para confirmar que el cambio quedó persistido en SuperFlex
    const usersListUrl = new URL(
      '/sf-admin-web-security/app/admin/usuario',
      securityUrl
    ).toString();
    await page.goto(usersListUrl, { waitUntil: 'domcontentloaded', timeout: workerCfg.timeoutMs || 30000 });
    await brw.settle(page, 5000);
    await brw.waitMs(1200);

    await navigateSearchAndOpenEdit(page, {
      securityUrl,
      workerCfg,
      companyFullName,
      company,
      cleanDoc,
      requestId,
    });

    const verifiedState = await readActiveCheckboxState(page);
    await safeCancelEdit(page);

    if (!verifiedState.found || verifiedState.checked !== wantActive) {
      throw new errors.SuperFlexError(
        'UPDATE_NOT_CONFIRMED',
        `SuperFlex no confirmó el estado esperado (Activo=${wantActive}) para el usuario ${cleanDoc}.`
      );
    }

    const confirmationMessage =
      apiMsg ||
      toasts[0] ||
      `Usuario ${wantActive ? 'desbloqueado (Activo)' : 'bloqueado (Inactivo)'} correctamente.`;

    logger.info('Cambio de estado de usuario confirmado en SuperFlex Security', {
      requestId,
      company,
      document: cleanDoc,
      active: wantActive,
      mac,
      confirmationMessage,
    });

    return {
      ok: true,
      company,
      document: cleanDoc,
      userFullName,
      active: wantActive,
      mac,
      confirmationMessage,
    };
  } catch (err) {
    if (page) {
      await brw.captureEvidence(page, `cartera_${err.code || 'error'}`).catch(() => null);
    }
    if (err instanceof errors.SuperFlexError) {
      if (err.code === 'SESSION_EXPIRED') {
        pwd.resetSecuritySessionState();
      }
      logger.warn('Error controlado en cambio de estado de usuario', {
        requestId,
        company,
        document: cleanDoc,
        targetActive: wantActive,
        code: err.code,
        message: err.message,
      });
      return {
        ok: false,
        company,
        document: cleanDoc,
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
      await brw.closeBrowser().catch(() => {});
      pwd.resetSecuritySessionState();
    }
    if (/net::ERR|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|navigation/i.test(msg)) {
      return {
        ok: false,
        company,
        document: cleanDoc,
        mac,
        errorCode: 'SUPERFLEX_UNREACHABLE',
        error: `SuperFlex Security no está accesible: ${msg}`,
      };
    }
    logger.error('Error inesperado en cambio de estado de usuario', {
      requestId,
      company,
      document: cleanDoc,
      targetActive: wantActive,
      error: msg,
    });
    return {
      ok: false,
      company,
      document: cleanDoc,
      mac,
      errorCode: 'UNEXPECTED',
      error: `Error inesperado en SuperFlex Security: ${msg}`,
    };
  }
}

module.exports = {
  executeUserStatusChange,
};

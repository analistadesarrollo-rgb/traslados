'use strict';

const { Mutex } = require('async-mutex');

/**
 * Mutex compartido por empresa para todas las operaciones remotas de SuperFlex
 * (asignación de papelería y restablecimiento de contraseña), alineado con el
 * mutex único de cada worker (`src/superflex/workerServer.js`).
 *
 * También rastrea las promesas activas para permitir un drenado ordenado al
 * apagar el servicio (`waitForIdle`).
 */

const companyMutexes = {
  SERVIRED: new Mutex(),
  MULTIRED: new Mutex(),
};

const activeTasks = new Set();

function getCompanyMutex(company) {
  const key = String(company || '').toUpperCase();
  if (!companyMutexes[key]) {
    companyMutexes[key] = new Mutex();
  }
  return companyMutexes[key];
}

function track(promise) {
  if (!promise || typeof promise.finally !== 'function') return promise;
  activeTasks.add(promise);
  promise.finally(() => activeTasks.delete(promise));
  return promise;
}

async function waitForIdle(timeoutMs = 10000) {
  if (activeTasks.size === 0) return true;
  let timer = null;
  try {
    await Promise.race([
      Promise.allSettled(Array.from(activeTasks)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    return activeTasks.size === 0;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  getCompanyMutex,
  track,
  waitForIdle,
};

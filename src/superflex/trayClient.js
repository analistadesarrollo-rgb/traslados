'use strict';

const http = require('node:http');
const https = require('node:https');
const config = require('../config');

/**
 * Cliente local hacia DatacenterHTTPServer de superflex-tray-icon.jar
 * (puerto 9494 en localhost dentro del contenedor de cada empresa).
 */

function requestLocal(pathName, opts = {}) {
  const port = opts.port || config.superflex.trayPort || 9494;
  const useHttps =
    opts.https !== undefined ? opts.https : config.superflex.trayHttps;
  const timeoutMs = opts.timeoutMs || 4000;
  const mod = useHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathName,
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;
        const MAX_TRAY_BYTES = 256 * 1024;
        res.on('data', (c) => {
          totalBytes += c.length;
          if (totalBytes > MAX_TRAY_BYTES) {
            res.destroy(new Error(`Tray response exceeded ${MAX_TRAY_BYTES} bytes`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8').trim();
          if (res.statusCode >= 400) {
            return reject(new Error(`Tray HTTP ${res.statusCode}`));
          }
          resolve(body);
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Timeout consultando superflex-tray-icon'));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseMacList(raw) {
  let list = [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      list = parsed
        .map((m) => String(m || '').trim().toUpperCase())
        .filter((m) => /^([0-9A-F]{2}[:-]){5}[0-9A-F]{2}$/.test(m))
        .map((m) => m.replace(/-/g, ':'));
    }
  } catch (_) {
    /* ignore */
  }
  return list;
}

/**
 * Consulta `/estado` y `/mac` de superflex-tray-icon.jar.
 * @returns {Promise<{reachable:boolean, mac:string|null, macs:string[], estado:string|null, error?:string}>}
 */
async function getMacInfo(opts = {}) {
  try {
    let estadoError = null;
    const [estado, rawMacs] = await Promise.all([
      requestLocal('/estado', opts).catch((e) => {
        estadoError = e && e.message ? e.message : 'estado unreachable';
        return null;
      }),
      requestLocal('/mac', opts),
    ]);
    const macs = parseMacList(rawMacs);
    const primary = macs.find((m) => m !== '00:00:00:00:00:00') || macs[0] || null;
    return {
      reachable: true,
      mac: primary,
      macs,
      estado,
      ...(estadoError ? { estadoError } : {}),
    };
  } catch (err) {
    return {
      reachable: false,
      mac: null,
      macs: [],
      estado: null,
      error: err.message,
    };
  }
}

module.exports = { getMacInfo, parseMacList, requestLocal };

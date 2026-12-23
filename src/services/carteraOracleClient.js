'use strict';

const fs = require('node:fs');
const config = require('../config');
const logger = require('../logger').child('carteraOracleClient');

/**
 * Cliente Oracle (modo Thick con Oracle Instant Client) para consultar
 * usuarios en estado 'B' registrados en BusinessNET (BDMM028) por el usuario
 * de cartera configurado (por defecto CP31539438).
 *
 * Mapeo de empresa:
 *  - 39627 -> MULTIRED
 *  - 39628 -> SERVIRED
 */

const COMPANY_CODE_MAP = {
  39627: 'MULTIRED',
  39628: 'SERVIRED',
};

const BLOCKED_USERS_SQL = `
SELECT
    U.LOGINUSR,
    SUBSTR(U.LOGINUSR, 3) AS DOCUMENTO,
    U.ESTADO,
    CASE
        WHEN C.UBCNTRTRIO_CODIGO_COMPUESTO_DE = '39628' THEN '39628'
        WHEN C.UBCNTRTRIO_CODIGO_COMPUESTO_DE = '39627' THEN '39627'
        ELSE 'NO REGISTRADO'
    END AS EMPRESA
FROM USUARIOS U
LEFT JOIN (
    SELECT
        LOGIN,
        UBCNTRTRIO_CODIGO_COMPUESTO_DE,
        FECHAINICIO,
        FECHAFINAL,
        ROW_NUMBER() OVER (
            PARTITION BY LOGIN
            ORDER BY FECHAINICIO DESC
        ) AS RN
    FROM CONTRATOSVENTA
) C
    ON C.LOGIN = U.LOGINUSR
   AND C.RN = 1
WHERE U.LOGINREGISTRO = :loginRegistro
  AND U.ESTADO = 'B'
  AND C.UBCNTRTRIO_CODIGO_COMPUESTO_DE IN ('39628', '39627')
ORDER BY U.LOGINUSR
`;

let oracleInitialized = false;

function buildConnectString(cfg) {
  if (cfg.connectString && String(cfg.connectString).trim()) {
    return String(cfg.connectString).trim();
  }
  const host = String(cfg.host || '10.167.27.90').trim();
  const port = Number(cfg.port || 1521);
  const sid = String(cfg.sid || 'BDMM028').trim();
  return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))(CONNECT_DATA=(SID=${sid})))`;
}

function loadOracleDriver(cfg) {
  // Carga perezosa para permitir tests unitarios sin Instant Client local
  // eslint-disable-next-line global-require
  const oracledb = require('oracledb');
  if (!oracleInitialized) {
    const libDir = cfg.libDir && fs.existsSync(cfg.libDir) ? cfg.libDir : undefined;
    try {
      if (libDir) {
        oracledb.initOracleClient({ libDir });
      } else {
        oracledb.initOracleClient();
      }
      oracleInitialized = true;
      logger.info('Oracle Instant Client inicializado en modo Thick', {
        libDir: libDir || 'system-ldconfig',
      });
    } catch (err) {
      // NJS-077 significa que ya se inicializó en este proceso
      if (!/NJS-077|already initialized/i.test(String(err && err.message))) {
        throw err;
      }
      oracleInitialized = true;
    }
  }
  return oracledb;
}

function normalizeRows(rawRows) {
  const seen = new Set();
  const items = [];
  for (const row of rawRows || []) {
    const loginUsr = String(row.LOGINUSR || '').trim();
    const rawDoc = String(row.DOCUMENTO || '').trim();
    const document = rawDoc.replace(/[^0-9]/g, '');
    const estado = String(row.ESTADO || '').trim().toUpperCase();
    const companyCode = String(row.EMPRESA || '').trim();
    const company = COMPANY_CODE_MAP[companyCode];

    if (estado !== 'B') continue;
    if (!company) continue;
    if (!/^\d{5,20}$/.test(document)) continue;

    const key = `${company}:${document}`;
    if (seen.has(key)) continue;
    seen.add(key);

    items.push({
      loginUsr,
      document,
      estado,
      companyCode,
      company,
    });
  }
  return items;
}

async function fetchBlockedUsers(opts = {}) {
  const cfg = opts.config || config.carteraOracle || {};
  const user = String(cfg.user || '').trim();
  const password = String(cfg.password || '');
  const loginRegistro = String(cfg.loginRegistro || 'CP31539438').trim();
  if (!user || !password) {
    throw new Error('Faltan CARTERA_ORACLE_USER o CARTERA_ORACLE_PASSWORD en el entorno.');
  }

  const oracledb = opts.oracledb || loadOracleDriver(cfg);
  const connectString = buildConnectString(cfg);

  let conn = null;
  try {
    conn = await oracledb.getConnection({
      user,
      password,
      connectString,
    });
    const res = await conn.execute(
      BLOCKED_USERS_SQL,
      { loginRegistro },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );
    const items = normalizeRows(res && res.rows);
    logger.info('Consulta Oracle CARTERA ejecutada', {
      loginRegistro,
      rawCount: res && res.rows ? res.rows.length : 0,
      normalizedCount: items.length,
    });
    return items;
  } finally {
    if (conn) {
      await conn.close().catch(() => {});
    }
  }
}

module.exports = {
  COMPANY_CODE_MAP,
  BLOCKED_USERS_SQL,
  buildConnectString,
  normalizeRows,
  fetchBlockedUsers,
};

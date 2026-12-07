'use strict';

const crypto = require('node:crypto');
const config = require('../config');
const repo = require('../database/repository');

/**
 * Autenticación y sesiones.
 *
 * - El administrador definido en .env (ADMIN_USER / ADMIN_PASSWORD) sigue
 *   siendo la cuenta administrativa principal.
 * - Además se soportan usuarios persistidos en la tabla `users` con dos
 *   roles: `admin` y `scheduler` (usuario programador).
 * - Las contraseñas se guardan con scrypt + salt (node:crypto) en formato
 *   versionado (`scrypt$N=32768,r=8,p=1$<hex>`), retrocompatible con hashes
 *   hexadecimales heredados (N=16384).
 * - La cookie de sesión es un token firmado con HMAC-SHA256 (HttpOnly).
 */

const SESSION_COOKIE = 'tb_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SCRYPT_KEYLEN = 64;
const DEFAULT_SCRYPT_PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const LEGACY_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const DUMMY_SALT = '00112233445566778899aabbccddeeff';

let ephemeralSecret = null;

function sessionSecret() {
  if (config.admin.sessionSecret) {
    return config.admin.sessionSecret;
  }
  if (config.admin.password) {
    return crypto
      .createHash('sha256')
      .update(`tb-session-v2:${config.admin.password}`)
      .digest('hex');
  }
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralSecret;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseStoredHash(hash) {
  const raw = String(hash || '');
  if (raw.startsWith('scrypt$')) {
    const parts = raw.split('$');
    if (parts.length === 3) {
      const params = { ...LEGACY_SCRYPT_PARAMS, maxmem: 64 * 1024 * 1024 };
      for (const kv of parts[1].split(',')) {
        const [k, v] = kv.split('=');
        const n = Number.parseInt(v, 10);
        if ((k === 'N' || k === 'r' || k === 'p') && Number.isFinite(n) && n > 0) {
          params[k] = n;
        }
      }
      return { hex: parts[2], options: params };
    }
  }
  return { hex: raw, options: LEGACY_SCRYPT_PARAMS };
}

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(String(password), salt, SCRYPT_KEYLEN, DEFAULT_SCRYPT_PARAMS)
    .toString('hex');
  const { N, r, p } = DEFAULT_SCRYPT_PARAMS;
  return { hash: `scrypt$N=${N},r=${r},p=${p}$${derived}`, salt };
}

function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  try {
    const { hex, options } = parseStoredHash(hash);
    const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN, options);
    const expected = Buffer.from(hex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}

async function verifyPasswordAsync(password, hash, salt) {
  if (!hash || !salt) return false;
  try {
    const { hex, options } = parseStoredHash(hash);
    const derived = await scryptAsync(String(password), salt, SCRYPT_KEYLEN, options);
    const expected = Buffer.from(hex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}

/**
 * Valida credenciales contra el admin de .env o contra la tabla users (síncrono).
 * @returns {{username:string, role:string, userId:number|null, isPrimaryAdmin:boolean, tokenVersion?:number}|null}
 */
function authenticate(username, password) {
  const name = String(username || '').trim();
  const pass = typeof password === 'string' ? password : String(password || '');
  if (!name) return null;

  if (
    config.admin.password &&
    safeEqual(name, config.admin.user) &&
    safeEqual(pass, config.admin.password)
  ) {
    return {
      username: config.admin.user,
      role: 'admin',
      userId: null,
      isPrimaryAdmin: true,
    };
  }

  const user = repo.findUserByUsername(name);
  if (!user || !user.enabled) {
    // Mitiga timing side-channel de enumeración de usuarios
    try {
      crypto.scryptSync(pass, DUMMY_SALT, SCRYPT_KEYLEN, DEFAULT_SCRYPT_PARAMS);
    } catch (_) {
      /* ignore */
    }
    return null;
  }
  if (!verifyPassword(pass, user.password_hash, user.password_salt)) return null;

  return {
    username: user.username,
    role: user.role,
    userId: user.id,
    isPrimaryAdmin: false,
    tokenVersion: Number(user.token_version || 1),
  };
}

/**
 * Versión asíncrona no bloqueante de authenticate() para rutas HTTP.
 */
async function authenticateAsync(username, password) {
  const name = String(username || '').trim();
  const pass = typeof password === 'string' ? password : String(password || '');
  if (!name) return null;

  if (
    config.admin.password &&
    safeEqual(name, config.admin.user) &&
    safeEqual(pass, config.admin.password)
  ) {
    return {
      username: config.admin.user,
      role: 'admin',
      userId: null,
      isPrimaryAdmin: true,
    };
  }

  const user = repo.findUserByUsername(name);
  if (!user || !user.enabled) {
    try {
      await scryptAsync(pass, DUMMY_SALT, SCRYPT_KEYLEN, DEFAULT_SCRYPT_PARAMS);
    } catch (_) {
      /* ignore */
    }
    return null;
  }
  if (!(await verifyPasswordAsync(pass, user.password_hash, user.password_salt))) {
    return null;
  }

  return {
    username: user.username,
    role: user.role,
    userId: user.id,
    isPrimaryAdmin: false,
    tokenVersion: Number(user.token_version || 1),
  };
}

function sign(body) {
  return crypto.createHmac('sha256', sessionSecret()).update(body).digest('base64url');
}

function createSessionToken(user) {
  const payload = {
    u: user.username,
    r: user.role,
    id: user.userId || null,
    p: user.isPrimaryAdmin ? 1 : 0,
    tv: Number(user.tokenVersion || user.token_version || 1),
    iat: Date.now(),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body)}`;
}

const revokedTokens = new Map();

function tokenDigest(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function pruneRevokedTokens(now = Date.now()) {
  if (revokedTokens.size === 0) return;
  for (const [k, exp] of revokedTokens.entries()) {
    if (exp <= now) revokedTokens.delete(k);
  }
}

function revokeSessionToken(token) {
  if (typeof token !== 'string' || !token) return;
  const now = Date.now();
  pruneRevokedTokens(now);
  revokedTokens.set(tokenDigest(token), now + SESSION_TTL_MS);
}

function verifySessionToken(token) {
  if (typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(sig, sign(body))) return null;

  const now = Date.now();
  const digest = tokenDigest(token);
  const revokedExp = revokedTokens.get(digest);
  if (revokedExp && revokedExp > now) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch (_) {
    return null;
  }
  if (!payload || !payload.u) return null;
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return null;
  if (payload.iat > now + 60000) return null;
  if (now - payload.iat > SESSION_TTL_MS) return null;
  return payload;
}

/**
 * Revalida contra la base en cada request (permite deshabilitar usuarios o
 * revocar sesiones al cambiar contraseña/rol al instante).
 */
function resolveSessionUser(payload) {
  if (!payload) return null;
  if (payload.p === 1 && payload.u === config.admin.user) {
    if (!config.admin.password) return null;
    return {
      username: config.admin.user,
      role: 'admin',
      userId: null,
      isPrimaryAdmin: true,
    };
  }
  const user = repo.findUserById(payload.id);
  if (!user || !user.enabled) return null;
  if (payload.u && user.username !== payload.u) return null;
  const currentTv = Number(user.token_version || 1);
  const tokenTv = payload.tv !== undefined ? Number(payload.tv) : 1;
  if (tokenTv !== currentTv) return null;
  return {
    username: user.username,
    role: user.role,
    userId: user.id,
    isPrimaryAdmin: false,
    tokenVersion: currentTv,
  };
}

module.exports = {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  verifyPasswordAsync,
  authenticate,
  authenticateAsync,
  createSessionToken,
  verifySessionToken,
  revokeSessionToken,
  resolveSessionUser,
};

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

let repo = null;

/**
 * Logger estructurado (JSON). Escribe a consola y a un archivo con rotación
 * diaria real (en `config.timezone`), y persiste en `activity_logs` eventos
 * relevantes (`warn`/`error`/`fatal` o ligados a `requestId`).
 */

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const minLevel = LEVELS[config.logging.level] || LEVELS.info;
const SENSITIVE_KEY_RE = /^(password|pass|token|secret|cookie|authorization|internalToken|sessionSecret|password_hash|password_salt)$/i;

let logFileStream = null;
let currentLogDay = null;
let lastPrunedDay = null;

function localDayStr() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: config.timezone || 'America/Bogota',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function pruneOldLogFiles(days = 30) {
  try {
    const cutoff = Date.now() - Math.max(1, days) * 86400000;
    const entries = fs.readdirSync(config.logging.dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !/^app-\d{4}-\d{2}-\d{2}\.log$/.test(ent.name)) continue;
      const full = path.join(config.logging.dir, ent.name);
      const st = fs.statSync(full);
      if (st.mtimeMs < cutoff) {
        fs.rmSync(full, { force: true });
      }
    }
  } catch (_) {
    /* ignore cleanup failure */
  }
}

function fileStream() {
  const day = localDayStr();
  if (logFileStream && currentLogDay === day) return logFileStream;

  if (logFileStream) {
    try {
      logFileStream.end();
    } catch (_) {
      /* ignore */
    }
    logFileStream = null;
  }

  fs.mkdirSync(config.logging.dir, { recursive: true });
  const file = path.join(config.logging.dir, `app-${day}.log`);
  const stream = fs.createWriteStream(file, { flags: 'a' });
  stream.on('error', (err) => {
    try {
      console.error('[logger] Error escribiendo archivo de log:', err.message);
    } catch (_) {
      /* ignore */
    }
    if (logFileStream === stream) {
      logFileStream = null;
      currentLogDay = null;
    }
  });
  logFileStream = stream;
  currentLogDay = day;

  if (lastPrunedDay !== day) {
    lastPrunedDay = day;
    setImmediate(() => pruneOldLogFiles(30));
  }
  return logFileStream;
}

function safeJsonStringify(obj) {
  const seen = new WeakSet();
  return JSON.stringify(obj, (key, val) => {
    if (SENSITIVE_KEY_RE.test(key)) return '***REDACTED***';
    if (typeof val === 'bigint') return val.toString();
    if (val instanceof Error) {
      return { name: val.name, message: val.message, stack: val.stack };
    }
    if (val && typeof val === 'object') {
      if (seen.has(val)) return '[Circular]';
      seen.add(val);
    }
    return val;
  });
}

function redactMeta(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  try {
    return JSON.parse(safeJsonStringify(meta));
  } catch (_) {
    return { note: 'unserializable meta' };
  }
}

function bindRepo(r) {
  repo = r;
}

function emit(level, component, message, meta) {
  const numeric = LEVELS[level] !== undefined ? LEVELS[level] : LEVELS.info;
  if (numeric < minLevel) return;

  let line;
  try {
    const entry = {
      level,
      component: component || 'app',
      message: String(message || ''),
      meta: meta || undefined,
      timestamp: new Date().toISOString(),
    };
    line = safeJsonStringify(entry);
  } catch (err) {
    line = JSON.stringify({
      level: 'error',
      component: component || 'app',
      message: String(message || ''),
      timestamp: new Date().toISOString(),
      stringifyError: err.message,
    });
  }

  try {
    console[level === 'error' || level === 'fatal' ? 'error' : 'log'](line);
    const f = fileStream();
    f.write(line + '\n');
  } catch (_) {
    /* console/write errors should not crash */
  }

  // Persistir a BD de forma diferida solo warn/error/fatal o logs trazados con requestId
  const hasRequestId = Boolean(meta && meta.requestId);
  if (repo && typeof repo.insertLog === 'function' && (numeric >= LEVELS.warn || hasRequestId)) {
    const safeMeta = redactMeta(meta || {});
    const reqId = meta && meta.requestId ? meta.requestId : null;
    setImmediate(() => {
      try {
        repo.insertLog(level, component, message, safeMeta, reqId);
      } catch (_) {
        /* DB logging is best-effort */
      }
    });
  }
}

function flushAndClose() {
  return new Promise((resolve) => {
    if (!logFileStream) return resolve();
    const s = logFileStream;
    logFileStream = null;
    currentLogDay = null;
    try {
      s.end(() => resolve());
      setTimeout(resolve, 1000).unref?.();
    } catch (_) {
      resolve();
    }
  });
}

const logger = {
  bindRepo,
  flushAndClose,
  trace: (c, m, meta) => emit('trace', c, m, meta),
  debug: (c, m, meta) => emit('debug', c, m, meta),
  info: (c, m, meta) => emit('info', c, m, meta),
  warn: (c, m, meta) => emit('warn', c, m, meta),
  error: (c, m, meta) => emit('error', c, m, meta),
  fatal: (c, m, meta) => emit('fatal', c, m, meta),
  child: (component) => {
    const child = {};
    for (const lv of Object.keys(LEVELS)) {
      child[lv] = (m, meta) => emit(lv, component, m, meta);
    }
    return child;
  },
};

module.exports = logger;

'use strict';

const { getDb } = require('./index');
const config = require('../config');

/**
 * Capa de acceso a datos. Centraliza todas las consultas SQL.
 * Aislada para permitir migrar a MySQL/PostgreSQL sin tocar el resto.
 */

/** Retorna la fecha/hora actual en America/Bogota como 'YYYY-MM-DD HH:MM:SS'. */
function nowLocal() {
  return new Date().toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).replace('T', ' ');
}

/**
 * Usa los últimos 10 dígitos como clave para que un número coincida con o
 * sin indicativo de país (ej. WhatsApp envía 573001234567, el panel puede
 * tener guardado 3001234567).
 */
function normalizePhoneKey(phone) {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

// ---------------------------------------------------------------------
// TRANSFER REQUESTS
// ---------------------------------------------------------------------

function createTransferRequest(req) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO transfer_requests
         (message_id, phone_number, document, source_branch,
          destination_branch, status, error_message, raw_message,
          origin, created_by_username, schedule_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.message_id,
      req.phone_number,
      req.document,
      req.source_branch || null,
      req.destination_branch,
      req.status || 'PENDING',
      req.error_message || null,
      req.raw_message || null,
      req.origin || 'whatsapp',
      req.created_by_username || null,
      req.schedule_id || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function findTransferRequestByMessageId(messageId) {
  const db = getDb();
  return db
    .prepare('SELECT * FROM transfer_requests WHERE message_id = ?')
    .get(messageId) || null;
}

function getTransferRequestById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM transfer_requests WHERE id = ?').get(id) || null;
}

function updateTransferRequest(id, fields) {
  const db = getDb();
  const allowed = [
    'source_branch',
    'destination_branch',
    'status',
    'started_at',
    'completed_at',
    'error_message',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(fields.updated_at !== undefined ? fields.updated_at : nowLocal());
  params.push(id);
  const res = db.prepare(`UPDATE transfer_requests SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return res.changes > 0;
}

function listTransferRequests(opts = {}) {
  const db = getDb();
  const { limit = 100, offset = 0, status, document } = opts;
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM transfer_requests ${whereSql}
       ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function countTransferRequests(opts = {}) {
  const db = getDb();
  const { status, document, date } = opts;
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  if (date) {
    where.push(`date(created_at) = date(?)`);
    params.push(date);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM transfer_requests ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

function getStatusCounts() {
  const db = getDb();
  const rows = db
    .prepare('SELECT status, COUNT(*) AS c FROM transfer_requests GROUP BY status')
    .all();
  const out = { PENDING: 0, PROCESSING: 0, SUCCESS: 0, FAILED: 0 };
  for (const r of rows) {
    if (r.status in out) out[r.status] = r.c;
  }
  return out;
}

// ---------------------------------------------------------------------
// JOB QUEUE
// ---------------------------------------------------------------------

function runInImmediateTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw e;
  }
}

function createTransferAndEnqueue(reqEntry, payloadObj, priority = 0) {
  const db = getDb();
  return runInImmediateTx(db, () => {
    const reqRes = db
      .prepare(
        `INSERT INTO transfer_requests
           (message_id, phone_number, document, destination_branch, status, raw_message, origin, created_by_username, schedule_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        reqEntry.message_id,
        reqEntry.phone_number,
        reqEntry.document,
        reqEntry.destination_branch,
        reqEntry.status || 'PENDING',
        reqEntry.raw_message || null,
        reqEntry.origin || 'whatsapp',
        reqEntry.created_by_username || null,
        reqEntry.schedule_id || null,
        nowLocal()
      );
    const requestId = reqRes.lastInsertRowid;
    const fullPayload = JSON.stringify({ ...(payloadObj || {}), requestId });
    const jobRes = db
      .prepare(
        `INSERT INTO job_queue (request_id, document, payload, status, priority, created_at)
         VALUES (?, ?, ?, 'PENDING', ?, ?)`
      )
      .run(requestId, reqEntry.document, fullPayload, priority, nowLocal());
    return { requestId, jobId: jobRes.lastInsertRowid };
  });
}

function enqueueJob(entry) {
  const db = getDb();
  return runInImmediateTx(db, () => {
    const existing = db
      .prepare('SELECT id FROM job_queue WHERE request_id = ?')
      .get(entry.request_id);
    if (existing) return { id: existing.id, duplicated: true };
    const res = db
      .prepare(
        `INSERT INTO job_queue (request_id, document, payload, status, priority, created_at)
         VALUES (?, ?, ?, 'PENDING', ?, ?)`
      )
      .run(entry.request_id, entry.document, entry.payload, entry.priority || 0, nowLocal());
    return { id: res.lastInsertRowid, duplicated: false };
  });
}

/**
 * Toma el siguiente job PENDING con lock atómico (por documento).
 * El lock de documento impide procesar dos trabajos del mismo documento
 * de forma simultánea. Devuelve null si no hay trabajo disponible.
 */
function claimNextJob(owner, leaseMs, maxAttempts = 3) {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const leaseUntil = new Date(Date.now() + leaseMs).toISOString();

  return runInImmediateTx(db, () => {
    // Marcar como FAILED definitivo los jobs expirados que ya superaron maxAttempts
    const exhausted = db
      .prepare(
        `SELECT id, request_id FROM job_queue
          WHERE status='PROCESSING' AND lease_until IS NOT NULL AND lease_until < ? AND attempts >= ?`
      )
      .all(nowIso, maxAttempts);
    if (exhausted.length > 0) {
      const doneAt = nowLocal();
      const errMsg = 'El proceso superó el máximo de reintentos por caída o timeout del worker.';
      const failJobStmt = db.prepare(
        `UPDATE job_queue
            SET status='FAILED', lock_owner=NULL, lease_until=NULL, completed_at=?, error=?
          WHERE id=? AND status='PROCESSING'`
      );
      const failReqStmt = db.prepare(
        `UPDATE transfer_requests
            SET status='FAILED', error_message=?, completed_at=?, updated_at=?
          WHERE id=? AND status IN ('PENDING','PROCESSING')`
      );
      for (const row of exhausted) {
        failJobStmt.run(doneAt, errMsg, row.id);
        failReqStmt.run(errMsg, new Date().toISOString(), doneAt, row.request_id);
      }
    }

    // Reasignar jobs cuyo lease expiró y aún tienen intentos disponibles
    db.prepare(
      `UPDATE job_queue
         SET status='PENDING', lock_owner=NULL, lease_until=NULL
       WHERE status='PROCESSING' AND lease_until IS NOT NULL AND lease_until < ? AND attempts < ?`
    ).run(nowIso, maxAttempts);

    // Buscar un job PENDING que no tenga otro job del mismo documento ya en
    // PROCESSING ni un PENDING más antiguo (FIFO estricto por documento).
    const candidate = db
      .prepare(
        `SELECT j.id
           FROM job_queue j
          WHERE j.status = 'PENDING'
            AND NOT EXISTS (
              SELECT 1 FROM job_queue o
               WHERE o.document = j.document
                 AND (o.status = 'PROCESSING' OR (o.status = 'PENDING' AND o.id < j.id))
            )
          ORDER BY j.priority DESC, j.id ASC
          LIMIT 1`
      )
      .get();

    if (!candidate) return null;

    const res = db
      .prepare(
        `UPDATE job_queue
            SET status='PROCESSING', lock_owner=?, lease_until=?,
                started_at=?, attempts=attempts+1
          WHERE id=? AND status='PENDING'`
      )
      .run(owner, leaseUntil, nowLocal(), candidate.id);

    if (res.changes === 0) return null;

    return db.prepare('SELECT * FROM job_queue WHERE id = ?').get(candidate.id);
  });
}

function markJobDone(id, payload = null, lockOwner = null) {
  const db = getDb();
  const payloadJson =
    payload !== null && payload !== undefined ? JSON.stringify(payload) : null;
  const res = db
    .prepare(
      `UPDATE job_queue
          SET status='DONE', lock_owner=NULL, lease_until=NULL,
              completed_at=?, error=NULL, payload=COALESCE(?, payload)
        WHERE id=? AND (? IS NULL OR (status='PROCESSING' AND lock_owner=?))`
    )
    .run(nowLocal(), payloadJson, id, lockOwner, lockOwner);
  return res.changes > 0;
}

function markJobFailed(id, error, lockOwner = null) {
  const db = getDb();
  const res = db
    .prepare(
      `UPDATE job_queue
          SET status='FAILED', lock_owner=NULL, lease_until=NULL,
              completed_at=?, error=?
        WHERE id=? AND (? IS NULL OR (status='PROCESSING' AND lock_owner=?))`
    )
    .run(nowLocal(), String(error || '').slice(0, 2000), id, lockOwner, lockOwner);
  return res.changes > 0;
}

function completeJobAndTransfer(jobId, requestId, lockOwner, result) {
  const db = getDb();
  return runInImmediateTx(db, () => {
    const jobRes = db
      .prepare(
        `UPDATE job_queue
            SET status='DONE', lock_owner=NULL, lease_until=NULL, completed_at=?, error=NULL
          WHERE id=? AND status='PROCESSING' AND lock_owner=?`
      )
      .run(nowLocal(), jobId, lockOwner);
    if (jobRes.changes === 0) return { changed: false };
    db.prepare(
      `UPDATE transfer_requests
          SET status='SUCCESS', source_branch=?, completed_at=?, error_message=NULL, updated_at=?
        WHERE id=?`
    ).run(result.sourceBranch || null, new Date().toISOString(), nowLocal(), requestId);
    return { changed: true };
  });
}

function failJobAndTransfer(jobId, requestId, lockOwner, errorMessage) {
  const db = getDb();
  return runInImmediateTx(db, () => {
    const jobRes = db
      .prepare(
        `UPDATE job_queue
            SET status='FAILED', lock_owner=NULL, lease_until=NULL, completed_at=?, error=?
          WHERE id=? AND status='PROCESSING' AND lock_owner=?`
      )
      .run(nowLocal(), String(errorMessage || '').slice(0, 2000), jobId, lockOwner);
    if (jobRes.changes === 0) return { changed: false };
    db.prepare(
      `UPDATE transfer_requests
          SET status='FAILED', error_message=?, completed_at=?, updated_at=?
        WHERE id=?`
    ).run(String(errorMessage || '').slice(0, 2000), new Date().toISOString(), nowLocal(), requestId);
    return { changed: true };
  });
}

// ---------------------------------------------------------------------
// ACTIVITY LOGS
// ---------------------------------------------------------------------

function insertLog(level, component, message, meta, requestId) {
  const db = getDb();
  db.prepare(
    `INSERT INTO activity_logs (level, component, message, meta, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    level,
    component || null,
    String(message),
    meta ? JSON.stringify(meta) : null,
    requestId || null,
    nowLocal()
  );
}

function listActivityLogs(opts = {}) {
  const db = getDb();
  const { limit = 100, requestId } = opts;
  if (requestId) {
    return db
      .prepare(
        'SELECT * FROM activity_logs WHERE request_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'
      )
      .all(requestId, limit);
  }
  return db
    .prepare('SELECT * FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(limit);
}

function listRecentErrors(limit = 20) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM activity_logs
        WHERE level IN ('error','warn')
        ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(limit);
}

// ---------------------------------------------------------------------
// ALLOWED NUMBERS
// ---------------------------------------------------------------------

function listAllowedNumbers() {
  const db = getDb();
  return db.prepare('SELECT * FROM allowed_numbers ORDER BY created_at DESC').all();
}

function isAllowedNumber(phoneNumber) {
  const db = getDb();
  return !!db.prepare('SELECT 1 FROM allowed_numbers WHERE phone_number = ?').get(normalizePhoneKey(phoneNumber));
}

function countAllowedNumbers() {
  const db = getDb();
  return db.prepare('SELECT COUNT(*) AS c FROM allowed_numbers').get().c;
}

function addAllowedNumber(phoneNumber, label) {
  const db = getDb();
  db.prepare(
    `INSERT INTO allowed_numbers (phone_number, label, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(phone_number) DO UPDATE SET label = excluded.label`
  ).run(normalizePhoneKey(phoneNumber), label || null, nowLocal());
}

function removeAllowedNumber(phoneNumber) {
  const db = getDb();
  const res = db.prepare('DELETE FROM allowed_numbers WHERE phone_number = ?').run(normalizePhoneKey(phoneNumber));
  return res.changes > 0;
}

function updateAllowedNumber(currentPhone, fields = {}) {
  const db = getDb();
  const currentKey = normalizePhoneKey(currentPhone);

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare('SELECT * FROM allowed_numbers WHERE phone_number = ?')
      .get(currentKey);
    if (!existing) {
      db.exec('COMMIT');
      return { ok: false, reason: 'not_found' };
    }

    const nextKey =
      fields.phone_number !== undefined
        ? normalizePhoneKey(fields.phone_number)
        : currentKey;
    if (!nextKey) {
      db.exec('COMMIT');
      return { ok: false, reason: 'invalid' };
    }

    const nextLabel =
      fields.label !== undefined
        ? (String(fields.label).trim() || null)
        : existing.label;

    if (nextKey !== currentKey) {
      const conflict = db
        .prepare('SELECT 1 FROM allowed_numbers WHERE phone_number = ?')
        .get(nextKey);
      if (conflict) {
        db.exec('COMMIT');
        return { ok: false, reason: 'conflict' };
      }
      db.prepare(
        'UPDATE allowed_numbers SET phone_number = ?, label = ? WHERE phone_number = ?'
      ).run(nextKey, nextLabel, currentKey);
    } else {
      db.prepare('UPDATE allowed_numbers SET label = ? WHERE phone_number = ?').run(
        nextLabel,
        currentKey
      );
    }

    const item = db
      .prepare('SELECT * FROM allowed_numbers WHERE phone_number = ?')
      .get(nextKey);
    db.exec('COMMIT');
    return { ok: true, item };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {
      /* ignore rollback errors */
    }
    if (/UNIQUE constraint failed/i.test(String(err.message))) {
      return { ok: false, reason: 'conflict' };
    }
    throw err;
  }
}

/**
 * Obtiene la etiqueta de un número autorizado.
 * @param {string} phone
 * @returns {string|null}
 */
function listAllowedNumbersMap() {
  const db = getDb();
  const rows = db.prepare('SELECT phone_number, label FROM allowed_numbers').all();
  const map = new Map();
  for (const r of rows) {
    map.set(normalizePhoneKey(r.phone_number), r.label || null);
  }
  return map;
}

function getNumberLabel(phone) {
  const db = getDb();
  const key = normalizePhoneKey(phone);
  const row = db.prepare('SELECT label FROM allowed_numbers WHERE phone_number = ?').get(key);
  return row && row.label ? row.label : null;
}

function getAllowedNumber(phone) {
  const db = getDb();
  const key = normalizePhoneKey(phone);
  return (
    db
      .prepare('SELECT phone_number, label, created_at FROM allowed_numbers WHERE phone_number = ?')
      .get(key) || null
  );
}

function pruneOldActivityLogs(days = 30) {
  const db = getDb();
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000);
  const cutoffLocal = cutoff
    .toLocaleString('sv-SE', { timeZone: config.timezone })
    .replace('T', ' ');
  const res = db
    .prepare('DELETE FROM activity_logs WHERE created_at < ?')
    .run(cutoffLocal);
  return res.changes || 0;
}

function recoverStaleSuperflexRequests() {
  const db = getDb();
  const now = nowLocal();
  const completedAt = new Date().toISOString();
  const msg = 'El servidor se reinició antes de completar la solicitud. Reintente el comando.';
  const papRes = db
    .prepare(
      `UPDATE papeleria_requests
          SET status='FAILED', error_code='INTERRUPTED', error_message=?,
              completed_at=?, updated_at=?
        WHERE status IN ('PENDING','PROCESSING')`
    )
    .run(msg, completedAt, now);
  const pwdRes = db
    .prepare(
      `UPDATE password_reset_requests
          SET status='FAILED', error_code='INTERRUPTED', error_message=?,
              completed_at=?, updated_at=?
        WHERE status IN ('PENDING','PROCESSING')`
    )
    .run(msg, completedAt, now);
  return {
    papeleriaRecovered: papRes.changes || 0,
    passwordResetRecovered: pwdRes.changes || 0,
  };
}

// ---------------------------------------------------------------------
// USERS
// ---------------------------------------------------------------------

function createUser(user) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO users
         (username, password_hash, password_salt, role, display_name,
          enabled, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      user.username,
      user.password_hash,
      user.password_salt,
      user.role || 'scheduler',
      user.display_name || null,
      user.enabled === undefined ? 1 : (user.enabled ? 1 : 0),
      user.created_by || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

/** Devuelve la fila completa (incluye hash/salt). Solo para autenticación. */
function findUserByUsername(username) {
  const db = getDb();
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) || null;
}

function findUserById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

/** Listado seguro: nunca expone hash/salt. */
function listUsers() {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, username, role, display_name, enabled, token_version, created_by,
              created_at, updated_at
         FROM users ORDER BY id ASC`
    )
    .all();
}

function updateUser(id, fields) {
  const db = getDb();
  const allowed = [
    'username',
    'password_hash',
    'password_salt',
    'role',
    'display_name',
    'enabled',
  ];
  const sets = [];
  const params = [];
  let shouldBumpToken = false;
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
      if (key === 'password_hash' || key === 'role' || key === 'enabled') {
        shouldBumpToken = true;
      }
    }
  }
  if (sets.length === 0) return false;
  if (shouldBumpToken) {
    sets.push('token_version = token_version + 1');
  }
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return res.changes > 0;
}

function bumpUserTokenVersion(id) {
  const db = getDb();
  const res = db
    .prepare('UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?')
    .run(nowLocal(), id);
  return res.changes > 0;
}

function countUsers() {
  const db = getDb();
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
}

// ---------------------------------------------------------------------
// SCHEDULES (programación automática de traslados)
// ---------------------------------------------------------------------

function createSchedule(s) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO schedules
         (document, destination_branch, scheduled_date, scheduled_time,
          scheduled_at_utc, timezone, status, created_by_user_id,
          created_by_username, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?)`
    )
    .run(
      s.document,
      s.destination_branch,
      s.scheduled_date,
      s.scheduled_time,
      s.scheduled_at_utc,
      s.timezone || 'America/Bogota',
      s.created_by_user_id || null,
      s.created_by_username,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function getScheduleById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) || null;
}

function listSchedules(opts = {}) {
  const db = getDb();
  const {
    limit = 100,
    offset = 0,
    status,
    document,
    date,
    userId,
    isAdmin = false,
  } = opts;
  const where = [];
  const params = [];
  if (!isAdmin) {
    where.push('created_by_user_id = ?');
    params.push(userId);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  if (date) {
    where.push('scheduled_date = ?');
    params.push(date);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM schedules ${whereSql}
        ORDER BY scheduled_at_utc DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function countSchedules(opts = {}) {
  const db = getDb();
  const { status, document, date, userId, isAdmin = false } = opts;
  const where = [];
  const params = [];
  if (!isAdmin) {
    where.push('created_by_user_id = ?');
    params.push(userId);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  if (date) {
    where.push('scheduled_date = ?');
    params.push(date);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM schedules ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

/** Solo permite modificar programaciones aún no despachadas. */
function updateSchedule(id, fields) {
  const db = getDb();
  const allowed = [
    'document',
    'destination_branch',
    'scheduled_date',
    'scheduled_time',
    'scheduled_at_utc',
    'timezone',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE schedules SET ${sets.join(', ')} WHERE id = ? AND status = 'SCHEDULED'`)
    .run(...params);
  return res.changes > 0;
}

function cancelSchedule(id, actorUsername) {
  const db = getDb();
  const res = db
    .prepare(
      `UPDATE schedules
          SET status='CANCELLED', cancelled_at=?, cancelled_by=?, updated_at=?
        WHERE id=? AND status='SCHEDULED'`
    )
    .run(nowLocal(), actorUsername || null, nowLocal(), id);
  return res.changes > 0;
}

function listDueSchedules(nowUtc, limit = 50) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM schedules
        WHERE status = 'SCHEDULED' AND scheduled_at_utc <= ?
        ORDER BY scheduled_at_utc ASC, id ASC LIMIT ?`
    )
    .all(nowUtc, limit);
}

/**
 * Despacha atómicamente una programación vencida hacia la cola existente.
 * - Crea (o reutiliza) el transfer_request con message_id idempotente.
 * - Encola el job de forma idempotente.
 * - Transiciona SCHEDULED -> QUEUED solo si sigue en SCHEDULED.
 * Todo dentro de una única transacción: un crash no deja estados a medias.
 */
function dispatchSchedule(id, opts = {}) {
  const db = getDb();
  const nowUtc = opts.nowUtc || new Date().toISOString();
  const lateThresholdMs = opts.lateThresholdMs || 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const sch = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);
    if (!sch || sch.status !== 'SCHEDULED') {
      db.exec('COMMIT');
      return { dispatched: false, reason: 'not_scheduled' };
    }
    if (sch.scheduled_at_utc > nowUtc) {
      db.exec('COMMIT');
      return { dispatched: false, reason: 'not_due' };
    }

    const messageId = `sched:${id}`;
    let request = db
      .prepare('SELECT * FROM transfer_requests WHERE message_id = ?')
      .get(messageId);
    let requestId;
    if (request) {
      requestId = request.id;
    } else {
      const ins = db
        .prepare(
          `INSERT INTO transfer_requests
             (message_id, phone_number, document, source_branch,
              destination_branch, status, error_message, raw_message,
              origin, created_by_username, schedule_id, created_at)
           VALUES (?, '', ?, NULL, ?, 'PENDING', NULL, NULL, 'panel', ?, ?, ?)`
        )
        .run(messageId, sch.document, sch.destination_branch, sch.created_by_username, id, nowLocal());
      requestId = ins.lastInsertRowid;
    }

    let job = db.prepare('SELECT id FROM job_queue WHERE request_id = ?').get(requestId);
    let jobId;
    if (job) {
      jobId = job.id;
    } else {
      const payload = JSON.stringify({
        origin: 'panel',
        notify: false,
        scheduleId: id,
        document: sch.document,
        branch: sch.destination_branch,
        phoneNumber: '',
        chatId: null,
      });
      const ins = db
        .prepare(
          `INSERT INTO job_queue (request_id, document, payload, status, priority, created_at)
           VALUES (?, ?, ?, 'PENDING', 0, ?)`
        )
        .run(requestId, sch.document, payload, nowLocal());
      jobId = ins.lastInsertRowid;
    }

    const late =
      Date.parse(nowUtc) - Date.parse(sch.scheduled_at_utc) > lateThresholdMs ? 1 : 0;

    db.prepare(
      `UPDATE schedules
          SET status='QUEUED', request_id=?, job_id=?, dispatched_at=?,
              late=?, updated_at=?
        WHERE id=? AND status='SCHEDULED'`
    ).run(requestId, jobId, nowLocal(), late, nowLocal(), id);

    insertScheduleAudit({
      schedule_id: id,
      action: 'DISPATCHED',
      actor_username: sch.created_by_username,
      actor_user_id: sch.created_by_user_id,
      details: { requestId, jobId, late: !!late, nowUtc },
    });

    db.exec('COMMIT');
    return { dispatched: true, requestId, jobId, late: !!late };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * Proyecta el estado de transfer_requests sobre las programaciones activas.
 * No ejecuta nada: solo sincroniza QUEUED/PROCESSING con la cola/worker.
 */
function syncScheduleStatuses() {
  const db = getDb();
  const map = {
    PENDING: 'QUEUED',
    PROCESSING: 'PROCESSING',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
  };

  return runInImmediateTx(db, () => {
    const rows = db
      .prepare(
        `SELECT s.id, s.status, s.request_id, s.created_by_username,
                s.created_by_user_id, t.status AS req_status,
                t.error_message, t.completed_at
           FROM schedules s
           JOIN transfer_requests t ON t.id = s.request_id
          WHERE s.status IN ('QUEUED','PROCESSING') AND s.request_id IS NOT NULL`
      )
      .all();

    const updated = [];
    for (const r of rows) {
      const next = map[r.req_status];
      if (!next || next === r.status) continue;
      const terminal = next === 'SUCCESS' || next === 'FAILED';
      const res = db
        .prepare(
          `UPDATE schedules
              SET status=?, updated_at=?, executed_at=?, error_message=?, result_message=?
            WHERE id=? AND status=?`
        )
        .run(
          next,
          nowLocal(),
          terminal ? (r.completed_at || nowLocal()) : null,
          next === 'FAILED' ? (r.error_message || null) : null,
          next === 'SUCCESS' ? 'Traslado ejecutado correctamente' : null,
          r.id,
          r.status
        );
      if (res.changes > 0) {
        insertScheduleAudit({
          schedule_id: r.id,
          action: next === 'SUCCESS' ? 'EXECUTED' : next === 'FAILED' ? 'FAILED' : 'STATUS_CHANGED',
          actor_username: 'sistema',
          actor_user_id: null,
          details: { status: next },
        });
        updated.push(r.id);
      }
    }
    return updated;
  });
}

function insertScheduleAudit(entry) {
  const db = getDb();
  db.prepare(
    `INSERT INTO schedule_audit
       (schedule_id, action, actor_username, actor_user_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    entry.schedule_id,
    entry.action,
    entry.actor_username || null,
    entry.actor_user_id || null,
    entry.details ? JSON.stringify(entry.details) : null,
    nowLocal()
  );
}

function listScheduleAudit(scheduleId) {
  const db = getDb();
  return db
    .prepare(
      'SELECT * FROM schedule_audit WHERE schedule_id = ? ORDER BY id ASC'
    )
    .all(scheduleId);
}

// ---------------------------------------------------------------------
// PAPELERIA REQUESTS (SuperFlex)
// ---------------------------------------------------------------------

function createPapeleriaRequest(req) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO papeleria_requests
         (message_id, phone_number, contact_label, company, document,
          status, unit_detected, quantity_assigned, serie_alf,
          numero_inicial, numero_final, worker_mac,
          error_code, error_message, raw_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.message_id,
      req.phone_number,
      req.contact_label || null,
      req.company || null,
      req.document || null,
      req.status || 'PENDING',
      req.unit_detected || null,
      req.quantity_assigned !== undefined ? req.quantity_assigned : null,
      req.serie_alf || null,
      req.numero_inicial || null,
      req.numero_final || null,
      req.worker_mac || null,
      req.error_code || null,
      req.error_message || null,
      req.raw_message || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function findPapeleriaRequestByMessageId(messageId) {
  const db = getDb();
  return (
    db
      .prepare('SELECT * FROM papeleria_requests WHERE message_id = ?')
      .get(messageId) || null
  );
}

function getPapeleriaRequestById(id) {
  const db = getDb();
  return (
    db.prepare('SELECT * FROM papeleria_requests WHERE id = ?').get(id) || null
  );
}

function updatePapeleriaRequest(id, fields) {
  const db = getDb();
  const allowed = [
    'contact_label',
    'company',
    'document',
    'status',
    'unit_detected',
    'quantity_assigned',
    'serie_alf',
    'numero_inicial',
    'numero_final',
    'worker_mac',
    'started_at',
    'completed_at',
    'error_code',
    'error_message',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE papeleria_requests SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function listPapeleriaRequests(opts = {}) {
  const db = getDb();
  const { limit = 100, offset = 0, company, status, document } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('(company = ? OR company LIKE ?)');
    params.push(company, `%${company}%`);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM papeleria_requests ${whereSql}
        ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function countPapeleriaRequests(opts = {}) {
  const db = getDb();
  const { company, status, document } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('(company = ? OR company LIKE ?)');
    params.push(company, `%${company}%`);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM papeleria_requests ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

// ---------------------------------------------------------------------
// PASSWORD RESET REQUESTS (SuperFlex Security)
// ---------------------------------------------------------------------

function createPasswordResetRequest(req) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO password_reset_requests
         (message_id, phone_number, contact_label, company, document,
          status, worker_mac, confirmation_message,
          error_code, error_message, raw_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.message_id,
      req.phone_number,
      req.contact_label || null,
      req.company || null,
      req.document || null,
      req.status || 'PENDING',
      req.worker_mac || null,
      req.confirmation_message || null,
      req.error_code || null,
      req.error_message || null,
      req.raw_message || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function findPasswordResetRequestByMessageId(messageId) {
  const db = getDb();
  return (
    db
      .prepare('SELECT * FROM password_reset_requests WHERE message_id = ?')
      .get(messageId) || null
  );
}

function getPasswordResetRequestById(id) {
  const db = getDb();
  return (
    db.prepare('SELECT * FROM password_reset_requests WHERE id = ?').get(id) || null
  );
}

function updatePasswordResetRequest(id, fields) {
  const db = getDb();
  const allowed = [
    'contact_label',
    'company',
    'document',
    'status',
    'worker_mac',
    'confirmation_message',
    'started_at',
    'completed_at',
    'error_code',
    'error_message',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE password_reset_requests SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function listPasswordResetRequests(opts = {}) {
  const db = getDb();
  const { limit = 100, offset = 0, company, status, document } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('(company = ? OR company LIKE ?)');
    params.push(company, `%${company}%`);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM password_reset_requests ${whereSql}
        ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function countPasswordResetRequests(opts = {}) {
  const db = getDb();
  const { company, status, document } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('(company = ? OR company LIKE ?)');
    params.push(company, `%${company}%`);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (document) {
    where.push('document = ?');
    params.push(document);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM password_reset_requests ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

// ---------------------------------------------------------------------
// PAPER INVENTORY ALERTS (SuperFlex)
// ---------------------------------------------------------------------

function getPaperAlertState(company) {
  const db = getDb();
  const key = String(company || '').trim().toUpperCase();
  if (!key) return null;
  return (
    db
      .prepare('SELECT * FROM paper_inventory_alert_state WHERE company = ?')
      .get(key) || null
  );
}

function listPaperAlertStates() {
  const db = getDb();
  return db
    .prepare('SELECT * FROM paper_inventory_alert_state ORDER BY company ASC')
    .all();
}

function upsertPaperAlertState(company, fields = {}) {
  const db = getDb();
  const key = String(company || '').trim().toUpperCase();
  const now = nowLocal();

  return runInImmediateTx(db, () => {
    const existing = getPaperAlertState(key);
    if (!existing) {
      db.prepare(
        `INSERT INTO paper_inventory_alert_state
           (company, last_available_rolls, low_alert_sent, exhausted_alert_sent,
            low_alert_sent_at, exhausted_alert_sent_at, last_checked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        key,
        fields.last_available_rolls !== undefined ? fields.last_available_rolls : null,
        fields.low_alert_sent ? 1 : 0,
        fields.exhausted_alert_sent ? 1 : 0,
        fields.low_alert_sent_at || null,
        fields.exhausted_alert_sent_at || null,
        fields.last_checked_at || now,
        now
      );
      return getPaperAlertState(key);
    }

    const allowed = [
      'last_available_rolls',
      'low_alert_sent',
      'exhausted_alert_sent',
      'low_alert_sent_at',
      'exhausted_alert_sent_at',
      'last_checked_at',
    ];
    const sets = [];
    const params = [];
    for (const k of allowed) {
      if (k in fields) {
        sets.push(`${k} = ?`);
        params.push(fields[k]);
      }
    }
    sets.push('updated_at = ?');
    params.push(now, key);
    db.prepare(`UPDATE paper_inventory_alert_state SET ${sets.join(', ')} WHERE company = ?`).run(
      ...params
    );
    return getPaperAlertState(key);
  });
}

function createPaperAlertLog(entry) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO paper_inventory_alert_logs
         (alert_event_id, company, alert_type, available_rolls,
          recipient_phone, recipient_order, status, attempts,
          message_text, error_message, sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.alert_event_id,
      String(entry.company || '').trim().toUpperCase(),
      entry.alert_type,
      Number.isFinite(Number(entry.available_rolls)) ? Number(entry.available_rolls) : 0,
      entry.recipient_phone,
      entry.recipient_order,
      entry.status || 'PENDING',
      entry.attempts !== undefined ? entry.attempts : 0,
      entry.message_text || null,
      entry.error_message || null,
      entry.sent_at || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function updatePaperAlertLog(id, fields) {
  const db = getDb();
  const allowed = ['status', 'attempts', 'error_message', 'sent_at'];
  const sets = [];
  const params = [];
  for (const k of allowed) {
    if (k in fields) {
      sets.push(`${k} = ?`);
      params.push(fields[k]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal(), id);
  const res = db
    .prepare(`UPDATE paper_inventory_alert_logs SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function listPaperAlertLogs(opts = {}) {
  const db = getDb();
  const { limit = 100, offset = 0, company, alert_type, status } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (alert_type) {
    where.push('alert_type = ?');
    params.push(alert_type);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM paper_inventory_alert_logs ${whereSql}
        ORDER BY id DESC LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function countPaperAlertLogs(opts = {}) {
  const db = getDb();
  const { company, alert_type, status } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (alert_type) {
    where.push('alert_type = ?');
    params.push(alert_type);
  }
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM paper_inventory_alert_logs ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

function listPaperAlertLogsByEvent(alertEventId) {
  const db = getDb();
  return db
    .prepare(
      'SELECT * FROM paper_inventory_alert_logs WHERE alert_event_id = ? ORDER BY recipient_order ASC, id ASC'
    )
    .all(alertEventId);
}

// ---------- Loterías y Ejecuciones de Rifas ----------

function listRaffleLotteryConfigs() {
  const db = getDb();
  return db
    .prepare('SELECT * FROM raffle_lottery_config ORDER BY sort_order ASC')
    .all();
}

function getRaffleLotteryConfig(dayKey) {
  const db = getDb();
  return db
    .prepare('SELECT * FROM raffle_lottery_config WHERE day_key = ?')
    .get(String(dayKey || '').trim().toUpperCase());
}

function updateRaffleLotteryConfig(dayKey, fields = {}) {
  const db = getDb();
  const key = String(dayKey || '').trim().toUpperCase();
  const sets = [];
  const params = [];
  if ('lottery_code' in fields) {
    sets.push('lottery_code = ?');
    params.push(Number(fields.lottery_code));
  }
  if ('active' in fields) {
    sets.push('active = ?');
    params.push(fields.active ? 1 : 0);
  }
  if ('updated_by' in fields) {
    sets.push('updated_by = ?');
    params.push(fields.updated_by || null);
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(key);
  const res = db
    .prepare(`UPDATE raffle_lottery_config SET ${sets.join(', ')} WHERE day_key = ?`)
    .run(...params);
  return res.changes > 0;
}

function createRaffleExecution(data) {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `INSERT INTO raffle_executions
         (execution_date, company, raffle_name, short_name, day_of_week,
          is_holiday, holiday_name, expected_lottery_code, selected_lottery_code,
          selected_lottery_name, lottery_selection_status, creation_status,
          configuration_status, approval_status, overall_status, failed_stage,
          superflex_message, error_message, superflex_raffle_id, triggered_by,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      data.execution_date,
      String(data.company || '').trim().toUpperCase(),
      data.raffle_name,
      data.short_name,
      data.day_of_week,
      data.is_holiday ? 1 : 0,
      data.holiday_name || null,
      Number(data.expected_lottery_code),
      data.selected_lottery_code !== undefined && data.selected_lottery_code !== null
        ? String(data.selected_lottery_code)
        : null,
      data.selected_lottery_name || null,
      data.lottery_selection_status || 'PENDING',
      data.creation_status || 'PENDING',
      data.configuration_status || 'PENDING',
      data.approval_status || 'PENDING',
      data.overall_status || 'PROCESSING',
      data.failed_stage || null,
      data.superflex_message || null,
      data.error_message || null,
      data.superflex_raffle_id || null,
      data.triggered_by || null,
      now,
      now
    );
  return res.lastInsertRowid;
}

function getRaffleExecutionById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM raffle_executions WHERE id = ?').get(id);
}

function updateRaffleExecution(id, fields = {}) {
  const db = getDb();
  const allowed = [
    'selected_lottery_code',
    'selected_lottery_name',
    'lottery_selection_status',
    'creation_status',
    'configuration_status',
    'approval_status',
    'overall_status',
    'failed_stage',
    'superflex_message',
    'error_message',
    'superflex_raffle_id',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE raffle_executions SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function findSuccessfulRaffleExecution(executionDate, company) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM raffle_executions
        WHERE execution_date = ? AND company = ? AND overall_status = 'SUCCESS'
        ORDER BY id DESC LIMIT 1`
    )
    .get(executionDate, String(company || '').trim().toUpperCase());
}

function listRaffleExecutions(opts = {}) {
  const db = getDb();
  const { company, date, status, limit = 50, offset = 0 } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (date) {
    where.push('execution_date = ?');
    params.push(String(date).trim());
  }
  if (status) {
    where.push('overall_status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT * FROM raffle_executions ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
}

function countRaffleExecutions(opts = {}) {
  const db = getDb();
  const { company, date, status } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (date) {
    where.push('execution_date = ?');
    params.push(String(date).trim());
  }
  if (status) {
    where.push('overall_status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM raffle_executions ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

function recoverStaleRaffleExecutions() {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `UPDATE raffle_executions
          SET overall_status = 'FAILED',
              failed_stage = COALESCE(failed_stage, 'INTERRUPTED'),
              error_message = COALESCE(error_message, 'Proceso interrumpido por reinicio del servidor'),
              updated_at = ?
        WHERE overall_status = 'PROCESSING'`
    )
    .run(now);
  return res.changes || 0;
}

// ---------------------------------------------------------------------
// POS RESOURCE REQUESTS (Módem / Radio en Recursos POS de SuperFlex)
// ---------------------------------------------------------------------

function createPosResourceRequest(reqData) {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `INSERT INTO pos_resource_requests
         (message_id, phone_number, contact_label, company, operation, pos_id,
          component_name, previous_url, new_url, first_save_status, confirm_save_status,
          status, already_configured, error_code, error_message, raw_message,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      reqData.message_id,
      reqData.phone_number,
      reqData.contact_label || null,
      reqData.company || null,
      reqData.operation || null,
      reqData.pos_id || null,
      reqData.component_name || 'MF-URL-PRINCIPAL',
      reqData.previous_url || null,
      reqData.new_url || null,
      reqData.first_save_status || null,
      reqData.confirm_save_status || null,
      reqData.status || 'PENDING',
      reqData.already_configured ? 1 : 0,
      reqData.error_code || null,
      reqData.error_message || null,
      reqData.raw_message || null,
      now,
      now
    );
  return res.lastInsertRowid;
}

function findPosResourceRequestByMessageId(messageId) {
  const db = getDb();
  return (
    db.prepare('SELECT * FROM pos_resource_requests WHERE message_id = ?').get(messageId) ||
    null
  );
}

function updatePosResourceRequest(id, fields = {}) {
  const db = getDb();
  const allowed = [
    'contact_label',
    'company',
    'operation',
    'pos_id',
    'component_name',
    'previous_url',
    'new_url',
    'first_save_status',
    'confirm_save_status',
    'status',
    'already_configured',
    'error_code',
    'error_message',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(key === 'already_configured' ? (fields[key] ? 1 : 0) : fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE pos_resource_requests SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function buildPosResourceWhere(opts = {}) {
  const { company, posId, status, operation } = opts;
  const where = [];
  const params = [];
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (posId) {
    where.push('pos_id = ?');
    params.push(String(posId).trim());
  }
  if (status) {
    where.push('status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  if (operation) {
    where.push('operation = ?');
    params.push(String(operation).trim().toUpperCase());
  }
  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

function listPosResourceRequests(opts = {}) {
  const db = getDb();
  const { limit = 50, offset = 0 } = opts;
  const { whereSql, params } = buildPosResourceWhere(opts);
  return db
    .prepare(
      `SELECT * FROM pos_resource_requests ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
}

function countPosResourceRequests(opts = {}) {
  const db = getDb();
  const { whereSql, params } = buildPosResourceWhere(opts);
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM pos_resource_requests ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

function recoverStalePosResourceRequests() {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `UPDATE pos_resource_requests
          SET status = 'FAILED',
              error_code = COALESCE(error_code, 'INTERRUPTED'),
              error_message = COALESCE(error_message, 'El servidor se reinició antes de completar la solicitud. Verifique el estado en SuperFlex antes de reintentar.'),
              updated_at = ?
        WHERE status IN ('PENDING', 'PROCESSING')`
    )
    .run(now);
  return res.changes || 0;
}

function runInTx(fn) {
  return runInImmediateTx(getDb(), fn);
}

// ---------------------------------------------------------------------
// APP SETTINGS (parámetros persistentes del panel administrativo)
// ---------------------------------------------------------------------

function getAppSetting(key) {
  const db = getDb();
  const k = String(key || '').trim();
  if (!k) return null;
  return db.prepare('SELECT * FROM app_settings WHERE key = ?').get(k) || null;
}

function setAppSetting(key, value, updatedBy = null) {
  const db = getDb();
  const k = String(key || '').trim();
  if (!k) throw new Error('La clave de configuración no puede estar vacía.');
  const now = nowLocal();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(k, String(value), updatedBy || null, now);
  return getAppSetting(k);
}

function isRaffleAutoExecutionEnabled(defaultValue = true) {
  const row = getAppSetting('raffle_auto_enabled');
  if (!row) return Boolean(defaultValue);
  const v = String(row.value || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

function isCashClosingAutoExecutionEnabled(defaultValue = true) {
  const row = getAppSetting('cash_closing_auto_enabled');
  if (!row) return Boolean(defaultValue);
  const v = String(row.value || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

function isCarteraAutoSyncEnabled(defaultValue = true) {
  const row = getAppSetting('cartera_auto_sync_enabled');
  if (!row) return Boolean(defaultValue);
  const v = String(row.value || '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

function findRecentCarteraNotFoundLog(document, company, sinceLocal) {
  const db = getDb();
  const cleanDoc = String(document || '').trim();
  const cleanComp = String(company || '').trim().toUpperCase();
  if (!cleanDoc || !cleanComp) return null;
  return (
    db
      .prepare(
        `SELECT * FROM cartera_operation_logs
          WHERE action = 'BLOCK'
            AND document = ?
            AND company = ?
            AND error_code = 'DOCUMENT_NOT_FOUND'
            AND created_at >= ?
          ORDER BY id DESC LIMIT 1`
      )
      .get(cleanDoc, cleanComp, String(sinceLocal || '')) || null
  );
}

// ---------------------------------------------------------------------
// CASH CLOSING EXECUTIONS (Cierre y apertura diaria de cajas BusinessNET)
// ---------------------------------------------------------------------

function createCashClosingExecution(data) {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `INSERT INTO cash_closing_executions
         (execution_date, close_date, open_date, started_at, completed_at,
          close_multired_status, close_servired_status,
          close_daily_period_status, close_zone_periods_status,
          open_daily_period_status, open_servired_status, open_multired_status,
          final_validation_status, screenshot_path, email_status,
          email_recipients_count, email_sent_at, email_error,
          overall_status, failed_stage, error_message, triggered_by,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      data.execution_date,
      data.close_date,
      data.open_date,
      data.started_at || now,
      data.completed_at || null,
      data.close_multired_status || 'PENDING',
      data.close_servired_status || 'PENDING',
      data.close_daily_period_status || 'PENDING',
      data.close_zone_periods_status || 'PENDING',
      data.open_daily_period_status || 'PENDING',
      data.open_servired_status || 'PENDING',
      data.open_multired_status || 'PENDING',
      data.final_validation_status || 'PENDING',
      data.screenshot_path || null,
      data.email_status || 'PENDING',
      Number(data.email_recipients_count || 0),
      data.email_sent_at || null,
      data.email_error || null,
      data.overall_status || 'PROCESSING',
      data.failed_stage || null,
      data.error_message || null,
      data.triggered_by || null,
      now,
      now
    );
  return res.lastInsertRowid;
}

function getCashClosingExecutionById(id) {
  const db = getDb();
  return (
    db.prepare('SELECT * FROM cash_closing_executions WHERE id = ?').get(id) || null
  );
}

function updateCashClosingExecution(id, fields = {}) {
  const db = getDb();
  const allowed = [
    'completed_at',
    'close_multired_status',
    'close_servired_status',
    'close_daily_period_status',
    'close_zone_periods_status',
    'open_daily_period_status',
    'open_servired_status',
    'open_multired_status',
    'final_validation_status',
    'screenshot_path',
    'email_status',
    'email_recipients_count',
    'email_sent_at',
    'email_error',
    'overall_status',
    'failed_stage',
    'error_message',
  ];
  const sets = [];
  const params = [];
  for (const key of allowed) {
    if (key in fields) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length === 0) return false;
  sets.push('updated_at = ?');
  params.push(nowLocal());
  params.push(id);
  const res = db
    .prepare(`UPDATE cash_closing_executions SET ${sets.join(', ')} WHERE id = ?`)
    .run(...params);
  return res.changes > 0;
}

function findSuccessfulCashClosingExecution(executionDate) {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT * FROM cash_closing_executions
          WHERE execution_date = ? AND overall_status IN ('SUCCESS', 'PARTIAL_EMAIL_FAILED')
          ORDER BY id DESC LIMIT 1`
      )
      .get(String(executionDate || '').trim()) || null
  );
}

function listCashClosingExecutions(opts = {}) {
  const db = getDb();
  const { date, status, limit = 50, offset = 0 } = opts;
  const where = [];
  const params = [];
  if (date) {
    where.push('execution_date = ?');
    params.push(String(date).trim());
  }
  if (status) {
    where.push('overall_status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT * FROM cash_closing_executions ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
}

function countCashClosingExecutions(opts = {}) {
  const db = getDb();
  const { date, status } = opts;
  const where = [];
  const params = [];
  if (date) {
    where.push('execution_date = ?');
    params.push(String(date).trim());
  }
  if (status) {
    where.push('overall_status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM cash_closing_executions ${whereSql}`)
    .get(...params);
  return row ? row.c : 0;
}

function recoverStaleCashClosingExecutions() {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `UPDATE cash_closing_executions
          SET overall_status = 'FAILED',
              failed_stage = COALESCE(failed_stage, 'INTERRUPTED'),
              error_message = COALESCE(error_message, 'Proceso interrumpido por reinicio del servidor'),
              completed_at = COALESCE(completed_at, ?),
              updated_at = ?
        WHERE overall_status = 'PROCESSING'`
    )
    .run(now, now);
  return res.changes || 0;
}

// ---------------------------------------------------------------------
// WHATSAPP OUTAGE RECOVERY (mensajes no atendidos durante caída)
// ---------------------------------------------------------------------

function getWaLastOnlineAt() {
  const row = getAppSetting('wa_last_online_at');
  if (!row) return null;
  const num = Number(row.value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function setWaLastOnlineAt(epochMs) {
  const ts = Number(epochMs);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return setAppSetting('wa_last_online_at', String(Math.floor(ts)), 'whatsapp');
}

function enqueueWaOutageNotification({
  outage_id,
  chat_id,
  phone_number = null,
  last_unattended_msg_id = null,
  last_unattended_at,
}) {
  const db = getDb();
  const chat = String(chat_id || '').trim();
  const msgId = last_unattended_msg_id ? String(last_unattended_msg_id).trim() : null;
  if (!chat) return null;

  // Evitar notificar dos veces el mismo último mensaje entrante aunque ocurran múltiples reinicios
  if (msgId) {
    const alreadySentSameMsg = db
      .prepare(
        `SELECT id FROM wa_outage_notifications
          WHERE chat_id = ? AND last_unattended_msg_id = ? AND status = 'SENT'
          LIMIT 1`
      )
      .get(chat, msgId);
    if (alreadySentSameMsg) return null;
  }

  const now = nowLocal();
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO wa_outage_notifications
         (outage_id, chat_id, phone_number, last_unattended_msg_id, last_unattended_at,
          status, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`
    )
    .run(
      String(outage_id),
      chat,
      phone_number ? String(phone_number) : null,
      msgId,
      Number(last_unattended_at || Date.now()),
      now,
      now
    );
  return res.changes > 0 ? res.lastInsertRowid : null;
}

function listPendingWaOutageNotifications(maxAttempts = 3) {
  const db = getDb();
  return db
    .prepare(
      `SELECT * FROM wa_outage_notifications
        WHERE status IN ('PENDING', 'FAILED') AND attempts < ?
        ORDER BY id ASC`
    )
    .all(Number(maxAttempts));
}

function markWaOutageNotificationSent(id) {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `UPDATE wa_outage_notifications
          SET status = 'SENT',
              attempts = attempts + 1,
              last_error = NULL,
              sent_at = ?,
              updated_at = ?
        WHERE id = ?`
    )
    .run(now, now, id);
  return res.changes > 0;
}

function markWaOutageNotificationFailed(id, errorMessage) {
  const db = getDb();
  const now = nowLocal();
  const res = db
    .prepare(
      `UPDATE wa_outage_notifications
          SET status = 'FAILED',
              attempts = attempts + 1,
              last_error = ?,
              updated_at = ?
        WHERE id = ?`
    )
    .run(String(errorMessage || 'Error enviando notificación'), now, id);
  return res.changes > 0;
}

function listWaOutageNotifications(opts = {}) {
  const db = getDb();
  const { limit = 50, offset = 0 } = opts;
  return db
    .prepare('SELECT * FROM wa_outage_notifications ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(limit, offset);
}

// ---------------------------------------------------------------------
// CARTERA — BLOQUEOS Y DESBLOQUEOS DE USUARIOS EN SUPERFLEX SECURITY
// ---------------------------------------------------------------------

function findActiveCarteraBlock(document, company) {
  const db = getDb();
  const cleanDoc = String(document || '').trim();
  const cleanComp = String(company || '').trim().toUpperCase();
  if (!cleanDoc || !cleanComp) return null;
  return (
    db
      .prepare(
        `SELECT * FROM cartera_user_blocks
          WHERE document = ? AND company = ? AND status = 'BLOCKED'
          LIMIT 1`
      )
      .get(cleanDoc, cleanComp) || null
  );
}

function findActiveCarteraBlocksByDocument(document) {
  const db = getDb();
  const cleanDoc = String(document || '').trim();
  if (!cleanDoc) return [];
  return db
    .prepare(
      `SELECT * FROM cartera_user_blocks
        WHERE document = ? AND status = 'BLOCKED'
        ORDER BY company ASC`
    )
    .all(cleanDoc);
}

function getCarteraBlockById(id) {
  const db = getDb();
  return db.prepare('SELECT * FROM cartera_user_blocks WHERE id = ?').get(Number(id)) || null;
}

function createCarteraBlock(data) {
  const db = getDb();
  const ts = nowLocal();
  const res = db
    .prepare(
      `INSERT INTO cartera_user_blocks
         (document, company, user_full_name, status, blocked_by, blocked_at,
          block_worker_mac, block_message, created_at, updated_at)
       VALUES (?, ?, ?, 'BLOCKED', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(data.document || '').trim(),
      String(data.company || '').trim().toUpperCase(),
      data.user_full_name || null,
      data.blocked_by || 'cartera',
      ts,
      data.block_worker_mac || null,
      data.block_message || null,
      ts,
      ts
    );
  return res.lastInsertRowid;
}

function markCarteraBlockUnblocked(id, data = {}) {
  const db = getDb();
  const ts = nowLocal();
  const res = db
    .prepare(
      `UPDATE cartera_user_blocks
          SET status = 'UNBLOCKED',
              unblocked_by = ?,
              unblocked_at = ?,
              unblock_worker_mac = ?,
              unblock_message = ?,
              updated_at = ?
        WHERE id = ? AND status = 'BLOCKED'`
    )
    .run(
      data.unblocked_by || 'cartera',
      ts,
      data.unblock_worker_mac || null,
      data.unblock_message || null,
      ts,
      Number(id)
    );
  return res.changes > 0;
}

function listActiveCarteraBlocks(opts = {}) {
  const db = getDb();
  const { document, company, limit = 200, offset = 0 } = opts;
  const where = [`status = 'BLOCKED'`];
  const params = [];
  if (document) {
    where.push('document LIKE ?');
    params.push(`%${String(document).trim()}%`);
  }
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM cartera_user_blocks
        WHERE ${where.join(' AND ')}
        ORDER BY blocked_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function listCarteraHistory(opts = {}) {
  const db = getDb();
  const { document, company, status, limit = 200, offset = 0 } = opts;
  const where = [];
  const params = [];
  if (document) {
    where.push('document LIKE ?');
    params.push(`%${String(document).trim()}%`);
  }
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  if (status) {
    where.push('status = ?');
    params.push(String(status).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM cartera_user_blocks
        ${whereSql}
        ORDER BY COALESCE(updated_at, blocked_at) DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params);
}

function logCarteraOperation(entry) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO cartera_operation_logs
         (block_id, action, document, company, actor, status, error_code, message, worker_mac, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.block_id != null ? Number(entry.block_id) : null,
      String(entry.action || '').toUpperCase(),
      String(entry.document || '').trim(),
      String(entry.company || '').trim().toUpperCase(),
      entry.actor || null,
      String(entry.status || '').toUpperCase(),
      entry.error_code || null,
      entry.message || null,
      entry.worker_mac || null,
      nowLocal()
    );
  return res.lastInsertRowid;
}

function listCarteraOperationLogs(opts = {}) {
  const db = getDb();
  const { document, company, limit = 200, offset = 0 } = opts;
  const where = [];
  const params = [];
  if (document) {
    where.push('document LIKE ?');
    params.push(`%${String(document).trim()}%`);
  }
  if (company) {
    where.push('company = ?');
    params.push(String(company).trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit, offset);
  return db
    .prepare(
      `SELECT * FROM cartera_operation_logs
        ${whereSql}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params);
}

module.exports = {
  runInTx,
  // transfer_requests
  createTransferRequest,
  createTransferAndEnqueue,
  findTransferRequestByMessageId,
  getTransferRequestById,
  updateTransferRequest,
  listTransferRequests,
  countTransferRequests,
  getStatusCounts,
  // job_queue
  enqueueJob,
  claimNextJob,
  markJobDone,
  markJobFailed,
  completeJobAndTransfer,
  failJobAndTransfer,
  // activity_logs
  insertLog,
  listActivityLogs,
  listRecentErrors,
  pruneOldActivityLogs,
  // allowed_numbers
  listAllowedNumbers,
  listAllowedNumbersMap,
  isAllowedNumber,
  countAllowedNumbers,
  addAllowedNumber,
  updateAllowedNumber,
  removeAllowedNumber,
  getNumberLabel,
  getAllowedNumber,
  normalizePhoneKey,
  // users
  createUser,
  findUserByUsername,
  findUserById,
  listUsers,
  updateUser,
  bumpUserTokenVersion,
  countUsers,
  // schedules
  createSchedule,
  getScheduleById,
  listSchedules,
  countSchedules,
  updateSchedule,
  cancelSchedule,
  listDueSchedules,
  dispatchSchedule,
  syncScheduleStatuses,
  insertScheduleAudit,
  listScheduleAudit,
  // papeleria_requests
  createPapeleriaRequest,
  findPapeleriaRequestByMessageId,
  getPapeleriaRequestById,
  updatePapeleriaRequest,
  listPapeleriaRequests,
  countPapeleriaRequests,
  recoverStaleSuperflexRequests,
  // password_reset_requests
  createPasswordResetRequest,
  findPasswordResetRequestByMessageId,
  getPasswordResetRequestById,
  updatePasswordResetRequest,
  listPasswordResetRequests,
  countPasswordResetRequests,
  // paper_inventory_alerts
  getPaperAlertState,
  listPaperAlertStates,
  upsertPaperAlertState,
  createPaperAlertLog,
  updatePaperAlertLog,
  listPaperAlertLogs,
  countPaperAlertLogs,
  listPaperAlertLogsByEvent,
  // raffle_lotteries & raffle_executions
  listRaffleLotteryConfigs,
  getRaffleLotteryConfig,
  updateRaffleLotteryConfig,
  createRaffleExecution,
  getRaffleExecutionById,
  updateRaffleExecution,
  findSuccessfulRaffleExecution,
  listRaffleExecutions,
  countRaffleExecutions,
  recoverStaleRaffleExecutions,
  // pos_resource_requests
  createPosResourceRequest,
  findPosResourceRequestByMessageId,
  updatePosResourceRequest,
  listPosResourceRequests,
  countPosResourceRequests,
  recoverStalePosResourceRequests,
  // app_settings
  getAppSetting,
  setAppSetting,
  isRaffleAutoExecutionEnabled,
  isCashClosingAutoExecutionEnabled,
  isCarteraAutoSyncEnabled,
  findRecentCarteraNotFoundLog,
  // cash_closing_executions
  createCashClosingExecution,
  getCashClosingExecutionById,
  updateCashClosingExecution,
  findSuccessfulCashClosingExecution,
  listCashClosingExecutions,
  countCashClosingExecutions,
  recoverStaleCashClosingExecutions,
  // wa_outage_notifications
  getWaLastOnlineAt,
  setWaLastOnlineAt,
  enqueueWaOutageNotification,
  listPendingWaOutageNotifications,
  markWaOutageNotificationSent,
  markWaOutageNotificationFailed,
  listWaOutageNotifications,
  // cartera_user_blocks & cartera_operation_logs
  findActiveCarteraBlock,
  findActiveCarteraBlocksByDocument,
  getCarteraBlockById,
  createCarteraBlock,
  markCarteraBlockUnblocked,
  listActiveCarteraBlocks,
  listCarteraHistory,
  logCarteraOperation,
  listCarteraOperationLogs,
};

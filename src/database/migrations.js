'use strict';

const { getDb } = require('./index');

/**
 * Esquema de la base de datos.
 *
 * Tablas:
 *  - schema_migrations : registro de migraciones aplicadas.
 *  - transfer_requests: solicitudes/traslados (auditoría e idempotencia).
 *  - job_queue        : cola de trabajos (para procesamiento asíncrono).
 *  - activity_logs    : logs estructurados de la aplicación.
 */

const MIGRATIONS = [
  {
    version: 1,
    name: 'create transfer_requests, job_queue, activity_logs',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS transfer_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL,
          phone_number TEXT NOT NULL,
          document TEXT NOT NULL,
          source_branch TEXT,
          destination_branch TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          started_at TEXT,
          completed_at TEXT,
          error_message TEXT,
          raw_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_message_id
          ON transfer_requests (message_id);
        CREATE INDEX IF NOT EXISTS idx_transfer_document
          ON transfer_requests (document);
        CREATE INDEX IF NOT EXISTS idx_transfer_status
          ON transfer_requests (status);
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS job_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id INTEGER NOT NULL,
          document TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | PROCESSING | DONE | FAILED
          attempts INTEGER NOT NULL DEFAULT 0,
          lock_owner TEXT,
          lease_until TEXT,
          error TEXT,
          priority INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          started_at TEXT,
          completed_at TEXT,
          FOREIGN KEY (request_id) REFERENCES transfer_requests(id)
        );
        CREATE INDEX IF NOT EXISTS idx_job_status ON job_queue (status);
        CREATE INDEX IF NOT EXISTS idx_job_document ON job_queue (document);
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS activity_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          level TEXT NOT NULL,
          component TEXT,
          message TEXT NOT NULL,
          meta TEXT,
          request_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_activity_request ON activity_logs (request_id);
        CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs (created_at);
      `);
    },
  },
  {
    version: 2,
    name: 'create allowed_numbers',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS allowed_numbers (
          phone_number TEXT PRIMARY KEY,
          label TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);

      // Migra los números heredados de ALLOWED_PHONE_NUMBERS (.env) para no
      // perder acceso al activar la restricción por primera vez.
      const legacyNumbers = String(process.env.ALLOWED_PHONE_NUMBERS || '')
        .split(',')
        .map((s) => s.replace(/[^0-9]/g, ''))
        .map((digits) => (digits.length > 10 ? digits.slice(-10) : digits))
        .filter(Boolean);
      const insert = db.prepare(
        `INSERT OR IGNORE INTO allowed_numbers (phone_number) VALUES (?)`
      );
      for (const phone of legacyNumbers) insert.run(phone);
    },
  },
  {
    version: 3,
    name: 'create users, schedules, schedule_audit; extend transfer_requests',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'scheduler',
          display_name TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username
          ON users (username);
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          document TEXT NOT NULL,
          destination_branch TEXT NOT NULL,
          scheduled_date TEXT NOT NULL,          -- YYYY-MM-DD (America/Bogota)
          scheduled_time TEXT NOT NULL,          -- HH:MM (America/Bogota)
          scheduled_at_utc TEXT NOT NULL,        -- instante absoluto en UTC
          timezone TEXT NOT NULL DEFAULT 'America/Bogota',
          status TEXT NOT NULL DEFAULT 'SCHEDULED',
          created_by_user_id INTEGER,
          created_by_username TEXT NOT NULL,
          request_id INTEGER,
          job_id INTEGER,
          late INTEGER NOT NULL DEFAULT 0,
          dispatched_at TEXT,
          executed_at TEXT,
          result_message TEXT,
          error_message TEXT,
          cancelled_at TEXT,
          cancelled_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT,
          FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (request_id) REFERENCES transfer_requests(id)
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_status ON schedules (status);
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules (scheduled_at_utc);
        CREATE INDEX IF NOT EXISTS idx_schedules_user ON schedules (created_by_user_id);
        CREATE INDEX IF NOT EXISTS idx_schedules_document ON schedules (document);
        -- Evita duplicados: no puede haber dos programaciones vivas (no
        -- canceladas ni fallidas) para el mismo documento+sucursal+instante.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_unique_active
          ON schedules (document, destination_branch, scheduled_at_utc)
          WHERE status IN ('SCHEDULED','QUEUED','PROCESSING','SUCCESS');
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS schedule_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          schedule_id INTEGER NOT NULL,
          action TEXT NOT NULL,
          actor_username TEXT,
          actor_user_id INTEGER,
          details TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_schedule_audit_schedule
          ON schedule_audit (schedule_id);
      `);

      // Origen/usuario responsable de cada traslado (WhatsApp vs panel).
      // ALTER TABLE ADD COLUMN con DEFAULT es seguro sobre datos existentes.
      db.exec(`
        ALTER TABLE transfer_requests ADD COLUMN origin TEXT NOT NULL DEFAULT 'whatsapp';
      `);
      db.exec(`
        ALTER TABLE transfer_requests ADD COLUMN created_by_username TEXT;
      `);
      db.exec(`
        ALTER TABLE transfer_requests ADD COLUMN schedule_id INTEGER;
      `);
    },
  },
  {
    version: 4,
    name: 'create papeleria_requests',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS papeleria_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL,
          phone_number TEXT NOT NULL,
          contact_label TEXT,
          company TEXT,
          document TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING',
          unit_detected TEXT,
          quantity_assigned INTEGER,
          serie_alf TEXT,
          numero_inicial TEXT,
          numero_final TEXT,
          worker_mac TEXT,
          started_at TEXT,
          completed_at TEXT,
          error_code TEXT,
          error_message TEXT,
          raw_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_papeleria_message_id
          ON papeleria_requests (message_id);
        CREATE INDEX IF NOT EXISTS idx_papeleria_company
          ON papeleria_requests (company);
        CREATE INDEX IF NOT EXISTS idx_papeleria_status
          ON papeleria_requests (status);
        CREATE INDEX IF NOT EXISTS idx_papeleria_document
          ON papeleria_requests (document);
      `);
    },
  },
  {
    version: 5,
    name: 'create password_reset_requests',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS password_reset_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL,
          phone_number TEXT NOT NULL,
          contact_label TEXT,
          company TEXT,
          document TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING',
          worker_mac TEXT,
          confirmation_message TEXT,
          started_at TEXT,
          completed_at TEXT,
          error_code TEXT,
          error_message TEXT,
          raw_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_password_reset_message_id
          ON password_reset_requests (message_id);
        CREATE INDEX IF NOT EXISTS idx_password_reset_company
          ON password_reset_requests (company);
        CREATE INDEX IF NOT EXISTS idx_password_reset_status
          ON password_reset_requests (status);
        CREATE INDEX IF NOT EXISTS idx_password_reset_document
          ON password_reset_requests (document);
      `);
    },
  },
  {
    version: 6,
    name: 'create paper_inventory_alert_state and paper_inventory_alert_logs',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS paper_inventory_alert_state (
          company TEXT PRIMARY KEY,
          last_available_rolls INTEGER,
          low_alert_sent INTEGER NOT NULL DEFAULT 0,
          exhausted_alert_sent INTEGER NOT NULL DEFAULT 0,
          low_alert_sent_at TEXT,
          exhausted_alert_sent_at TEXT,
          last_checked_at TEXT,
          updated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS paper_inventory_alert_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alert_event_id TEXT NOT NULL,
          company TEXT NOT NULL,
          alert_type TEXT NOT NULL,
          available_rolls INTEGER NOT NULL,
          recipient_phone TEXT NOT NULL,
          recipient_order INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 0,
          message_text TEXT,
          error_message TEXT,
          sent_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_paper_alert_logs_company
          ON paper_inventory_alert_logs (company, created_at);
        CREATE INDEX IF NOT EXISTS idx_paper_alert_logs_event
          ON paper_inventory_alert_logs (alert_event_id);
        CREATE INDEX IF NOT EXISTS idx_paper_alert_logs_status
          ON paper_inventory_alert_logs (status);
      `);
    },
  },
  {
    version: 7,
    name: 'add users.token_version and performance/integrity indexes',
    up(db) {
      const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
      if (!userCols.includes('token_version')) {
        db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
      }

      try {
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_job_request_id ON job_queue (request_id);');
      } catch (_) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_job_request_id ON job_queue (request_id);');
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_job_status_lease
          ON job_queue (status, lease_until);
        CREATE INDEX IF NOT EXISTS idx_job_doc_status_id
          ON job_queue (document, status, id);
        CREATE INDEX IF NOT EXISTS idx_transfer_created_at
          ON transfer_requests (created_at);
        CREATE INDEX IF NOT EXISTS idx_transfer_schedule_id
          ON transfer_requests (schedule_id);
        CREATE INDEX IF NOT EXISTS idx_schedules_status_utc
          ON schedules (status, scheduled_at_utc);
        CREATE INDEX IF NOT EXISTS idx_schedules_status_req
          ON schedules (status, request_id);
        CREATE INDEX IF NOT EXISTS idx_papeleria_created_at
          ON papeleria_requests (created_at);
        CREATE INDEX IF NOT EXISTS idx_password_reset_created_at
          ON password_reset_requests (created_at);
        CREATE INDEX IF NOT EXISTS idx_activity_level_created
          ON activity_logs (level, created_at);
      `);
    },
  },
  {
    version: 8,
    name: 'create raffle_lottery_config and raffle_executions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS raffle_lottery_config (
          day_key TEXT PRIMARY KEY,
          day_label TEXT NOT NULL,
          sort_order INTEGER NOT NULL,
          lottery_code INTEGER NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          updated_by TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        INSERT OR IGNORE INTO raffle_lottery_config
          (day_key, day_label, sort_order, lottery_code, active)
        VALUES
          ('LUNES', 'Lunes', 1, 11, 1),
          ('MARTES', 'Martes', 2, 14, 1),
          ('MIERCOLES', 'Miércoles', 3, 18, 1),
          ('JUEVES', 'Jueves', 4, 22, 1),
          ('VIERNES', 'Viernes', 5, 29, 1),
          ('SABADO', 'Sábado', 6, 27, 1),
          ('DOMINGO', 'Domingo', 7, 63, 1),
          ('FESTIVO', 'Festivos', 8, 63, 1);

        CREATE TABLE IF NOT EXISTS raffle_executions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          execution_date TEXT NOT NULL,
          company TEXT NOT NULL,
          raffle_name TEXT NOT NULL,
          short_name TEXT NOT NULL,
          day_of_week TEXT NOT NULL,
          is_holiday INTEGER NOT NULL DEFAULT 0,
          holiday_name TEXT,
          expected_lottery_code INTEGER NOT NULL,
          selected_lottery_code TEXT,
          selected_lottery_name TEXT,
          lottery_selection_status TEXT NOT NULL DEFAULT 'PENDING',
          creation_status TEXT NOT NULL DEFAULT 'PENDING',
          configuration_status TEXT NOT NULL DEFAULT 'PENDING',
          approval_status TEXT NOT NULL DEFAULT 'PENDING',
          overall_status TEXT NOT NULL DEFAULT 'PROCESSING',
          failed_stage TEXT,
          superflex_message TEXT,
          error_message TEXT,
          superflex_raffle_id TEXT,
          triggered_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_raffle_exec_date_company
          ON raffle_executions (execution_date, company);
        CREATE INDEX IF NOT EXISTS idx_raffle_exec_status
          ON raffle_executions (overall_status, execution_date);
        CREATE INDEX IF NOT EXISTS idx_raffle_exec_created_at
          ON raffle_executions (created_at);
      `);
    },
  },
  {
    version: 9,
    name: 'create_pos_resource_requests',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pos_resource_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL UNIQUE,
          phone_number TEXT NOT NULL,
          contact_label TEXT,
          company TEXT,
          operation TEXT,
          pos_id TEXT,
          component_name TEXT NOT NULL DEFAULT 'MF-URL-PRINCIPAL',
          previous_url TEXT,
          new_url TEXT,
          first_save_status TEXT,
          confirm_save_status TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING',
          already_configured INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          error_message TEXT,
          raw_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_pos_res_status_created
          ON pos_resource_requests (status, created_at);
        CREATE INDEX IF NOT EXISTS idx_pos_res_company_pos
          ON pos_resource_requests (company, pos_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_pos_res_phone
          ON pos_resource_requests (phone_number, created_at);
      `);
    },
  },
  {
    version: 10,
    name: 'create_app_settings',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_by TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
    },
  },
  {
    version: 11,
    name: 'create_cash_closing_executions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cash_closing_executions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          execution_date TEXT NOT NULL,
          close_date TEXT NOT NULL,
          open_date TEXT NOT NULL,
          started_at TEXT NOT NULL,
          completed_at TEXT,
          close_multired_status TEXT NOT NULL DEFAULT 'PENDING',
          close_servired_status TEXT NOT NULL DEFAULT 'PENDING',
          close_daily_period_status TEXT NOT NULL DEFAULT 'PENDING',
          close_zone_periods_status TEXT NOT NULL DEFAULT 'PENDING',
          open_daily_period_status TEXT NOT NULL DEFAULT 'PENDING',
          open_servired_status TEXT NOT NULL DEFAULT 'PENDING',
          open_multired_status TEXT NOT NULL DEFAULT 'PENDING',
          final_validation_status TEXT NOT NULL DEFAULT 'PENDING',
          screenshot_path TEXT,
          email_status TEXT NOT NULL DEFAULT 'PENDING',
          email_recipients_count INTEGER NOT NULL DEFAULT 0,
          email_sent_at TEXT,
          email_error TEXT,
          overall_status TEXT NOT NULL DEFAULT 'PROCESSING',
          failed_stage TEXT,
          error_message TEXT,
          triggered_by TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_cash_closing_exec_date
          ON cash_closing_executions (execution_date);
        CREATE INDEX IF NOT EXISTS idx_cash_closing_exec_status
          ON cash_closing_executions (overall_status, execution_date);
        CREATE INDEX IF NOT EXISTS idx_cash_closing_created_at
          ON cash_closing_executions (created_at);
      `);
    },
  },
  {
    version: 12,
    name: 'create_wa_outage_notifications',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wa_outage_notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          outage_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          phone_number TEXT,
          last_unattended_msg_id TEXT,
          last_unattended_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          sent_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT,
          UNIQUE(outage_id, chat_id)
        );

        CREATE INDEX IF NOT EXISTS idx_wa_outage_status
          ON wa_outage_notifications (status, attempts);
        CREATE INDEX IF NOT EXISTS idx_wa_outage_chat_msg
          ON wa_outage_notifications (chat_id, last_unattended_msg_id);
      `);
    },
  },
  {
    version: 13,
    name: 'create_cartera_user_blocks_and_logs',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS cartera_user_blocks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          document TEXT NOT NULL,
          company TEXT NOT NULL,
          user_full_name TEXT,
          status TEXT NOT NULL DEFAULT 'BLOCKED',
          blocked_by TEXT NOT NULL,
          blocked_at TEXT NOT NULL DEFAULT (datetime('now')),
          unblocked_by TEXT,
          unblocked_at TEXT,
          block_worker_mac TEXT,
          unblock_worker_mac TEXT,
          block_message TEXT,
          unblock_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_cartera_active_doc_company
          ON cartera_user_blocks (document, company)
          WHERE status = 'BLOCKED';
        CREATE INDEX IF NOT EXISTS idx_cartera_status_company_date
          ON cartera_user_blocks (status, company, blocked_at);
        CREATE INDEX IF NOT EXISTS idx_cartera_doc_company_created
          ON cartera_user_blocks (document, company, created_at);

        CREATE TABLE IF NOT EXISTS cartera_operation_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          block_id INTEGER,
          action TEXT NOT NULL,
          document TEXT NOT NULL,
          company TEXT NOT NULL,
          actor TEXT,
          status TEXT NOT NULL,
          error_code TEXT,
          message TEXT,
          worker_mac TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_cartera_logs_doc_company
          ON cartera_operation_logs (document, company, created_at);
        CREATE INDEX IF NOT EXISTS idx_cartera_logs_block_id
          ON cartera_operation_logs (block_id);
      `);
    },
  },
];

/**
 * Aplica las migraciones pendientes de forma atómica e idempotente.
 */
function migrate() {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  let count = 0;
  for (const m of MIGRATIONS) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const already = db
        .prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
        .get(m.version);
      if (already) {
        db.exec('COMMIT');
        continue;
      }
      m.up(db);
      db.prepare(
        'INSERT INTO schema_migrations (version, name) VALUES (?, ?)'
      ).run(m.version, m.name);
      db.exec('COMMIT');
      count += 1;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch (_) {
        /* ignore */
      }
      throw err;
    }
  }
  return { applied: count, total: MIGRATIONS.length };
}

module.exports = { migrate, MIGRATIONS };

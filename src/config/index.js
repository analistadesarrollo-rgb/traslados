'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

// Cargar variables de entorno desde .env (si existe)
require('dotenv').config();

function intEnv(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number.parseInt(v, 10);
  return Number.isNaN(n) ? def : n;
}

function boolEnv(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function strList(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const root = path.resolve(__dirname, '..', '..');

/**
 * Configuración central de la aplicación.
 * Toda la configuración se lee desde variables de entorno / .env.
 * Nunca se almacenan credenciales en el código fuente.
 */
const config = {
  root,
  env: process.env.NODE_ENV || 'development',
  port: intEnv('PORT', 3000),

  webSystem: {
    url: process.env.WEB_SYSTEM_URL || '',
    user: process.env.WEB_SYSTEM_USER || '',
    password: process.env.WEB_SYSTEM_PASSWORD || '',
    // El sistema web rota la contraseña entre valores conocidos. Si la
    // principal falla, se prueban estas alternativas en orden. Se pueden
    // sobrescribir con WEB_SYSTEM_PASSWORDS=pass1,pass2.
    fallbackPasswords: strList('WEB_SYSTEM_PASSWORDS', ['123456', '654321']),
  },

  database: {
    file: process.env.DB_FILE === ':memory:' ? ':memory:' : path.resolve(root, process.env.DB_FILE || './data/transfer-bot.sqlite'),
  },

  whatsapp: {
    sessionDir: path.resolve(root, process.env.WA_SESSION_DIR || './data/wa-session'),
    mediaDir: path.resolve(root, process.env.WA_MEDIA_DIR || './data/media'),
    qrTimeoutMs: intEnv('WA_QR_TIMEOUT_MS', 120000),
    allowedPhoneNumbers: strList('ALLOWED_PHONE_NUMBERS', []),
    browserPath: process.env.WA_BROWSER_PATH || '',
    outageRecovery: {
      enabled: boolEnv('WA_OUTAGE_RECOVERY_ENABLED', true),
      minDowntimeMs: intEnv('WA_OUTAGE_MIN_DOWNTIME_MS', 60 * 1000),
      maxLookbackMs: intEnv('WA_OUTAGE_MAX_LOOKBACK_MS', 24 * 60 * 60 * 1000),
      syncDelayMs: intEnv('WA_OUTAGE_SYNC_DELAY_MS', 12 * 1000),
      sendDelayMs: intEnv('WA_OUTAGE_SEND_DELAY_MS', 2500),
      heartbeatIntervalMs: intEnv('WA_OUTAGE_HEARTBEAT_MS', 30 * 1000),
      maxAttempts: intEnv('WA_OUTAGE_MAX_ATTEMPTS', 3),
      message:
        process.env.WA_OUTAGE_RECOVERY_MESSAGE ||
        '¡Hola! Te ofrecemos disculpas por los inconvenientes presentados. Queremos informarte que nuestro servicio de atención por WhatsApp ya se encuentra disponible nuevamente. Gracias por tu comprensión.',
    },
  },

  automation: {
    headless: boolEnv('AUTOMATION_HEADLESS', true),
    chromePath:
      process.env.CHROME_PATH ||
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
    timeoutMs: intEnv('AUTOMATION_TIMEOUT_MS', 30000),
  },

  queue: {
    concurrency: intEnv('WORKER_CONCURRENCY', 1),
    pollIntervalMs: intEnv('QUEUE_POLL_INTERVAL_MS', 2000),
    jobLeaseMs: intEnv('JOB_LEASE_MS', 300000),
  },

  admin: {
    user: process.env.ADMIN_USER || 'admin',
    password: process.env.ADMIN_PASSWORD || '',
    sessionSecret: process.env.SESSION_SECRET || '',
  },

  scheduler: {
    enabled: boolEnv('SCHEDULER_ENABLED', true),
    pollIntervalMs: intEnv('SCHEDULER_POLL_INTERVAL_MS', 30000),
    batchSize: intEnv('SCHEDULER_BATCH_SIZE', 50),
    // Una ejecución se marca "retrasada" si se despacha más de este tiempo
    // después de la hora programada (reinicios, caídas, etc.).
    lateThresholdMs: intEnv('SCHEDULER_LATE_THRESHOLD_MS', 90000),
  },

  timezone: process.env.APP_TIMEZONE || 'America/Bogota',

  superflex: {
    url:
      process.env.SUPERFLEX_URL ||
      'https://prod-superflex-admin.codesa.com.co/sf-admin-web-home/login',
    securityUrl:
      process.env.SUPERFLEX_SECURITY_URL ||
      'https://prod-superflex-security.codesa.com.co/sf-admin-web-security/login',
    requestTimeoutMs: intEnv('SUPERFLEX_REQUEST_TIMEOUT_MS', 180000),
    internalToken:
      process.env.SUPERFLEX_INTERNAL_TOKEN ||
      (process.env.ADMIN_PASSWORD
        ? crypto
            .createHash('sha256')
            .update(`sf-internal:${process.env.ADMIN_PASSWORD}`)
            .digest('hex')
        : ''),
    assignQuantity: intEnv('SUPERFLEX_ASSIGN_QUANTITY', 5),
    trayPort: intEnv('SUPERFLEX_TRAY_PORT', 9494),
    trayHttps: boolEnv('SUPERFLEX_TRAY_HTTPS', false),
    paperAlerts: {
      enabled: boolEnv('PAPER_ALERTS_ENABLED', true),
      monitorEnabled: boolEnv('PAPER_ALERT_MONITOR_ENABLED', true),
      pollIntervalMs: intEnv('PAPER_ALERT_MONITOR_POLL_MS', intEnv('PAPER_ALERT_POLL_INTERVAL_MS', 30 * 60 * 1000)),
      initialDelayMs: intEnv('PAPER_ALERT_INITIAL_DELAY_MS', 60 * 1000),
      recipients: strList('PAPER_ALERT_RECIPIENTS', [
        '3174420518',
        '3183663283',
        '3102422464',
      ]),
      countryCode: process.env.PAPER_ALERT_COUNTRY_CODE || '57',
      lowThresholdRolls: intEnv('PAPER_ALERT_LOW_THRESHOLD', 20),
      confirmDelayMs: intEnv('PAPER_ALERT_CONFIRM_DELAY_MS', 5000),
      sendDelayMs: intEnv('PAPER_ALERT_SEND_DELAY_MS', 5000),
      maxRetries: intEnv('PAPER_ALERT_MAX_RETRIES', 3),
      retryDelayMs: intEnv('PAPER_ALERT_RETRY_DELAY_MS', 10000),
      ticketsPerRoll: intEnv('SUPERFLEX_TICKETS_PER_ROLL', 500),
      rollsPerBox: intEnv('SUPERFLEX_ROLLS_PER_BOX', 200),
    },
    companies: {
      SERVIRED: {
        url: process.env.SUPERFLEX_SERVIRED_URL || 'http://superflex-servired:3001',
      },
      MULTIRED: {
        url: process.env.SUPERFLEX_MULTIRED_URL || 'http://superflex-multired:3002',
      },
    },
    worker: {
      company: String(process.env.SUPERFLEX_COMPANY || '').trim().toUpperCase(),
      port: intEnv('SUPERFLEX_WORKER_PORT', 3001),
      user: process.env.SUPERFLEX_USER || '',
      password: process.env.SUPERFLEX_PASSWORD || '',
      profileDir: path.resolve(
        root,
        process.env.SUPERFLEX_PROFILE_DIR || './data/superflex-session'
      ),
      headless: boolEnv('SUPERFLEX_HEADLESS', true),
      timeoutMs: intEnv('SUPERFLEX_TIMEOUT_MS', 30000),
    },
  },

  raffles: {
    schedulerEnabled: boolEnv('RAFFLE_SCHEDULER_ENABLED', true),
    schedulerTime: process.env.RAFFLE_SCHEDULER_TIME || '05:00',
    schedulerPollMs: intEnv('RAFFLE_SCHEDULER_POLL_MS', 60 * 1000),
    minAllowedDate: process.env.RAFFLE_MIN_ALLOWED_DATE || '2026-12-10',
  },

  cashClosing: {
    url:
      process.env.CASH_CLOSING_BNET_URL ||
      'http://172.19.12.251:7089/BusinessNET-WEB/XHTML/general/login.xhtml',
    user: process.env.CASH_CLOSING_BNET_USER || '',
    password: process.env.CASH_CLOSING_BNET_PASSWORD || '',
    schedulerEnabled: boolEnv('CASH_CLOSING_SCHEDULER_ENABLED', true),
    schedulerTime: process.env.CASH_CLOSING_SCHEDULER_TIME || '06:30',
    schedulerPollMs: intEnv('CASH_CLOSING_SCHEDULER_POLL_MS', 60 * 1000),
    retryCooldownMs: intEnv('CASH_CLOSING_RETRY_COOLDOWN_MS', 3 * 60 * 1000),
    timeoutMs: intEnv('CASH_CLOSING_TIMEOUT_MS', 45000),
    screenshotsDir: path.resolve(
      root,
      process.env.CASH_CLOSING_SCREENSHOTS_DIR || './screenshots/cash-closing'
    ),
    appsScriptUrl: process.env.CASH_CLOSING_APPS_SCRIPT_URL || '',
    appsScriptToken: process.env.CASH_CLOSING_APPS_SCRIPT_TOKEN || '',
    emailRecipients: strList('CASH_CLOSING_EMAIL_TO', [
      'coordinadoressoporte@grupomultired.com.co',
      'tesoreria@grupomultired.com.co',
      'AUXILIARCONTABLE@gruposervired.com.co',
      'directortecnologia@gruposervired.com.co',
      'coordinadorcontable@grupomultired.com.co',
      'financiero@gruposervired.com.co',
      'auxiliarcontable@grupomultired.com.co',
      'tesoreria@gruposervired.com.co',
      'auxiliarcartera@grupomultired.com.co',
      'asistentecontabilidad2@gruposervired.com.co',
      'auxopcontableyumbo@gmail.com',
      'auxiliarcartera@gruposervired.com.co',
      'auxiliarcontable1@gruposervired.com.co',
      'auxiliarauditoria@gruposervired.com.co',
      'auditoria@gruposervired.com.co',
      'asistentecontabilidad@grupomultired.com.co',
      'coordinadorcontable@gruposervired.com.co',
    ]),
    whatsappNotifyPhones: strList('CASH_CLOSING_WHATSAPP_TO', [
      '573174420518',
      '573183663283',
    ]),
    zones: {
      MULTIRED: { code: '39627', name: 'MULTIRED' },
      SERVIRED: { code: '39628', name: 'SERVIRED' },
    },
  },

  carteraOracle: {
    enabled: boolEnv('CARTERA_ORACLE_SYNC_ENABLED', true),
    host: process.env.CARTERA_ORACLE_HOST || '10.167.27.90',
    port: intEnv('CARTERA_ORACLE_PORT', 1521),
    sid: process.env.CARTERA_ORACLE_SID || 'BDMM028',
    connectString: process.env.CARTERA_ORACLE_CONNECT_STRING || '',
    user: process.env.CARTERA_ORACLE_USER || '',
    password: process.env.CARTERA_ORACLE_PASSWORD || '',
    loginRegistro: process.env.CARTERA_ORACLE_LOGIN_REGISTRO || 'CP31539438',
    libDir: process.env.ORACLE_CLIENT_LIB_DIR || '/opt/oracle/instantclient_19_23',
    pollIntervalMs: intEnv('CARTERA_ORACLE_SYNC_INTERVAL_MS', 5 * 60 * 1000),
    maxActionsPerRun: intEnv('CARTERA_ORACLE_MAX_ACTIONS_PER_RUN', 15),
    notFoundCooldownMs: intEnv('CARTERA_ORACLE_NOT_FOUND_COOLDOWN_MS', 6 * 60 * 60 * 1000),
  },

  logging: {
    level: process.env.LOG_LEVEL || 'info',
    dir: path.resolve(root, process.env.LOG_DIR || './logs'),
  },
};

module.exports = config;

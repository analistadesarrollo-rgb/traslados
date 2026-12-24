'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./config');
const auth = require('./auth');
const repo = require('./database/repository');
const { apiRouter } = require('./routes/api');
const {
  renderDashboard,
  renderHistory,
  renderDetail,
  renderNumbers,
  renderLogin,
  renderUsers,
  renderSchedules,
  renderScheduleNew,
  renderSuperflex,
  renderRaffleLotteries,
  renderCashClosing,
  renderCartera,
} = require('./views');

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 20;

function createRateLimiter() {
  const attempts = new Map();
  return {
    check(key) {
      if (config.env === 'test' || process.env.NODE_ENV === 'test') return true;
      const now = Date.now();
      const entry = attempts.get(key);
      if (!entry || entry.resetAt <= now) return true;
      return entry.count < LOGIN_MAX_ATTEMPTS;
    },
    recordFailure(key) {
      if (config.env === 'test' || process.env.NODE_ENV === 'test') return;
      const now = Date.now();
      let entry = attempts.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
        attempts.set(key, entry);
      }
      entry.count += 1;
      if (attempts.size > 2000) {
        for (const [k, v] of attempts.entries()) {
          if (v.resetAt <= now) attempts.delete(k);
        }
      }
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

function parseCookies(rawHeader) {
  const cookies = Object.create(null);
  const raw = String(rawHeader || '');
  if (!raw) return cookies;
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    const val = pair.slice(idx + 1);
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function isSameOriginHeader(headerVal, expectedHost) {
  if (!headerVal || !expectedHost) return true;
  try {
    const u = new URL(headerVal);
    return u.host.toLowerCase() === String(expectedHost).toLowerCase();
  } catch (_) {
    return false;
  }
}

function checkSession(req, res, next) {
  const token = req.cookies[auth.SESSION_COOKIE];
  if (token) {
    const payload = auth.verifySessionToken(token);
    const user = payload ? auth.resolveSessionUser(payload) : null;
    if (user) {
      req.auth = user;
      req.authenticatedUser = user.username;
      return next();
    }
  }
  if (req.path === '/login' || req.originalUrl === '/api/health') return next();
  // La API decide entre Basic Auth y 401 en requireAuth.
  if (req.path.startsWith('/api/')) return next();
  return res.redirect('/login');
}

function requirePageRole(role) {
  return (req, res, next) => {
    if (!req.auth) return res.redirect('/login');
    if (req.auth.role !== role && req.auth.role !== 'admin') {
      return res.status(403).send('No autorizado');
    }
    return next();
  };
}

function createApp() {
  const app = express();
  const loginLimiter = createRateLimiter();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Cabeceras básicas de seguridad HTTP
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  // Cookie parser seguro (inmune a URIError y prototype pollution)
  app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    next();
  });

  // Login routes (antes del middleware de auth)
  app.get('/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderLogin());
  });

  app.post(
    '/login',
    express.urlencoded({ extended: false, limit: '16kb' }),
    async (req, res) => {
      const ipKey = `login:${req.ip || 'unknown'}`;
      if (!loginLimiter.check(ipKey)) {
        return res
          .status(429)
          .send(renderLogin('Demasiados intentos fallidos. Intente en unos minutos.'));
      }
      const { username, password } = req.body || {};
      const user = await auth.authenticateAsync(username, password);
      if (user) {
        loginLimiter.reset(ipKey);
        const token = auth.createSessionToken(user);
        const maxAge = Math.floor(auth.SESSION_TTL_MS / 1000);
        const secureAttr = req.secure ? '; Secure' : '';
        res.setHeader(
          'Set-Cookie',
          `${auth.SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureAttr}`
        );
        const homeByRole =
          user.role === 'admin'
            ? '/'
            : user.role === 'cartera'
              ? '/cartera'
              : '/schedules';
        return res.redirect(homeByRole);
      }
      loginLimiter.recordFailure(ipKey);
      return res.status(401).send(renderLogin('Usuario o contraseña incorrectos'));
    }
  );

  function handleLogout(req, res) {
    const token = req.cookies[auth.SESSION_COOKIE];
    if (token && typeof auth.revokeSessionToken === 'function') {
      auth.revokeSessionToken(token);
    }
    const payload = token ? auth.verifySessionToken(token) : null;
    if (payload && payload.id && typeof repo.bumpUserTokenVersion === 'function') {
      try {
        repo.bumpUserTokenVersion(payload.id);
      } catch (_) {
        /* best-effort */
      }
    }
    const secureAttr = req.secure ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${auth.SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureAttr}`
    );
    res.redirect('/login');
  }

  app.get('/logout', handleLogout);
  app.post('/logout', handleLogout);

  // Auth middleware para el resto
  app.use(checkSession);

  // Defensa CSRF básica en mutaciones API: si el navegador envía Origin/Referer, debe coincidir con Host.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      res.setHeader('Cache-Control', 'no-store');
      return next();
    }
    res.setHeader('Cache-Control', 'no-store');
    const host = req.get('x-forwarded-host') || req.get('host');
    const origin = req.get('origin');
    const referer = req.get('referer');
    if (origin && !isSameOriginHeader(origin, host)) {
      return res.status(403).json({ error: 'Origen no autorizado (CSRF).' });
    }
    if (!origin && referer && !isSameOriginHeader(referer, host)) {
      return res.status(403).json({ error: 'Referer no autorizado (CSRF).' });
    }
    return next();
  });

  // API
  app.use('/api', apiRouter);

  // Panel administrativo (server-side render)
  app.get('/', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderDashboard(req.auth));
  });
  app.get('/dashboard', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderDashboard(req.auth));
  });
  app.get('/history', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderHistory(req.auth));
  });
  app.get('/history/:id', requirePageRole('admin'), (req, res) => {
    if (!/^\d+$/.test(String(req.params.id || ''))) {
      return res.status(400).send('ID inválido');
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.send(renderDetail(req.params.id, req.auth));
  });
  app.get('/numbers', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderNumbers(req.auth));
  });
  app.get('/users', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderUsers(req.auth));
  });
  app.get('/superflex', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderSuperflex(req.auth));
  });
  app.get('/rifas-loterias', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderRaffleLotteries(req.auth));
  });
  app.get('/cierre-cajas', requirePageRole('admin'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderCashClosing(req.auth));
  });

  // Módulo CARTERA — Sincronización automática Oracle BNET (cartera y admin)
  app.get('/cartera', requirePageRole('cartera'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderCartera(req.auth));
  });

  // Programación de traslados (admin y scheduler)
  app.get('/schedules/new', requirePageRole('scheduler'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderScheduleNew(req.auth));
  });
  app.get('/schedules', requirePageRole('scheduler'), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderSchedules(req.auth));
  });

  // Estática
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // 404
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'No encontrado' });
    }
    return res.status(404).send('No encontrado');
  });

  // Manejador centralizado de errores (Express 5)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (req.path && req.path.startsWith('/api/')) {
      const status = err && Number.isInteger(err.status) ? err.status : 500;
      return res.status(status).json({ error: status === 400 ? 'Solicitud inválida' : 'Error interno' });
    }
    return res.status(500).send('Error interno del servidor');
  });

  return app;
}

function startServer() {
  const app = createApp();
  return new Promise((resolve, reject) => {
    const server = app.listen(config.port, () => {
      console.log(`[admin] Panel administrativo en http://localhost:${config.port}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

module.exports = { createApp, startServer, parseCookies };

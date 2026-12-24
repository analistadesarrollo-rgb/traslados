'use strict';

const express = require('express');
const auth = require('../auth');
const controller = require('../controllers/dashboardController');
const usersController = require('../controllers/usersController');
const schedulesController = require('../controllers/schedulesController');
const superflexController = require('../controllers/superflexController');
const rafflesController = require('../controllers/rafflesController');
const cashClosingController = require('../controllers/cashClosingController');
const carteraController = require('../controllers/carteraController');
const repo = require('../database/repository');

/**
 * Rutas de la API del panel.
 * - Sesión por cookie (login del panel) resuelta en app.checkSession.
 * - Basic Auth como alternativa para clientes API (admin de .env o usuarios).
 */

async function requireAuth(req, res, next) {
  // 1. Cookie de sesión (login via formulario)
  if (req.auth) return next();

  // 2. Basic Auth (API clients)
  const header = req.headers.authorization || '';
  const b64 = header.startsWith('Basic ') ? header.slice(6) : '';
  if (b64) {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx >= 0) {
      const user = await auth.authenticateAsync(
        decoded.slice(0, idx),
        decoded.slice(idx + 1)
      );
      if (user) {
        req.auth = user;
        req.authenticatedUser = user.username;
        return next();
      }
    }
  }

  res.set('WWW-Authenticate', 'Basic realm="admin"');
  return res.status(401).json({ error: 'Autenticación requerida' });
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'Autenticación requerida' });
    }
    if (req.auth.role !== role && req.auth.role !== 'admin') {
      return res.status(403).json({ error: 'No tiene permisos para esta operación.' });
    }
    return next();
  };
}

const router = express.Router();

// Sesión / identidad
router.get('/me', requireAuth, (req, res) => res.json({ user: req.auth }));

// Panel administrativo (solo admin)
router.get('/dashboard', requireAuth, requireRole('admin'), controller.dashboard);
router.get('/history', requireAuth, requireRole('admin'), controller.history);
router.get('/history/:id', requireAuth, requireRole('admin'), controller.historyDetail);
router.get('/qr', requireAuth, requireRole('admin'), controller.qr);
router.get('/allowed-numbers', requireAuth, requireRole('admin'), controller.listAllowedNumbers);
router.post('/allowed-numbers', requireAuth, requireRole('admin'), controller.addAllowedNumber);
router.patch('/allowed-numbers/:phone', requireAuth, requireRole('admin'), controller.updateAllowedNumber);
router.delete('/allowed-numbers/:phone', requireAuth, requireRole('admin'), controller.removeAllowedNumber);
router.get('/allowed-numbers/debug', requireAuth, requireRole('admin'), (req, res) => {
  const items = repo.listAllowedNumbers().map(n => ({
    ...n,
    normalizedKey: repo.normalizePhoneKey(n.phone_number),
  }));
  res.json({ items });
});

// Usuarios (solo admin)
router.get('/users', requireAuth, requireRole('admin'), usersController.listUsers);
router.post('/users', requireAuth, requireRole('admin'), usersController.createUser);
router.patch('/users/:id', requireAuth, requireRole('admin'), usersController.updateUser);

// SuperFlex / Papelería / Reinicio de contraseñas (solo admin)
router.get('/superflex/macs', requireAuth, requireRole('admin'), superflexController.listMacs);
router.get('/papeleria', requireAuth, requireRole('admin'), superflexController.listHistory);
router.get('/password-resets', requireAuth, requireRole('admin'), superflexController.listPasswordResetHistory);
router.get('/paper-alerts', requireAuth, requireRole('admin'), superflexController.listPaperAlerts);
router.get('/pos-resources', requireAuth, requireRole('admin'), superflexController.listPosResources);

// Loterías, Rifas y Tómbolas (solo admin)
router.get('/raffles/lotteries', requireAuth, requireRole('admin'), rafflesController.listLotteries);
router.put('/raffles/lotteries/:dayKey', requireAuth, requireRole('admin'), rafflesController.updateLottery);
router.get('/raffles/settings', requireAuth, requireRole('admin'), rafflesController.getSettings);
router.put('/raffles/settings', requireAuth, requireRole('admin'), rafflesController.updateSettings);
router.get('/raffles/executions', requireAuth, requireRole('admin'), rafflesController.listExecutions);
router.post('/raffles/execute', requireAuth, requireRole('admin'), rafflesController.executeRaffles);

// Cierre y Apertura de Cajas BusinessNET (solo admin)
router.get('/cash-closing/settings', requireAuth, requireRole('admin'), cashClosingController.getSettings);
router.put('/cash-closing/settings', requireAuth, requireRole('admin'), cashClosingController.updateSettings);
router.get('/cash-closing/executions', requireAuth, requireRole('admin'), cashClosingController.listExecutions);
router.post('/cash-closing/execute', requireAuth, requireRole('admin'), cashClosingController.executeNow);
router.post('/cash-closing/executions/:id/resend-email', requireAuth, requireRole('admin'), cashClosingController.resendEmail);
router.get('/cash-closing/executions/:id/screenshot', requireAuth, requireRole('admin'), cashClosingController.getScreenshot);

// Módulo CARTERA — Sincronización automática Oracle BNET (lectura/sync: cartera y admin; config/mutaciones manuales: solo admin)
router.get('/cartera/settings', requireAuth, requireRole('cartera'), carteraController.getSettings);
router.put('/cartera/settings', requireAuth, requireRole('admin'), carteraController.updateSettings);
router.post('/cartera/sync', requireAuth, requireRole('cartera'), carteraController.triggerSync);
router.get('/cartera/blocks', requireAuth, requireRole('cartera'), carteraController.listActiveBlocks);
router.get('/cartera/history', requireAuth, requireRole('cartera'), carteraController.listHistory);
router.post('/cartera/block', requireAuth, requireRole('admin'), carteraController.blockUser);
router.post('/cartera/blocks/:id/unblock', requireAuth, requireRole('admin'), carteraController.unblockUser);

// Programación de traslados (admin y scheduler)
router.get('/schedules', requireAuth, requireRole('scheduler'), schedulesController.listSchedules);
router.post('/schedules', requireAuth, requireRole('scheduler'), schedulesController.createSchedule);
router.get('/schedules/:id', requireAuth, requireRole('scheduler'), schedulesController.getSchedule);
router.patch('/schedules/:id', requireAuth, requireRole('scheduler'), schedulesController.updateSchedule);
router.post('/schedules/:id/cancel', requireAuth, requireRole('scheduler'), schedulesController.cancelSchedule);

// Health (público)
router.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

module.exports = { apiRouter: router, requireAuth, requireRole };

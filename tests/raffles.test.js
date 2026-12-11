'use strict';

process.env.DB_FILE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = 'adminpass-test';

const http = require('node:http');
const { Duplex } = require('node:stream');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { migrate } = require('../src/database/migrations');
const { getDb, closeDb } = require('../src/database');
const repo = require('../src/database/repository');
const auth = require('../src/auth');
const { createApp } = require('../src/app');
const colombiaHolidays = require('../src/services/colombiaHolidays');
const raffleService = require('../src/services/raffleService');
const raffleScheduler = require('../src/services/raffleScheduler');

let app;

function dispatch(expressApp, method, url, { headers = {}, rawBody = null, contentType = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const bodyStr =
      rawBody === null || rawBody === undefined
        ? null
        : typeof rawBody === 'string'
        ? rawBody
        : JSON.stringify(rawBody);

    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    socket.remoteAddress = '127.0.0.1';

    const req = new http.IncomingMessage(socket);
    req.url = url;
    req.method = method.toUpperCase();
    req.headers = { host: 'localhost:3000' };
    for (const [k, v] of Object.entries(headers)) {
      req.headers[k.toLowerCase()] = v;
    }
    if (bodyStr !== null) {
      req.headers['content-type'] = contentType;
      req.headers['content-length'] = String(Buffer.byteLength(bodyStr));
      req.push(bodyStr);
    }
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      return origWrite(chunk, encoding, cb);
    };
    res.end = (chunk, encoding, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      const text = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch (_) {
        body = null;
      }
      resolve({ status: res.statusCode, headers: res.getHeaders(), text, body });
      return origEnd(chunk, encoding, cb);
    };

    expressApp(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

before(() => {
  migrate();
  app = createApp();
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM raffle_executions');
  // Restaurar valores semilla por si una prueba los modificó
  const defaults = [
    ['LUNES', 11],
    ['MARTES', 14],
    ['MIERCOLES', 18],
    ['JUEVES', 22],
    ['VIERNES', 29],
    ['SABADO', 27],
    ['DOMINGO', 63],
    ['FESTIVO', 63],
  ];
  for (const [k, c] of defaults) {
    repo.updateRaffleLotteryConfig(k, { lottery_code: c, active: 1, updated_by: 'seed' });
  }
});

after(() => {
  closeDb();
});

test('colombiaHolidays calcula festivos fijos, Ley Emiliani y Pascua en múltiples años', () => {
  // 2026: Pascua = 2026-04-05 -> Jueves Santo 04-02, Viernes Santo 04-03, Ascensión 05-18, Corpus 06-08, Sagrado Corazón 06-15
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-04-02').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-04-03').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-05-18').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-06-08').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-06-15').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-12-08').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-12-11').isHoliday, false);
  assert.equal(colombiaHolidays.isColombiaHoliday('2026-12-25').isHoliday, true);

  // 2027: San José (19 mar viernes -> lunes 22 mar), Jueves Santo 25 mar, Inmaculada miércoles 08 dic
  assert.equal(colombiaHolidays.isColombiaHoliday('2027-03-22').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2027-03-25').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2027-12-08').isHoliday, true);

  // 2028: Reyes (6 ene jueves -> lunes 10 ene), Pascua 16 abr -> Viernes Santo 14 abr
  assert.equal(colombiaHolidays.isColombiaHoliday('2028-01-10').isHoliday, true);
  assert.equal(colombiaHolidays.isColombiaHoliday('2028-04-14').isHoliday, true);
});

test('resolución automática de lotería por día, prioridad de festivos y diferencias SERVIRED/MULTIRED', () => {
  // Días normales
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-14', 'SERVIRED').expectedLotteryCode, 11); // Lunes
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-15', 'SERVIRED').expectedLotteryCode, 14); // Martes
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-16', 'SERVIRED').expectedLotteryCode, 18); // Miércoles
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-17', 'SERVIRED').expectedLotteryCode, 22); // Jueves
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-11', 'SERVIRED').expectedLotteryCode, 29); // Viernes
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-12', 'SERVIRED').expectedLotteryCode, 27); // Sábado
  assert.equal(raffleService.resolveRafflePlanForDate('2026-12-13', 'SERVIRED').expectedLotteryCode, 63); // Domingo

  // Festivos tienen prioridad sin importar el día
  const lunFest = raffleService.resolveRafflePlanForDate('2027-01-11', 'SERVIRED'); // Lunes Reyes
  assert.equal(lunFest.isHoliday, true);
  assert.equal(lunFest.expectedLotteryCode, 63);

  const mieFest = raffleService.resolveRafflePlanForDate('2027-12-08', 'MULTIRED'); // Miércoles Inmaculada
  assert.equal(mieFest.isHoliday, true);
  assert.equal(mieFest.expectedLotteryCode, 63);

  const vieFest = raffleService.resolveRafflePlanForDate('2026-12-25', 'SERVIRED'); // Viernes Navidad
  assert.equal(vieFest.isHoliday, true);
  assert.equal(vieFest.expectedLotteryCode, 63);

  // Diferencias entre empresas para hoy (2026-12-11)
  const srv = raffleService.resolveRafflePlanForDate('2026-12-11', 'SERVIRED');
  const mul = raffleService.resolveRafflePlanForDate('2026-12-11', 'MULTIRED');
  assert.equal(srv.tipoNumeros, 'PAR');
  assert.equal(srv.companyName, 'GRUPO EMPRESARIAL SERVIRED SA');
  assert.equal(srv.prizeCode, '37');
  assert.equal(srv.horaActivacion, '05:00');
  assert.equal(srv.cantidadMinimaVenta, 5000);
  assert.equal(mul.tipoNumeros, 'IMPAR');
  assert.equal(mul.companyName, 'GRUPO EMPRESARIAL MULTIRED SA');
  assert.equal(mul.prizeCode, '38');
  assert.equal(mul.horaActivacion, '05:00');
  assert.equal(mul.cantidadMinimaVenta, 5000);

  // Bloqueo obligatorio <= 2026-12-09 (no duplicar rifa manual del 09/12/2026)
  assert.throws(() => raffleService.resolveRafflePlanForDate('2026-12-09', 'SERVIRED'), /anterior a la fecha mínima/);
});

test('validación exacta de código de lotería evita confundir prefijos (11 vs 112/115 y 29 vs 293)', () => {
  assert.equal(raffleService.isExactLotteryCodeMatch('11', 11), true);
  assert.equal(raffleService.isExactLotteryCodeMatch('011', 11), true);
  assert.equal(raffleService.isExactLotteryCodeMatch('112', 11), false);
  assert.equal(raffleService.isExactLotteryCodeMatch('115', 11), false);
  assert.equal(raffleService.isExactLotteryCodeMatch('293', 29), false);
  assert.equal(raffleService.isExactLotteryCodeMatch('29', 29), true);
  assert.equal(raffleService.isExactLotteryCodeMatch('', 11), false);
});

test('ejecución de rifa registra trazabilidad completa, maneja errores y previene duplicados', async () => {
  let workerCalls = 0;
  const fakeClient = {
    async createAndApproveRaffle(company, payload) {
      workerCalls += 1;
      if (workerCalls === 1) {
        return {
          ok: false,
          company,
          selectedLotteryCode: null,
          failedStage: 'LOTTERY_SELECTION',
          superflexMessage: 'Sin resultados exactos',
          error: 'No se encontró coincidencia exacta para el código 29',
          stages: {
            lotterySelection: 'FAILED',
            creation: 'FAILED',
            configuration: 'FAILED',
            approval: 'PENDING',
          },
        };
      }
      return {
        ok: true,
        company,
        raffleId: '999001',
        selectedLotteryCode: String(payload.expectedLotteryCode),
        selectedLotteryName: 'RISARALDA',
        superflexMessage: 'Aprobada correctamente',
        stages: {
          lotterySelection: 'SUCCESS',
          creation: 'SUCCESS',
          configuration: 'SUCCESS',
          approval: 'SUCCESS',
        },
      };
    },
  };

  // 1er intento falla en selección de lotería y deja registro de error completo
  const r1 = await raffleService.executeForCompany({
    date: '2026-12-11',
    company: 'SERVIRED',
    triggeredBy: 'test',
    client: fakeClient,
  });
  assert.equal(r1.ok, false);
  const exec1 = repo.getRaffleExecutionById(r1.executionId);
  assert.equal(exec1.overall_status, 'FAILED');
  assert.equal(exec1.failed_stage, 'LOTTERY_SELECTION');
  assert.equal(exec1.expected_lottery_code, 29);

  // 2do intento logra crear y aprobar
  const r2 = await raffleService.executeForCompany({
    date: '2026-12-11',
    company: 'SERVIRED',
    triggeredBy: 'test',
    client: fakeClient,
  });
  assert.equal(r2.ok, true);
  const exec2 = repo.getRaffleExecutionById(r2.executionId);
  assert.equal(exec2.overall_status, 'SUCCESS');
  assert.equal(exec2.approval_status, 'SUCCESS');
  assert.equal(exec2.selected_lottery_code, '29');

  // 3er intento en la misma fecha y empresa se omite sin duplicar
  const r3 = await raffleService.executeForCompany({
    date: '2026-12-11',
    company: 'SERVIRED',
    triggeredBy: 'test',
    client: fakeClient,
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.skippedDuplicate, true);
  assert.equal(workerCalls, 2);
});

test('raffleScheduler respeta hora objetivo y fecha mínima', async () => {
  // Antes de la hora configurada (04:30 Bogotá = 09:30 UTC)
  const early = new Date('2026-12-11T09:30:00Z');
  const resEarly = await raffleScheduler.runTickOnce({
    now: early,
    options: { enabled: true, schedulerTime: '05:00' },
  });
  assert.equal(resEarly.skipped, true);
  assert.equal(resEarly.reason, 'before_schedule_time');

  // Día 09/12/2026 bloqueado por minAllowedDate
  const dec9 = new Date('2026-12-09T12:00:00Z');
  const resDec9 = await raffleScheduler.runTickOnce({
    now: dec9,
    options: { enabled: true, schedulerTime: '05:00', minAllowedDate: '2026-12-10' },
  });
  assert.equal(resDec9.skipped, true);
  assert.equal(resDec9.reason, 'before_min_date');
});

test('módulo web Loterías Rifas y Tómbolas: permisos, validaciones y persistencia aislada', async () => {
  const adminHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  // Crear usuario scheduler y comprobar que no tiene acceso (403)
  const { hash, salt } = auth.hashPassword('sched12345');
  repo.createUser({
    username: 'sched.rifas',
    password_hash: hash,
    password_salt: salt,
    role: 'scheduler',
    display_name: 'Programador',
    enabled: 1,
    created_by: 'admin',
  });
  const schedHeader = 'Basic ' + Buffer.from('sched.rifas:sched12345').toString('base64');

  const rSched = await dispatch(app, 'GET', '/api/raffles/lotteries', {
    headers: { authorization: schedHeader },
  });
  assert.equal(rSched.status, 403);

  // Admin consulta configuración inicial (8 registros)
  const rList = await dispatch(app, 'GET', '/api/raffles/lotteries', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rList.status, 200);
  assert.equal(rList.body.items.length, 8);
  assert.equal(rList.body.items.find((x) => x.day_key === 'MIERCOLES').lottery_code, 18);

  // Validaciones negativas de código
  for (const badCode of ['', '   ', 'abc', 0, -4, 12.5]) {
    const rBad = await dispatch(app, 'PUT', '/api/raffles/lotteries/MIERCOLES', {
      headers: { authorization: adminHeader },
      rawBody: { lottery_code: badCode },
    });
    assert.equal(rBad.status, 400);
  }

  // Actualización válida de MIERCOLES -> 55; el resto no cambia
  const rOk = await dispatch(app, 'PUT', '/api/raffles/lotteries/MIERCOLES', {
    headers: { authorization: adminHeader },
    rawBody: { lottery_code: 55, active: true },
  });
  assert.equal(rOk.status, 200);
  assert.equal(rOk.body.item.lottery_code, 55);

  const rAfter = await dispatch(app, 'GET', '/api/raffles/lotteries', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rAfter.body.items.find((x) => x.day_key === 'MIERCOLES').lottery_code, 55);
  assert.equal(rAfter.body.items.find((x) => x.day_key === 'LUNES').lottery_code, 11);
  assert.equal(rAfter.body.items.find((x) => x.day_key === 'FESTIVO').lottery_code, 63);

  // Planificación toma dinámicamente el valor actualizado en BD (55)
  const mieUpdated = raffleService.resolveRafflePlanForDate('2026-12-16', 'SERVIRED');
  assert.equal(mieUpdated.expectedLotteryCode, 55);

  // Rechazar ejecución retroactiva del 09/12/2026 desde API
  const rExecDec9 = await dispatch(app, 'POST', '/api/raffles/execute', {
    headers: { authorization: adminHeader },
    rawBody: { date: '2026-12-09', company: 'ALL' },
  });
  assert.equal(rExecDec9.status, 400);
});

test('interruptor activar/desactivar ejecución automática diaria en BD, scheduler y API', async () => {
  const adminHeader = 'Basic ' + Buffer.from('admin:adminpass-test').toString('base64');

  // Valor por defecto antes de guardar configuración explícita
  assert.equal(repo.isRaffleAutoExecutionEnabled(true), true);

  // Al desactivar en BD, runTickOnce omite con reason: disabled
  repo.setAppSetting('raffle_auto_enabled', '0', 'admin');
  assert.equal(repo.isRaffleAutoExecutionEnabled(true), false);

  let serviceCalls = 0;
  const fakeService = {
    async executeForDate({ companies }) {
      serviceCalls += 1;
      return { ok: true, results: companies.map((c) => ({ ok: true, company: c })) };
    },
  };
  const runTime = new Date('2026-12-12T11:00:00Z'); // 06:00 COT

  const skippedRes = await raffleScheduler.runTickOnce({
    now: runTime,
    service: fakeService,
    options: { schedulerTime: '05:00', minAllowedDate: '2026-12-10' },
  });
  assert.equal(skippedRes.skipped, true);
  assert.equal(skippedRes.reason, 'disabled');
  assert.equal(serviceCalls, 0);

  // API PUT /api/raffles/settings valida booleano y permite reactivar
  const rBad = await dispatch(app, 'PUT', '/api/raffles/settings', {
    headers: { authorization: adminHeader },
    rawBody: { autoEnabled: 'no' },
  });
  assert.equal(rBad.status, 400);

  const rEnable = await dispatch(app, 'PUT', '/api/raffles/settings', {
    headers: { authorization: adminHeader },
    rawBody: { autoEnabled: true },
  });
  assert.equal(rEnable.status, 200);
  assert.equal(rEnable.body.autoEnabled, true);

  const rGet = await dispatch(app, 'GET', '/api/raffles/settings', {
    headers: { authorization: adminHeader },
  });
  assert.equal(rGet.status, 200);
  assert.equal(rGet.body.autoEnabled, true);
  assert.equal(rGet.body.updatedBy, 'admin');

  const executedRes = await raffleScheduler.runTickOnce({
    now: runTime,
    service: fakeService,
    options: { schedulerTime: '05:00', minAllowedDate: '2026-12-10' },
  });
  assert.equal(executedRes.skipped, false);
  assert.equal(serviceCalls, 1);

  // Desactivar vía API y confirmar estado persistido
  const rDisable = await dispatch(app, 'PUT', '/api/raffles/settings', {
    headers: { authorization: adminHeader },
    rawBody: { autoEnabled: false },
  });
  assert.equal(rDisable.status, 200);
  assert.equal(rDisable.body.autoEnabled, false);
  assert.equal(repo.isRaffleAutoExecutionEnabled(true), false);
});

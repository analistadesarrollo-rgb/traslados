'use strict';

const config = require('../config');
const logger = require('../logger').child('raffleService');
const repo = require('../database/repository');
const colombiaHolidays = require('./colombiaHolidays');
const superflexClient = require('./superflexClient');
const superflexMutex = require('./superflexMutex');

/**
 * Servicio de negocio para creación, configuración, selección exacta de lotería
 * y aprobación automática de rifas/tómbolas en SuperFlex 2.0 (SERVIRED y MULTIRED).
 */

const COMPANY_PROFILES = {
  SERVIRED: {
    company: 'SERVIRED',
    companyName: 'GRUPO EMPRESARIAL SERVIRED SA',
    tipoNumeros: 'PAR',
    prizeCode: '37',
    prizeName: '300 MIL + BONO',
  },
  MULTIRED: {
    company: 'MULTIRED',
    companyName: 'GRUPO EMPRESARIAL MULTIRED SA',
    tipoNumeros: 'IMPAR',
    prizeCode: '38',
    prizeName: '300 MIL Y BONO',
  },
};

const SHORT_CODE_BY_DAY = {
  LUNES: 'GDIALU',
  MARTES: 'GDIAMA',
  MIERCOLES: 'GDIAMI',
  JUEVES: 'GDIAJU',
  VIERNES: 'GDIAVI',
  SABADO: 'GDIASA',
  DOMINGO: 'GDIADO',
};

const HOLIDAY_SHORT_CODE_BY_DAY = {
  LUNES: 'GDIALF',
  MARTES: 'GDIAMF',
  MIERCOLES: 'GDIACF',
  JUEVES: 'GDIAJF',
  VIERNES: 'GDIAVF',
  SABADO: 'GDIASF',
  DOMINGO: 'GDIARD',
};

function validateLotteryCode(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) {
    return { ok: false, error: 'El código de lotería no puede estar vacío.' };
  }
  if (!/^\d+$/.test(s)) {
    return { ok: false, error: 'El código de lotería debe ser numérico positivo.' };
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { ok: false, error: 'El código de lotería debe ser un entero positivo mayor que cero.' };
  }
  return { ok: true, code: n };
}

function normalizeLotteryCode(raw) {
  const s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) return String(Number(s));
  return s.toUpperCase();
}

function isExactLotteryCodeMatch(candidate, expected) {
  const a = normalizeLotteryCode(candidate);
  const b = normalizeLotteryCode(expected);
  return Boolean(a && b && a === b);
}

function getDefaultRaffleNames(dateInfo) {
  const dayNameMap = {
    LUNES: 'LUNES',
    MARTES: 'MARTES',
    MIERCOLES: 'MIERCOLES',
    JUEVES: 'JUEVES',
    VIERNES: 'VIERNES',
    SABADO: 'SABADO',
    DOMINGO: 'DOMINGO',
  };
  const baseDay = dayNameMap[dateInfo.dayKey] || dateInfo.dayKey;
  if (dateInfo.isHoliday && dateInfo.dayKey !== 'DOMINGO') {
    return {
      nombre: `GANEPUNTOS ${baseDay} FESTIVO`,
      nombreCorto: HOLIDAY_SHORT_CODE_BY_DAY[dateInfo.dayKey] || 'GDIAFE',
    };
  }
  return {
    nombre: `GANEPUNTOS ${baseDay}`,
    nombreCorto: SHORT_CODE_BY_DAY[dateInfo.dayKey] || 'GDIARI',
  };
}

function resolveRafflePlanForDate(dateInput, rawCompany, overrides = {}, stateRepo = repo) {
  const company = String(rawCompany || '').trim().toUpperCase();
  const profile = COMPANY_PROFILES[company];
  if (!profile) {
    throw new Error(`Empresa no soportada para rifas: ${rawCompany}`);
  }

  const dateInfo = colombiaHolidays.getColombiaDateInfo(dateInput);
  const minAllowedDate = (config.raffles && config.raffles.minAllowedDate) || '2026-12-10';
  if (dateInfo.isoDate < minAllowedDate) {
    throw new Error(
      `La fecha ${dateInfo.isoDate} es anterior a la fecha mínima permitida (${minAllowedDate}). No se permiten solicitudes retroactivas (ej. 09/12/2026).`
    );
  }

  const configKey = dateInfo.isHoliday ? 'FESTIVO' : dateInfo.dayKey;
  const lotteryCfg = stateRepo.getRaffleLotteryConfig(configKey);
  if (!lotteryCfg) {
    throw new Error(`No existe configuración de lotería para "${configKey}".`);
  }
  if (!lotteryCfg.active) {
    throw new Error(
      `La configuración de lotería para "${lotteryCfg.day_label}" está inactiva en el módulo administrativo.`
    );
  }
  const codeCheck = validateLotteryCode(lotteryCfg.lottery_code);
  if (!codeCheck.ok) {
    throw new Error(`Código de lotería inválido para "${lotteryCfg.day_label}": ${codeCheck.error}`);
  }

  const defaults = getDefaultRaffleNames(dateInfo);

  const payload = {
    company,
    companyName: overrides.companyName || profile.companyName,
    executionDate: dateInfo.isoDate,
    displayDate: dateInfo.displayDate,
    dayKey: dateInfo.dayKey,
    dayLabel: dateInfo.dayLabel,
    isHoliday: dateInfo.isHoliday,
    holidayName: dateInfo.holidayName,
    configKey,
    expectedLotteryCode: codeCheck.code,
    producto: overrides.producto || 'RIFA',
    subproducto: overrides.subproducto || 'VENTA RIFAS',
    nombre: String(overrides.nombre || defaults.nombre).trim(),
    nombreCorto: String(overrides.nombreCorto || defaults.nombreCorto).trim().slice(0, 10),
    fechaActivacion: overrides.fechaActivacion || dateInfo.displayDate,
    horaActivacion: overrides.horaActivacion || '05:00',
    valor: overrides.valor !== undefined ? Number(overrides.valor) : 500,
    cifras: overrides.cifras !== undefined ? Number(overrides.cifras) : 4,
    serie: String(overrides.serie !== undefined ? overrides.serie : '1'),
    cantidadPorColilla:
      overrides.cantidadPorColilla !== undefined ? Number(overrides.cantidadPorColilla) : 1,
    cantNumero:
      overrides.cantNumero !== undefined && overrides.cantNumero !== null
        ? String(overrides.cantNumero)
        : '',
    tecnologiaPc: overrides.tecnologiaPc !== undefined ? Boolean(overrides.tecnologiaPc) : true,
    movil: overrides.movil !== undefined ? Boolean(overrides.movil) : false,
    obligatorioAleatorio:
      overrides.obligatorioAleatorio !== undefined ? Boolean(overrides.obligatorioAleatorio) : true,
    activar: overrides.activar !== undefined ? Boolean(overrides.activar) : true,
    aplicaRedencionPuntosFlex:
      overrides.aplicaRedencionPuntosFlex !== undefined
        ? Boolean(overrides.aplicaRedencionPuntosFlex)
        : true,
    asignarIncentivo:
      overrides.asignarIncentivo !== undefined ? Boolean(overrides.asignarIncentivo) : false,
    activarReserva:
      overrides.activarReserva !== undefined ? Boolean(overrides.activarReserva) : false,
    tipoNumeros: String(overrides.tipoNumeros || profile.tipoNumeros).trim().toUpperCase(),
    jerarquiaTipo: overrides.jerarquiaTipo || 'Empresa',
    fechaSorteo: overrides.fechaSorteo || dateInfo.isoDate,
    tipoPremio: overrides.tipoPremio || 'PREMIO MAYOR',
    prizeCode: overrides.prizeCode !== undefined ? String(overrides.prizeCode) : profile.prizeCode,
    prizeName: overrides.prizeName || profile.prizeName,
    posicion: String(overrides.posicion !== undefined ? overrides.posicion : '1234'),
    cantidadMinimaVenta:
      overrides.cantidadMinimaVenta !== undefined ? Number(overrides.cantidadMinimaVenta) : 5000,
  };

  return payload;
}

async function executeForCompany({
  date,
  company,
  overrides = {},
  triggeredBy = 'manual',
  force = false,
  client = superflexClient,
  stateRepo = repo,
} = {}) {
  const plan = resolveRafflePlanForDate(date, company, overrides, stateRepo);

  if (!force) {
    const existingOk = stateRepo.findSuccessfulRaffleExecution(plan.executionDate, plan.company);
    if (existingOk) {
      logger.info('Rifa ya registrada como exitosa previamente; omitiendo duplicado', {
        executionDate: plan.executionDate,
        company: plan.company,
        executionId: existingOk.id,
      });
      return {
        ok: true,
        skippedDuplicate: true,
        executionId: existingOk.id,
        company: plan.company,
        executionDate: plan.executionDate,
        expectedLotteryCode: plan.expectedLotteryCode,
        existingExecution: existingOk,
      };
    }
  }

  const execId = stateRepo.createRaffleExecution({
    execution_date: plan.executionDate,
    company: plan.company,
    raffle_name: plan.nombre,
    short_name: plan.nombreCorto,
    day_of_week: plan.dayLabel,
    is_holiday: plan.isHoliday,
    holiday_name: plan.holidayName,
    expected_lottery_code: plan.expectedLotteryCode,
    triggered_by: triggeredBy,
  });

  logger.info('Iniciando creación y aprobación de rifa en SuperFlex', {
    executionId: execId,
    company: plan.company,
    executionDate: plan.executionDate,
    dayOfWeek: plan.dayLabel,
    isHoliday: plan.isHoliday,
    expectedLotteryCode: plan.expectedLotteryCode,
    tipoNumeros: plan.tipoNumeros,
    triggeredBy,
  });

  let workerRes;
  try {
    workerRes = await superflexMutex.getCompanyMutex(plan.company).runExclusive(() =>
      client.createAndApproveRaffle(plan.company, {
        ...plan,
        executionId: execId,
      })
    );
  } catch (err) {
    workerRes = {
      ok: false,
      failedStage: 'COMMUNICATION',
      errorCode: 'UNEXPECTED',
      error: err.message,
    };
  }

  const stages = (workerRes && workerRes.stages) || {};
  const lotteryStatus =
    stages.lotterySelection ||
    (workerRes && workerRes.selectedLotteryCode ? 'SUCCESS' : workerRes && workerRes.ok ? 'SUCCESS' : 'FAILED');
  const creationStatus =
    stages.creation || (workerRes && workerRes.ok ? 'SUCCESS' : 'FAILED');
  const configurationStatus =
    stages.configuration || (workerRes && workerRes.ok ? 'SUCCESS' : 'FAILED');
  const approvalStatus =
    stages.approval || (workerRes && workerRes.ok ? 'SUCCESS' : 'FAILED');

  stateRepo.updateRaffleExecution(execId, {
    selected_lottery_code:
      workerRes && workerRes.selectedLotteryCode !== undefined && workerRes.selectedLotteryCode !== null
        ? String(workerRes.selectedLotteryCode)
        : null,
    selected_lottery_name: (workerRes && workerRes.selectedLotteryName) || null,
    lottery_selection_status: lotteryStatus,
    creation_status: creationStatus,
    configuration_status: configurationStatus,
    approval_status: approvalStatus,
    overall_status: workerRes && workerRes.ok ? 'SUCCESS' : 'FAILED',
    failed_stage: workerRes && !workerRes.ok ? workerRes.failedStage || workerRes.errorCode || 'UNKNOWN' : null,
    superflex_message: (workerRes && workerRes.superflexMessage) || null,
    error_message: workerRes && !workerRes.ok ? workerRes.error || 'Error desconocido' : null,
    superflex_raffle_id:
      workerRes && workerRes.raffleId !== undefined && workerRes.raffleId !== null
        ? String(workerRes.raffleId)
        : null,
  });

  if (!workerRes || !workerRes.ok) {
    logger.error('Falló automatización de rifa en SuperFlex', {
      executionId: execId,
      company: plan.company,
      executionDate: plan.executionDate,
      dayOfWeek: plan.dayLabel,
      isHoliday: plan.isHoliday,
      expectedLotteryCode: plan.expectedLotteryCode,
      selectedLotteryCode: workerRes && workerRes.selectedLotteryCode,
      failedStage: workerRes && workerRes.failedStage,
      superflexMessage: workerRes && workerRes.superflexMessage,
      error: workerRes && workerRes.error,
    });
  } else {
    logger.info('Automatización de rifa completada exitosamente', {
      executionId: execId,
      company: plan.company,
      executionDate: plan.executionDate,
      expectedLotteryCode: plan.expectedLotteryCode,
      selectedLotteryCode: workerRes.selectedLotteryCode,
      raffleId: workerRes.raffleId,
    });
  }

  return {
    ok: Boolean(workerRes && workerRes.ok),
    executionId: execId,
    company: plan.company,
    executionDate: plan.executionDate,
    plan,
    result: workerRes,
  };
}

async function executeForDate({
  date,
  companies = ['SERVIRED', 'MULTIRED'],
  overrides = {},
  triggeredBy = 'manual',
  force = false,
  client = superflexClient,
  stateRepo = repo,
} = {}) {
  const results = [];
  for (const c of companies) {
    const compKey = String(c || '').trim().toUpperCase();
    if (!compKey) continue;
    try {
      const compOverrides =
        overrides && overrides[compKey] && typeof overrides[compKey] === 'object'
          ? { ...overrides, ...overrides[compKey] }
          : overrides;
      const r = await executeForCompany({
        date,
        company: compKey,
        overrides: compOverrides,
        triggeredBy,
        force,
        client,
        stateRepo,
      });
      results.push(r);
    } catch (err) {
      results.push({
        ok: false,
        company: compKey,
        executionDate: date || colombiaHolidays.normalizeColombiaIsoDate(),
        error: err.message,
      });
    }
  }
  return {
    ok: results.length > 0 && results.every((r) => r.ok),
    results,
  };
}

module.exports = {
  COMPANY_PROFILES,
  validateLotteryCode,
  normalizeLotteryCode,
  isExactLotteryCodeMatch,
  getDefaultRaffleNames,
  resolveRafflePlanForDate,
  executeForCompany,
  executeForDate,
};

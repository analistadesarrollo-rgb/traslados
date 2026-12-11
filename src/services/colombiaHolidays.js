'use strict';

/**
 * Calendario oficial de días festivos en Colombia (Ley 51 de 1983 - Ley Emiliani,
 * festivos fijos y móviles dependientes de Pascua) para cualquier año.
 * Zona horaria oficial: America/Bogota (UTC-5).
 */

const DAY_KEYS = [
  'DOMINGO',
  'LUNES',
  'MARTES',
  'MIERCOLES',
  'JUEVES',
  'VIERNES',
  'SABADO',
];

const DAY_LABELS = {
  LUNES: 'Lunes',
  MARTES: 'Martes',
  MIERCOLES: 'Miércoles',
  JUEVES: 'Jueves',
  VIERNES: 'Viernes',
  SABADO: 'Sábado',
  DOMINGO: 'Domingo',
  FESTIVO: 'Festivos',
};

const yearCache = new Map();

function pad2(n) {
  return String(n).padStart(2, '0');
}

function makeUtcDate(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day));
}

function addUtcDays(date, days) {
  const d = new Date(date.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function formatUtcIso(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/**
 * Calcula la fecha del Domingo de Pascua usando el algoritmo gregoriano
 * (Meeus/Jones/Butcher).
 */
function calculateEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return makeUtcDate(year, month, day);
}

/**
 * Traslada una fecha al lunes siguiente si no cae en lunes (Ley Emiliani).
 */
function moveToNextMonday(date) {
  const dow = date.getUTCDay(); // 0=domingo, 1=lunes, ...
  if (dow === 1) return date;
  const offset = dow === 0 ? 1 : 8 - dow;
  return addUtcDays(date, offset);
}

/**
 * Retorna un Map<YYYY-MM-DD, string> con todos los días festivos oficiales
 * de Colombia para el año indicado.
 */
function getColombiaHolidays(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900 || y > 2200) {
    throw new Error(`Año inválido para calendario de festivos: ${year}`);
  }
  if (yearCache.has(y)) {
    return new Map(yearCache.get(y));
  }

  const map = new Map();
  const addHoliday = (date, name) => {
    map.set(formatUtcIso(date), name);
  };

  // Festivos fijos
  addHoliday(makeUtcDate(y, 1, 1), 'Año Nuevo');
  addHoliday(makeUtcDate(y, 5, 1), 'Día del Trabajo');
  addHoliday(makeUtcDate(y, 7, 20), 'Día de la Independencia');
  addHoliday(makeUtcDate(y, 8, 7), 'Batalla de Boyacá');
  addHoliday(makeUtcDate(y, 12, 8), 'Día de la Inmaculada Concepción');
  addHoliday(makeUtcDate(y, 12, 25), 'Navidad');

  // Festivos trasladados por Ley Emiliani
  addHoliday(moveToNextMonday(makeUtcDate(y, 1, 6)), 'Día de los Reyes Magos');
  addHoliday(moveToNextMonday(makeUtcDate(y, 3, 19)), 'Día de San José');
  addHoliday(moveToNextMonday(makeUtcDate(y, 6, 29)), 'San Pedro y San Pablo');
  addHoliday(moveToNextMonday(makeUtcDate(y, 8, 15)), 'Asunción de la Virgen');
  addHoliday(moveToNextMonday(makeUtcDate(y, 10, 12)), 'Día de la Raza');
  addHoliday(moveToNextMonday(makeUtcDate(y, 11, 1)), 'Todos los Santos');
  addHoliday(moveToNextMonday(makeUtcDate(y, 11, 11)), 'Independencia de Cartagena');

  // Festivos dependientes de Semana Santa / Pascua
  const easter = calculateEasterSunday(y);
  addHoliday(addUtcDays(easter, -3), 'Jueves Santo');
  addHoliday(addUtcDays(easter, -2), 'Viernes Santo');
  addHoliday(moveToNextMonday(addUtcDays(easter, 39)), 'Ascensión del Señor');
  addHoliday(moveToNextMonday(addUtcDays(easter, 60)), 'Corpus Christi');
  addHoliday(moveToNextMonday(addUtcDays(easter, 68)), 'Sagrado Corazón de Jesús');

  yearCache.set(y, map);
  return new Map(map);
}

/**
 * Normaliza una fecha en formato YYYY-MM-DD o DD/MM/YYYY a YYYY-MM-DD.
 * Si no se pasa fecha, toma la fecha actual en zona America/Bogota.
 */
function normalizeColombiaIsoDate(dateInput) {
  if (!dateInput) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Bogota',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
  const s = String(dateInput).trim();
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, yStr, mStr, dStr] = isoMatch;
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    const dt = makeUtcDate(y, m, d);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      throw new Error(`Fecha inválida: ${dateInput}`);
    }
    return s;
  }
  const dmyMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyMatch) {
    const [, dStr, mStr, yStr] = dmyMatch;
    return normalizeColombiaIsoDate(`${yStr}-${mStr}-${dStr}`);
  }
  throw new Error(`Formato de fecha inválido (esperado YYYY-MM-DD): ${dateInput}`);
}

function getColombiaTimeHHMM(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hh = parts.find((p) => p.type === 'hour')?.value || '00';
  const mm = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${hh === '24' ? '00' : hh}:${mm}`;
}

function isColombiaHoliday(dateInput) {
  const isoDate = normalizeColombiaIsoDate(dateInput);
  const year = Number(isoDate.slice(0, 4));
  const holidays = getColombiaHolidays(year);
  const holidayName = holidays.get(isoDate) || null;
  return {
    isoDate,
    isHoliday: Boolean(holidayName),
    holidayName,
  };
}

function getColombiaDateInfo(dateInput) {
  const isoDate = normalizeColombiaIsoDate(dateInput);
  const [y, m, d] = isoDate.split('-').map(Number);
  const utc = makeUtcDate(y, m, d);
  const dow = utc.getUTCDay();
  const dayKey = DAY_KEYS[dow];
  const dayLabel = DAY_LABELS[dayKey];
  const holiday = isColombiaHoliday(isoDate);
  const displayDate = `${pad2(d)}/${pad2(m)}/${y}`;
  const effectiveConfigKey = holiday.isHoliday ? 'FESTIVO' : dayKey;

  return {
    isoDate,
    displayDate,
    year: y,
    month: m,
    day: d,
    dayOfWeek: dow,
    dayKey,
    dayLabel,
    isHoliday: holiday.isHoliday,
    holidayName: holiday.holidayName,
    effectiveConfigKey,
  };
}

module.exports = {
  DAY_KEYS,
  DAY_LABELS,
  calculateEasterSunday,
  getColombiaHolidays,
  isColombiaHoliday,
  getColombiaDateInfo,
  normalizeColombiaIsoDate,
  getColombiaTimeHHMM,
};

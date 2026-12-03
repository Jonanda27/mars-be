/**
 * Shared domain, JSON, status, and Asia/Jayapura (WIT UTC+9) helpers for MARS backend services.
 */

const WIT_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Safely parse a JSON string or return the value as-is if already an object/array.
 * Returns `fallback` when parsing fails or value is nullish/empty.
 */
const safeJsonParse = (val, fallback = null) => {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val !== 'string') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
};

const norm = (val) => String(val || '').trim().toLowerCase();

const isApronLocation = (val) => norm(val).includes('apron');
const isHanggarLocation = (val) => norm(val).includes('hanggar');
const isRuanganLocation = (val) => norm(val).includes('ruang');

const isPaidStatus = (status) => ['paid', 'lunas'].includes(norm(status));
const isUnpaidOrPendingStatus = (status) =>
  ['unpaid', 'overdue', 'partially paid', 'pending verification', 'menunggu verifikasi', 'terbit'].includes(norm(status));
const isActiveStatus = (status) => ['active', 'aktif'].includes(norm(status));
const isPayungContract = (contractType) => norm(contractType).includes('payung');
const isMiniAirportType = (appType) => norm(appType).includes('mini airport');

/**
 * Resolve effective area (m2) from an aircraft record, supporting both direct
 * `luas_efektif_m2` and nested `aircraft_types.luas_efektif_m2`.
 */
const getAircraftEffectiveArea = (aircraft) => {
  if (!aircraft) return 0;
  return Number(aircraft.luas_efektif_m2 ?? aircraft.aircraft_types?.luas_efektif_m2 ?? 0) || 0;
};

/**
 * Extract date/time components in WIT (Asia/Jayapura, UTC+9) independent of server local timezone.
 * Returns `{ year, month, day, hour, minute, dateKey, startOfDayUtc, endOfDayUtc }`.
 */
const getWitDateParts = (dateInput = new Date()) => {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const witShifted = new Date(validDate.getTime() + WIT_OFFSET_MS);

  const year = witShifted.getUTCFullYear();
  const month = witShifted.getUTCMonth(); // 0-indexed
  const day = witShifted.getUTCDate();
  const hour = witShifted.getUTCHours();
  const minute = witShifted.getUTCMinutes();

  const dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const startOfDayUtc = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - WIT_OFFSET_MS);
  const endOfDayUtc = new Date(Date.UTC(year, month, day, 23, 59, 59, 999) - WIT_OFFSET_MS);

  return { year, month, day, hour, minute, dateKey, startOfDayUtc, endOfDayUtc };
};

/**
 * Parse a date/datetime input treating timezone-naive strings as WIT (UTC+9).
 */
const parseWitDateTime = (val) => {
  if (!val) return null;
  if (val instanceof Date) return val;
  const str = String(val).trim();
  if (!str) return null;
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(str);
  if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.test(str) && !hasTz) {
    const normalized = str.includes('T') || str.includes(' ')
      ? str.replace(' ', 'T')
      : `${str}T00:00:00`;
    return new Date(`${normalized}+09:00`);
  }
  return new Date(str);
};

/**
 * Official Kas Daerah / Dishub Mimika bank account for retribusi payments.
 * Centralized single source of truth; env vars allow deployment overrides.
 */
const OFFICIAL_BANK_ACCOUNT = Object.freeze({
  bank_name: process.env.KASDA_BANK_NAME || 'Bank Papua',
  account_number: process.env.KASDA_ACCOUNT_NUMBER || '1040201222333',
  account_holder: process.env.KASDA_ACCOUNT_NAME || 'Rekening Penampungan Retribusi DISHUB',
});

module.exports = {
  OFFICIAL_BANK_ACCOUNT,
  safeJsonParse,
  isApronLocation,
  isHanggarLocation,
  isRuanganLocation,
  isPaidStatus,
  isUnpaidOrPendingStatus,
  isActiveStatus,
  isPayungContract,
  isMiniAirportType,
  getAircraftEffectiveArea,
  getWitDateParts,
  parseWitDateTime
};

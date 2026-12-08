'use strict';

/**
 * IST business-hours helper.
 *
 * Business hours are evaluated STRICTLY in Asia/Kolkata (IST, UTC+05:30),
 * regardless of the server's local timezone.
 */

const IST_OFFSET_MINUTES = 5 * 60 + 30; // UTC+05:30, no DST in India

const DEFAULTS = {
  openHour: 10,            // 10 AM IST
  closeHour: 18,           // 6 PM IST (exclusive)
  // 0 = Sunday ... 6 = Saturday. Mon-Fri by default.
  workingDays: [1, 2, 3, 4, 5, 6],
};

const AWAY_MESSAGE =
  'Our working hours are from 10 AM to 6 PM.';

/**
 * Convert any Date to the wall-clock parts in IST.
 * @param {Date} date
 * @returns {{year:number,month:number,day:number,hour:number,minute:number,second:number,weekday:number}}
 */
function toIstParts(date) {
  // Shift the UTC epoch by the IST offset, then read UTC fields:
  // those fields are now IST wall-clock values.
  const shifted = new Date(date.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    weekday: shifted.getUTCDay(),
  };
}

/** Human-readable IST timestamp, handy for logs. */
function formatIst(date) {
  const p = toIstParts(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)} IST`;
}

/**
 * Is the given instant inside business hours (IST)?
 * @param {Date} [date=new Date()]
 * @param {object} [opts] overrides for openHour / closeHour / workingDays
 * @returns {boolean}
 */
function isWithinBusinessHours(date = new Date(), opts = {}) {
  const { openHour, closeHour, workingDays } = { ...DEFAULTS, ...opts };
  const p = toIstParts(date);

  if (!workingDays.includes(p.weekday)) return false;

  // Minutes since midnight IST, compared against [openHour, closeHour).
  const minutes = p.hour * 60 + p.minute;
  return minutes >= openHour * 60 && minutes < closeHour * 60;
}

/** Convenience inverse. */
function isOutsideBusinessHours(date = new Date(), opts = {}) {
  return !isWithinBusinessHours(date, opts);
}

module.exports = {
  IST_OFFSET_MINUTES,
  DEFAULTS,
  AWAY_MESSAGE,
  toIstParts,
  formatIst,
  isWithinBusinessHours,
  isOutsideBusinessHours,
};

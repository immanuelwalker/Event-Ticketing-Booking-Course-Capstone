import { DomainError, ErrorCodes } from "./errors.js";

// JavaScript's built-in `new Date("...")` is too forgiving for business rules:
//   new Date("2026-02-30")  -> 2 March 2026   (there is no 30 February!)
//   new Date("12/05/2026")  -> accepted, but is that 5 December or 12 May?
//
// So we only accept two precise, unambiguous shapes:
//   "2026-12-05"                 a calendar date (no time)
//   "2026-12-05T17:00:00+01:00"  a moment in time, WITH an offset or "Z"
//
// A time with no offset is rejected because it would silently mean "the
// timezone of whatever computer runs this code".

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function invalid(field) {
  return new DomainError(
    ErrorCodes.VALIDATION,
    `${field} must be a real date like 2026-12-05 or 2026-12-05T17:00:00+01:00`,
  );
}

// True only if this year-month-day exists on the calendar.
function isRealCalendarDay(year, month, day) {
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  // If the day overflowed (30 Feb -> 2 Mar), the parts will not match.
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Parse a date input strictly.
 * @returns {{ ms: number, dateOnly: boolean }}
 *   ms        milliseconds since 1970 (a number we can compare)
 *   dateOnly  true when no time was given, e.g. "2026-12-05"
 * @throws DomainError VALIDATION
 */
export function parseDateInput(value, field = "date") {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw invalid(field);
    return { ms: value.getTime(), dateOnly: false };
  }
  if (typeof value !== "string") throw invalid(field);

  const dateOnly = DATE_ONLY.exec(value);
  const dateTime = dateOnly ? null : DATE_TIME.exec(value);
  const match = dateOnly ?? dateTime;
  if (!match) throw invalid(field);

  const [year, month, day] = [match[1], match[2], match[3]].map(Number);
  if (!isRealCalendarDay(year, month, day)) throw invalid(field);

  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) throw invalid(field);

  return { ms, dateOnly: Boolean(dateOnly) };
}
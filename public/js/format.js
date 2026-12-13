// FORMATTING: turning data into text people read.
//
// Money is stored as whole KOBO (100 kobo = 1 naira). Everything that shows a
// price goes through formatNaira(), so there is exactly ONE place that knows
// how a price looks.

const NAIRA_SIGN = "\u20A6"; // the naira sign
const groupDigits = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 0 });

/**
 * 250000 -> "₦2,500"     150050 -> "₦1,500.50"     0 -> "Free"
 * Pass { zero: null } to get "₦0" instead of "Free".
 */
export function formatNaira(kobo, { zero = "Free" } = {}) {
  if (!Number.isSafeInteger(kobo) || kobo < 0) {
    throw new RangeError("formatNaira needs a whole number of kobo, 0 or more");
  }
  if (kobo === 0 && zero !== null) return zero;

  // Whole-number arithmetic only, so there is no rounding error to worry about.
  const naira = Math.floor(kobo / 100);
  const remainder = kobo % 100;
  const text = `${NAIRA_SIGN}${groupDigits.format(naira)}`;
  return remainder === 0 ? text : `${text}.${String(remainder).padStart(2, "0")}`;
}

// Events are stored in UTC. The events in this project are in Nigeria, so they
// are shown in Lagos time. (Known limit: an event's own timezone is not stored.)
const dateFormats = new Map();

export function formatDate(iso, { timeZone = "Africa/Lagos" } = {}) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "Date to be confirmed";
  if (!dateFormats.has(timeZone)) {
    dateFormats.set(
      timeZone,
      new Intl.DateTimeFormat("en-NG", {
        weekday: "short", day: "numeric", month: "short", year: "numeric",
        hour: "numeric", minute: "2-digit", timeZone,
      }),
    );
  }
  return dateFormats.get(timeZone).format(ms);
}

/** 581 -> "9:41"    59 -> "0:59"    3725 -> "1:02:05" */
export function formatCountdown(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The same time, said out loud for screen readers: "9 minutes 41 seconds". */
export function spokenCountdown(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  const part = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (m === 0) return part(s, "second");
  return s === 0 ? part(m, "minute") : `${part(m, "minute")} ${part(s, "second")}`;
}

/** The words next to a tier or event: never colour alone. */
export function seatsLabel(seatsLeft) {
  if (seatsLeft <= 0) return "Sold out";
  if (seatsLeft <= 5) return `Only ${seatsLeft} left`;
  return `${seatsLeft} seats left`;
}
import { DomainError, ErrorCodes } from "./errors.js";
import { mergeSort } from "./sorting.js";
import { parseDateInput, ONE_DAY_MS } from "./dates.js";

// Everything in this file is a PURE FUNCTION:
//   - same input, same output
//   - it never changes the list or the criteria it is given
//   - it never touches the store, the clock or the network
// That is why these are easy to test: put a list in, check the list that
// comes out.
//
// They work on "event summaries" from listEventSummaries(), shaped like:
//   { id, title, city, venue, date, cheapestPriceKobo, seatsLeft, ... }

export const SORT_OPTIONS = Object.freeze(["date", "price", "availability"]);

const CRITERIA_KEYS = new Set([
  "q",
  "city",
  "from",
  "to",
  "maxPriceKobo",
  "onlyAvailable",
]);

function invalid(message) {
  return new DomainError(ErrorCodes.VALIDATION, message);
}

const isAbsent = (value) => value === undefined || value === null;

// ---------------------------------------------------------------------------
// Reading and validating the criteria
// ---------------------------------------------------------------------------
// We check EVERYTHING before looking at any event. That way a bad criterion is
// reported even when the list happens to be empty.

function readText(value, field) {
  if (isAbsent(value)) return null;
  if (typeof value !== "string") throw invalid(`${field} must be text`);
  const cleaned = value.trim().toLowerCase();
  return cleaned === "" ? null : cleaned; // a blank search box means "no filter"
}

function readCriteria(criteria) {
  if (isAbsent(criteria)) criteria = {};
  if (typeof criteria !== "object" || Array.isArray(criteria)) {
    throw invalid("criteria must be an object");
  }

  // A misspelt key (like "maxPriceCents") would be silently ignored and the
  // user would get unfiltered results with no warning. So we refuse it.
  for (const key of Object.keys(criteria)) {
    if (!CRITERIA_KEYS.has(key)) {
      throw invalid(
        `Unknown search option "${key}". Allowed: ${[...CRITERIA_KEYS].join(", ")}`,
      );
    }
  }

  const parsed = {
    q: readText(criteria.q, "q"),
    city: readText(criteria.city, "city"),
    fromMs: null,
    toMs: null,
    maxPriceKobo: null,
    onlyAvailable: false,
  };

  if (!isAbsent(criteria.from)) {
    const { ms } = parseDateInput(criteria.from, "from");
    parsed.fromMs = ms; // "2026-12-05" means the START of that day (UTC)
  }

  if (!isAbsent(criteria.to)) {
    const { ms, dateOnly } = parseDateInput(criteria.to, "to");
    // A date-only "to" means the WHOLE of that day, so an event at 5 PM on
    // 5 December is included when to = "2026-12-05". We stretch it to the
    // last millisecond of the day. A "to" with a time is used exactly.
    parsed.toMs = dateOnly ? ms + ONE_DAY_MS - 1 : ms;
  }

  if (
    parsed.fromMs !== null &&
    parsed.toMs !== null &&
    parsed.fromMs > parsed.toMs
  ) {
    throw invalid("from must not be after to");
  }

  if (!isAbsent(criteria.maxPriceKobo)) {
    if (!Number.isInteger(criteria.maxPriceKobo) || criteria.maxPriceKobo < 0) {
      throw invalid("maxPriceKobo must be a whole number of kobo, 0 or more");
    }
    parsed.maxPriceKobo = criteria.maxPriceKobo;
  }

  if (!isAbsent(criteria.onlyAvailable)) {
    if (typeof criteria.onlyAvailable !== "boolean") {
      throw invalid("onlyAvailable must be true or false");
    }
    parsed.onlyAvailable = criteria.onlyAvailable;
  }

  return parsed;
}

function requireList(summaries) {
  if (!Array.isArray(summaries)) throw invalid("summaries must be an array");
}

// ---------------------------------------------------------------------------
// filterEvents
// ---------------------------------------------------------------------------

/**
 * Keep only the events that match every criterion given.
 * @param {Array} summaries
 * @param {{
 *   q?: string,              text found in the title or venue, any case
 *   city?: string,           exact city, any case
 *   from?: string,           earliest date (inclusive)
 *   to?: string,             latest date (inclusive; date-only = whole day)
 *   maxPriceKobo?: number,   cheapest tier must cost this much or less
 *   onlyAvailable?: boolean  only events that still have seats
 * }} criteria
 * @returns {Array} a NEW array. The original is untouched.
 */
export function filterEvents(summaries, criteria = {}) {
  requireList(summaries);
  const c = readCriteria(criteria);

  return summaries.filter((event) => {
    if (c.q !== null) {
      const haystack = `${event.title}\n${event.venue}`.toLowerCase();
      if (!haystack.includes(c.q)) return false;
    }

    if (c.city !== null && event.city.trim().toLowerCase() !== c.city) {
      return false;
    }

    if (c.fromMs !== null || c.toMs !== null) {
      const eventMs = Date.parse(event.date);
      if (c.fromMs !== null && eventMs < c.fromMs) return false;
      if (c.toMs !== null && eventMs > c.toMs) return false;
    }

    if (c.maxPriceKobo !== null) {
      // No tiers means no price, so the event cannot satisfy a price filter.
      if (event.cheapestPriceKobo === null) return false;
      if (event.cheapestPriceKobo > c.maxPriceKobo) return false;
    }

    if (c.onlyAvailable && event.seatsLeft <= 0) return false;

    return true;
  });
}

// ---------------------------------------------------------------------------
// sortEvents
// ---------------------------------------------------------------------------

// Compare two pieces of text the same way on every computer.
function compareText(a, b) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

// When the main sort key is equal, fall back to title, then id. This makes the
// order fully predictable: the same events always sort the same way.
function tieBreak(a, b) {
  return compareText(a.title, b.title) || compareText(a.id, b.id);
}

const COMPARATORS = {
  // Earliest first. Compares the exact moment, not just the day.
  date: (a, b) => Date.parse(a.date) - Date.parse(b.date) || tieBreak(a, b),

  // Cheapest first. Events with no price go last.
  price: (a, b) => {
    const aNone = a.cheapestPriceKobo === null;
    const bNone = b.cheapestPriceKobo === null;
    if (aNone !== bNone) return aNone ? 1 : -1;
    const byPrice = aNone ? 0 : a.cheapestPriceKobo - b.cheapestPriceKobo;
    return byPrice || tieBreak(a, b);
  },

  // Most seats left first.
  availability: (a, b) => b.seatsLeft - a.seatsLeft || tieBreak(a, b),
};

/**
 * Sort events with our own merge sort.
 * @param {Array} summaries
 * @param {"date"|"price"|"availability"} sortBy
 * @returns {Array} a NEW array. The original is untouched.
 */
export function sortEvents(summaries, sortBy = "date") {
  requireList(summaries);
  if (!SORT_OPTIONS.includes(sortBy)) {
    throw invalid(
      `sortBy must be one of: ${SORT_OPTIONS.join(", ")} (got ${String(sortBy)})`,
    );
  }
  return mergeSort(summaries, COMPARATORS[sortBy]);
}

// ---------------------------------------------------------------------------
// searchEvents
// ---------------------------------------------------------------------------

/** Filter first, then sort what is left. Returns a NEW array. */
export function searchEvents(summaries, criteria = {}, sortBy = "date") {
  return sortEvents(filterEvents(summaries, criteria), sortBy);
}
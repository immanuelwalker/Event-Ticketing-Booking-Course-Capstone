// LOGIC: small pure functions that decide things. No DOM, no network.
// Keeping them separate means they can be tested without a browser.

export const MAX_TICKETS_PER_BOOKING = 10;

export const SORT_OPTIONS = Object.freeze([
  { value: "date", label: "Soonest first" },
  { value: "price", label: "Cheapest first" },
  { value: "availability", label: "Most seats left" },
]);

// ---------------------------------------------------------------------------
// Quantity (S06)
// ---------------------------------------------------------------------------

/** The most tickets someone can ask for: 10, or fewer if fewer seats are left. */
export function quantityLimit(seatsLeft) {
  return Math.max(0, Math.min(MAX_TICKETS_PER_BOOKING, seatsLeft));
}

/**
 * Check what the person typed. `raw` is the text in the box.
 * Returns { ok, value, message }. The message says what to do, never just "invalid".
 */
export function validateQuantity(raw, seatsLeft) {
  const text = String(raw ?? "").trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, value: null, message: "Enter a whole number of tickets, for example 2." };
  }
  const value = Number(text);
  if (value < 1) return { ok: false, value, message: "Choose at least 1 ticket." };
  if (value > MAX_TICKETS_PER_BOOKING) {
    return { ok: false, value, message: `You can book at most ${MAX_TICKETS_PER_BOOKING} tickets at a time.` };
  }
  if (value > seatsLeft) {
    return {
      ok: false,
      value,
      message: seatsLeft <= 0 ? "This tier is sold out." : `Only ${seatsLeft} seat${seatsLeft === 1 ? "" : "s"} left in this tier.`,
    };
  }
  return { ok: true, value, message: "" };
}

// ---------------------------------------------------------------------------
// Filters (S05)
// ---------------------------------------------------------------------------

export const DEFAULT_FILTERS = Object.freeze({ q: "", city: "", maxPriceNaira: "", sort: "date" });

const SORT_VALUES = new Set(SORT_OPTIONS.map((o) => o.value));

/** Read filters from a URL query string, so a shared link or a refresh keeps them. */
export function filtersFromSearch(search) {
  const params = new URLSearchParams(search);
  const text = (name, max) => (params.get(name) ?? "").trim().slice(0, max);
  const sort = params.get("sort") ?? "date";
  const price = (params.get("maxPrice") ?? "").replace(/[,\s]/g, "");
  return {
    q: text("q", 100),
    city: text("city", 80),
    maxPriceNaira: /^\d{1,10}$/.test(price) ? price : "",
    sort: SORT_VALUES.has(sort) ? sort : "date",
  };
}

/** The reverse: a query string with only the filters that differ from the defaults. */
export function searchFromFilters(filters) {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.city) params.set("city", filters.city);
  if (filters.maxPriceNaira) params.set("maxPrice", filters.maxPriceNaira);
  if (filters.sort !== "date") params.set("sort", filters.sort);
  const text = params.toString();
  return text ? `?${text}` : "";
}

/**
 * Turn what the person typed into what the API wants.
 * The price box is in NAIRA, the API wants KOBO (x 100).
 * Returns { criteria, sort, error }; when there is an error, do not call the API.
 */
export function criteriaFromFilters(filters) {
  const criteria = {};
  if (filters.q.trim()) criteria.q = filters.q.trim();
  if (filters.city) criteria.city = filters.city;

  const price = filters.maxPriceNaira.replace(/[,\s]/g, "");
  if (price !== "") {
    if (!/^\d{1,10}$/.test(price)) {
      return { criteria, sort: filters.sort, error: "Enter the maximum price as a whole number of naira, for example 5000." };
    }
    criteria.maxPriceKobo = Number(price) * 100;
  }
  return { criteria, sort: filters.sort, error: null };
}

// ---------------------------------------------------------------------------
// Checkout hold (S07 screen check)
// ---------------------------------------------------------------------------

/**
 * When do the held seats run out, as a time in milliseconds?
 * Build 8 will make the server send `expiresAt`. Until then the page works it
 * out from when the booking was made.
 */
export function holdDeadlineMs(booking, holdSeconds) {
  if (booking.expiresAt) return Date.parse(booking.expiresAt);
  return Date.parse(booking.createdAt) + holdSeconds * 1000;
}

// ---------------------------------------------------------------------------
// Errors: what the person sees
// ---------------------------------------------------------------------------

/**
 * Turn an error from the API into a message for a human. Anything unexpected
 * (a crash, no network) becomes one calm sentence. Raw errors never reach the screen.
 */
export function friendlyError(error) {
  switch (error?.code) {
    case "SOLD_OUT":
      return "Sorry, those seats were just taken. We have updated the numbers, so please choose again.";
    case "PAYMENT_DECLINED":
      return "Your card was declined and you were not charged. Choose a payment method and try again.";
    case "INVALID_TRANSITION":
      return "This booking can no longer be paid. It may have expired or been cancelled, so please choose your tickets again.";
    case "ALREADY_CANCELLED":
      return "This booking was already cancelled.";
    case "NOT_FOUND":
      return "We could not find that. It may have been removed.";
    case "VALIDATION":
    case "INVALID_STATE":
      // These messages are written for people by the rules layer.
      return typeof error.message === "string" && error.message ? error.message : "Please check what you entered and try again.";
    default:
      return "Something went wrong on our side. Please try again in a moment.";
  }
}
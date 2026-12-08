import { DomainError, ErrorCodes } from "./errors.js";
import { parseDateInput } from "./dates.js";

// INPUT VALIDATION: the rules about what counts as acceptable input.
//
// Both the old in-memory functions (inventory.js) and the new services use
// these, so there is ONE definition of "a valid event" and "a valid quantity".
// This file is part of the rules layer: it does no reading, no writing and
// knows nothing about HTTP.
//
// WHY LIMITS? Input now arrives from strangers over the network. Without
// limits a client could send a 10-megabyte event title, or a price so large
// that price x quantity is no longer an exact number. Every text field and
// every number has a ceiling.

export const LIMITS = Object.freeze({
  TITLE: 120,
  CITY: 80,
  VENUE: 120,
  TIER_NAME: 60,
  PERSON_NAME: 100,
  ID: 100,
  USER_ID: 64,
  // 1,000,000,000 kobo = 10 million naira per ticket. With the 10-ticket limit
  // the biggest possible total is 10,000,000,000, far below the point
  // (9,007,199,254,740,991) where JavaScript stops counting exactly.
  MAX_PRICE_KOBO: 1_000_000_000,
  MAX_CAPACITY: 1_000_000,
  MAX_TICKETS_PER_BOOKING: 10,
});

// Control characters are invisible: newlines, tabs, the null character and
// friends. They have no place in a name or title, and they can break logs,
// emails and QR codes later.
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

function invalid(message) {
  return new DomainError(ErrorCodes.VALIDATION, message);
}

/** Text: must be a string, not blank, not too long, with no control characters. */
export function requireText(value, field, { max = 200 } = {}) {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalid(`${field} must be a non-empty text value`);
  }
  const text = value.trim();
  if (text.length > max) {
    throw invalid(`${field} must be at most ${max} characters`);
  }
  if (CONTROL_CHARACTERS.test(text)) {
    throw invalid(`${field} must not contain control characters such as new lines`);
  }
  return text;
}

/** A whole number from min to max. Rejects 2.5, NaN, Infinity and "3". */
export function requireInteger(value, field, { min, max = Number.MAX_SAFE_INTEGER }) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/** A plain object such as {"a": 1}. Rejects null, arrays, text and numbers. */
export function requireObject(value, field = "body") {
  const isPlain =
    value !== null &&
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null);
  if (!isPlain) throw invalid(`${field} must be a JSON object`);
  return value;
}

/**
 * Refuse fields we do not know. A client that sends "cardNumber" by mistake
 * gets an error instead of having it silently accepted. A typo such as
 * "quantiy" also fails loudly instead of being ignored.
 */
export function rejectUnknownKeys(object, allowed, field = "body") {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      throw invalid(`${field} has an unknown field "${key.slice(0, 40)}". Allowed: ${allowed.join(", ")}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Who is asking (until real login arrives in Build 7)
// ---------------------------------------------------------------------------

const USER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The caller's id from the x-user-id header. Missing or odd-looking is UNAUTHENTICATED. */
export function requireUserId(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > LIMITS.USER_ID ||
    !USER_ID_PATTERN.test(value)
  ) {
    throw new DomainError(
      ErrorCodes.UNAUTHENTICATED,
      `Send your user id in the x-user-id header (letters, digits, "_" and "-", at most ${LIMITS.USER_ID} characters)`,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Whole inputs
// ---------------------------------------------------------------------------

/** S02: the fields of a new event, cleaned. The date is stored as an ISO string in UTC. */
export function validateNewEvent(input) {
  const { title, city, venue, date } = requireObject(input, "event");
  return {
    title: requireText(title, "title", { max: LIMITS.TITLE }),
    city: requireText(city, "city", { max: LIMITS.CITY }),
    venue: requireText(venue, "venue", { max: LIMITS.VENUE }),
    date: new Date(parseDateInput(date, "date").ms).toISOString(),
  };
}

/** S03: the fields of a new ticket tier, cleaned. Price is whole kobo; 0 means free. */
export function validateNewTier(input) {
  const { name, priceKobo, capacity } = requireObject(input, "tier");
  return {
    name: requireText(name, "name", { max: LIMITS.TIER_NAME }),
    priceKobo: requireInteger(priceKobo, "priceKobo", { min: 0, max: LIMITS.MAX_PRICE_KOBO }),
    capacity: requireInteger(capacity, "capacity", { min: 1, max: LIMITS.MAX_CAPACITY }),
  };
}

/** S06: how many tickets, 1 to 10. */
export function validateQuantity(value) {
  return requireInteger(value, "quantity", {
    min: 1,
    max: LIMITS.MAX_TICKETS_PER_BOOKING,
  });
}

export function validatePersonName(value, field = "attendeeName") {
  return requireText(value, field, { max: LIMITS.PERSON_NAME });
}

/** An id sent by a client (an event id, a tier id). Only checks it is sensible text. */
export function validateId(value, field) {
  return requireText(value, field, { max: LIMITS.ID });
}

// A payment token looks like "tok_success". A raw card number is NOT a token.
// We refuse anything else, so a card number sent by mistake is rejected before
// it reaches the payment code, and is never echoed back in the error.
const PAYMENT_TOKEN = /^tok_[a-z0-9_]{1,40}$/;

export function validatePaymentToken(value) {
  if (typeof value !== "string" || !PAYMENT_TOKEN.test(value)) {
    throw invalid(
      'paymentToken must be a payment token such as "tok_success". Never send a card number',
    );
  }
  return value;
}
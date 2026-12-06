import { DomainError, ErrorCodes } from "./errors.js";

// THE BOOKING LIFE CYCLE, WRITTEN AS DATA
//
// A state machine is two things: a list of states, and the ONLY moves allowed
// between them. Anything not on the list is forbidden.
//
//                    +--> paid --+--> checked_in   (final)
//                    |           |
//   (book) --> pending           +--> refunded     (final)
//                    |           |
//                    |           +--> cancelled    (final)
//                    |
//                    +--------------> cancelled    (final)
//
// Why write it as DATA instead of a pile of if-statements?
//   - You can read the whole life cycle in one place.
//   - One tiny function (canTransition) answers every "may I?" question, so
//     payment, refunds and check-in (Builds 4, 8 and 9) can never disagree.
//   - A test can walk through EVERY pair of states and prove the table.
//
// Seats: a booking holds its seats while it is pending, paid or checked_in.
// The seats are released when it becomes cancelled or refunded.

export const BookingState = Object.freeze({
  PENDING: "pending", // booked, not yet paid
  PAID: "paid", // payment received
  CANCELLED: "cancelled", // final: cancelled (unpaid, or paid with nothing to refund)
  REFUNDED: "refunded", // final: cancelled and money returned
  CHECKED_IN: "checked_in", // final: the attendee has been admitted
});

// For each state: the states it may move to. An empty list means "final".
// Object.freeze makes this read-only, so no other file can quietly add a
// forbidden move, such as BOOKING_TRANSITIONS.cancelled.push("paid").
export const BOOKING_TRANSITIONS = Object.freeze({
  [BookingState.PENDING]: Object.freeze([BookingState.PAID, BookingState.CANCELLED]),
  [BookingState.PAID]: Object.freeze([
    BookingState.CHECKED_IN,
    BookingState.REFUNDED,
    BookingState.CANCELLED,
  ]),
  [BookingState.CANCELLED]: Object.freeze([]),
  [BookingState.REFUNDED]: Object.freeze([]),
  [BookingState.CHECKED_IN]: Object.freeze([]),
});

// Object.hasOwn matters here. A plain lookup like BOOKING_TRANSITIONS["toString"]
// would find a function that every object inherits, and "toString" would
// wrongly look like a valid state.
export function isBookingState(value) {
  return typeof value === "string" && Object.hasOwn(BOOKING_TRANSITIONS, value);
}

/** A final state has no way out. */
export function isFinalState(state) {
  return isBookingState(state) && BOOKING_TRANSITIONS[state].length === 0;
}

/** The states a booking in `state` may move to (a copy, safe to change). */
export function allowedTransitions(state) {
  if (!isBookingState(state)) {
    throw new DomainError(
      ErrorCodes.VALIDATION,
      `"${shorten(state)}" is not a booking state`,
    );
  }
  return [...BOOKING_TRANSITIONS[state]];
}

/**
 * Is this move allowed? Always answers true or false and never throws, so it
 * is safe to use for "should the Pay button be enabled?" questions.
 */
export function canTransition(from, to) {
  return (
    isBookingState(from) &&
    isBookingState(to) &&
    BOOKING_TRANSITIONS[from].includes(to)
  );
}

/**
 * Demand that a move is allowed.
 * - Not a real state at all: VALIDATION (the caller passed nonsense).
 * - A real move that is not on the list: INVALID_TRANSITION.
 */
export function assertTransition(from, to) {
  for (const [label, value] of [["from", from], ["to", to]]) {
    if (!isBookingState(value)) {
      throw new DomainError(
        ErrorCodes.VALIDATION,
        `${label} state "${shorten(value)}" is not a booking state`,
      );
    }
  }

  if (canTransition(from, to)) return;

  const message = isFinalState(from)
    ? `A ${from} booking is final, so it cannot become ${to}`
    : `A ${from} booking cannot become ${to} (allowed: ${BOOKING_TRANSITIONS[from].join(", ")})`;
  throw new DomainError(ErrorCodes.INVALID_TRANSITION, message);
}

// Keep error messages short even if someone passes a huge value.
function shorten(value) {
  return String(value).slice(0, 40);
}
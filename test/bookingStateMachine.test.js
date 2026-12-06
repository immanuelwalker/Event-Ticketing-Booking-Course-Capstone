import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BookingState,
  BOOKING_TRANSITIONS,
  isBookingState,
  isFinalState,
  allowedTransitions,
  canTransition,
  assertTransition,
} from "../src/domain/bookingStateMachine.js";
import {
  createStore,
  createEvent,
  addTier,
  publishEvent,
  bookTickets,
  cancelBooking,
  getSeatsLeft,
} from "../src/domain/inventory.js";
import { DomainError, ErrorCodes } from "../src/domain/errors.js";

const ALL_STATES = ["pending", "paid", "cancelled", "refunded", "checked_in"];

// The rules from the Build 3 brief, written out by hand (NOT read from the
// code). The tests compare the code against THIS list, so a wrong entry in
// the code cannot hide.
const ALLOWED = new Set([
  "pending -> paid",
  "pending -> cancelled",
  "paid -> checked_in",
  "paid -> refunded",
  "paid -> cancelled",
]);

function assertDomainError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DomainError, "should be a DomainError");
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Every one of the 25 possible moves (5 states x 5 states)
// ---------------------------------------------------------------------------

for (const from of ALL_STATES) {
  for (const to of ALL_STATES) {
    const move = `${from} -> ${to}`;

    if (ALLOWED.has(move)) {
      test(`ALLOWED: ${move}`, () => {
        assert.equal(canTransition(from, to), true);
        assert.doesNotThrow(() => assertTransition(from, to));
      });
    } else {
      test(`REFUSED: ${move}`, () => {
        assert.equal(canTransition(from, to), false);
        assertDomainError(() => assertTransition(from, to), "INVALID_TRANSITION");
      });
    }
  }
}

// ---------------------------------------------------------------------------
// The examples named in the brief, spelled out
// ---------------------------------------------------------------------------

test("a cancelled booking cannot be paid", () => {
  assertDomainError(() => assertTransition("cancelled", "paid"), "INVALID_TRANSITION");
});

test("a refunded booking cannot be paid or checked in again", () => {
  assertDomainError(() => assertTransition("refunded", "paid"), "INVALID_TRANSITION");
  assertDomainError(() => assertTransition("refunded", "checked_in"), "INVALID_TRANSITION");
});

test("a booking cannot be checked in before it is paid", () => {
  assertDomainError(() => assertTransition("pending", "checked_in"), "INVALID_TRANSITION");
});

test("an unpaid booking cannot be refunded", () => {
  assertDomainError(() => assertTransition("pending", "refunded"), "INVALID_TRANSITION");
});

test("a checked-in booking cannot be cancelled or refunded", () => {
  assertDomainError(() => assertTransition("checked_in", "cancelled"), "INVALID_TRANSITION");
  assertDomainError(() => assertTransition("checked_in", "refunded"), "INVALID_TRANSITION");
});

// ---------------------------------------------------------------------------
// Final states, and the shape of the data
// ---------------------------------------------------------------------------

test("cancelled, refunded and checked_in are final: nothing leaves them", () => {
  for (const state of ["cancelled", "refunded", "checked_in"]) {
    assert.equal(isFinalState(state), true, `${state} should be final`);
    assert.deepEqual(allowedTransitions(state), []);
    for (const to of ALL_STATES) assert.equal(canTransition(state, to), false);
  }
});

test("pending and paid are not final", () => {
  assert.equal(isFinalState("pending"), false);
  assert.equal(isFinalState("paid"), false);
});

test("allowedTransitions lists exactly the moves from the brief", () => {
  assert.deepEqual([...allowedTransitions("pending")].sort(), ["cancelled", "paid"]);
  assert.deepEqual([...allowedTransitions("paid")].sort(), ["cancelled", "checked_in", "refunded"]);
});

test("exactly 5 of the 25 moves are allowed", () => {
  let count = 0;
  for (const from of ALL_STATES) for (const to of ALL_STATES) if (canTransition(from, to)) count++;
  assert.equal(count, 5);
});

test("the state names are exactly the five from the brief", () => {
  assert.deepEqual(Object.values(BookingState).sort(), [...ALL_STATES].sort());
  assert.deepEqual(Object.keys(BOOKING_TRANSITIONS).sort(), [...ALL_STATES].sort());
});

test("EDGE CASE: the table is read-only, so no file can add a forbidden move", () => {
  assert.throws(() => BOOKING_TRANSITIONS.cancelled.push("paid"), TypeError);
  assert.throws(() => { BOOKING_TRANSITIONS.refunded = ["paid"]; }, TypeError);
  assert.throws(() => { BookingState.PAID = "hacked"; }, TypeError);
  assert.equal(canTransition("cancelled", "paid"), false);
});

test("allowedTransitions returns a copy, so changing it changes nothing", () => {
  const moves = allowedTransitions("pending");
  moves.push("refunded");
  assert.equal(canTransition("pending", "refunded"), false);
});

// ---------------------------------------------------------------------------
// Nonsense input
// ---------------------------------------------------------------------------

test("EDGE CASE: unknown states are VALIDATION errors, not INVALID_TRANSITION", () => {
  for (const bad of ["shipped", "PAID", "", " paid", null, undefined, 5, {}, ["paid"]]) {
    assertDomainError(() => assertTransition(bad, "paid"), "VALIDATION");
    assertDomainError(() => assertTransition("pending", bad), "VALIDATION");
    assert.equal(canTransition(bad, "paid"), false);
    assert.equal(canTransition("pending", bad), false);
    assert.equal(isBookingState(bad), false);
  }
});

test("EDGE CASE: names every object inherits are not booking states", () => {
  for (const bad of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.equal(isBookingState(bad), false);
    assert.equal(canTransition(bad, "paid"), false);
    assertDomainError(() => assertTransition(bad, "paid"), "VALIDATION");
    assertDomainError(() => allowedTransitions(bad), "VALIDATION");
  }
});

test("error messages say what happened without echoing a huge value", () => {
  try {
    assertTransition("cancelled", "paid");
    assert.fail("should have thrown");
  } catch (error) {
    assert.match(error.message, /cancelled/);
    assert.match(error.message, /paid/);
  }
  try {
    assertTransition("x".repeat(10_000), "paid");
    assert.fail("should have thrown");
  } catch (error) {
    assert.ok(error.message.length < 200);
  }
});

test("the new error code exists", () => {
  assert.equal(ErrorCodes.INVALID_TRANSITION, "INVALID_TRANSITION");
});

// ---------------------------------------------------------------------------
// The state machine is really USED by the booking rules
// ---------------------------------------------------------------------------

function bookingWorld() {
  const store = createStore();
  const event = createEvent(store, {
    title: "Lagos JavaScript Meetup",
    city: "Lagos",
    venue: "Yaba Hub",
    date: "2026-11-20T18:00:00+01:00",
  });
  const tier = addTier(store, event.id, { name: "General", priceKobo: 500_000, capacity: 10 });
  publishEvent(store, event.id);
  const booking = bookTickets(store, { tierId: tier.id, quantity: 4, attendeeName: "Ada" });
  return { store, tier, booking };
}

test("INTEGRATION: a new booking starts in the pending state", () => {
  const { booking } = bookingWorld();
  assert.equal(booking.status, BookingState.PENDING);
});

test("INTEGRATION: cancelling a pending booking is allowed and releases its seats", () => {
  const { store, tier, booking } = bookingWorld();
  cancelBooking(store, booking.reference);
  assert.equal(store.bookings.get(booking.reference).status, "cancelled");
  assert.equal(getSeatsLeft(store, tier.id), 10);
});

test("INTEGRATION: cancelling a paid booking is allowed (paid -> cancelled)", () => {
  const { store, tier, booking } = bookingWorld();
  // There is no payment code yet (Build 4), so the test puts the booking
  // into the paid state directly.
  store.bookings.get(booking.reference).status = "paid";

  cancelBooking(store, booking.reference);
  assert.equal(store.bookings.get(booking.reference).status, "cancelled");
  assert.equal(getSeatsLeft(store, tier.id), 10);
});

test("INTEGRATION: cancelling twice still gives ALREADY_CANCELLED", () => {
  const { store, booking } = bookingWorld();
  cancelBooking(store, booking.reference);
  assertDomainError(() => cancelBooking(store, booking.reference), "ALREADY_CANCELLED");
});

test("INTEGRATION: EDGE CASE: refunded and checked-in bookings cannot be cancelled, and nothing changes", () => {
  for (const finalState of ["refunded", "checked_in"]) {
    const { store, tier, booking } = bookingWorld();
    store.bookings.get(booking.reference).status = finalState;
    const seatsBefore = getSeatsLeft(store, tier.id);

    assertDomainError(() => cancelBooking(store, booking.reference), "INVALID_TRANSITION");

    assert.equal(store.bookings.get(booking.reference).status, finalState);
    assert.equal(getSeatsLeft(store, tier.id), seatsBefore, "seats must not be released");
  }
});
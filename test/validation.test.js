import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS,
  requireText,
  requireInteger,
  requireObject,
  rejectUnknownKeys,
  requireUserId,
  validateNewEvent,
  validateNewTier,
  validateQuantity,
  validatePaymentToken,
} from "../src/domain/validation.js";
import {
  createStore,
  createEvent,
  addTier,
  publishEvent,
  bookTickets,
  joinWaitlist,
} from "../src/domain/inventory.js";
import { DomainError } from "../src/domain/errors.js";

function assertCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DomainError, `expected a DomainError but got ${error.name}: ${error.message}`);
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------
// The four gaps found when reviewing Build 1 (items 1 to 4 in the AI log)
// ---------------------------------------------------------------------------

test("BUILD 1 GAP 1: missing arguments give VALIDATION, not a raw TypeError", () => {
  const store = createStore();
  assertCode(() => createEvent(store), "VALIDATION");
  assertCode(() => createEvent(store, null), "VALIDATION");
  const event = createEvent(store, { title: "T", city: "C", venue: "V", date: "2026-12-10" });
  assertCode(() => addTier(store, event.id), "VALIDATION");
  assertCode(() => addTier(store, event.id, "text"), "VALIDATION");
  assertCode(() => bookTickets(store), "VALIDATION");
  assertCode(() => bookTickets(store, []), "VALIDATION");
  assertCode(() => joinWaitlist(store), "VALIDATION");
});

test("BUILD 1 GAP 2: a huge price can never make price x quantity inexact", () => {
  const store = createStore();
  const event = createEvent(store, { title: "T", city: "C", venue: "V", date: "2026-12-10" });
  for (const priceKobo of [Number.MAX_SAFE_INTEGER, LIMITS.MAX_PRICE_KOBO + 1, 1e21]) {
    assertCode(() => addTier(store, event.id, { name: "X", priceKobo, capacity: 5 }), "VALIDATION");
  }
  // The maximum price is accepted, and 10 tickets of it is an exact number.
  const tier = addTier(store, event.id, { name: "Max", priceKobo: LIMITS.MAX_PRICE_KOBO, capacity: 10 });
  publishEvent(store, event.id);
  const booking = bookTickets(store, { tierId: tier.id, quantity: 10, attendeeName: "Ada" });
  assert.ok(Number.isSafeInteger(booking.totalKobo));
  assert.equal(booking.totalKobo, 10_000_000_000);
});

test("BUILD 1 GAP 3: names and titles have a maximum length", () => {
  const store = createStore();
  const event = createEvent(store, { title: "T", city: "C", venue: "V", date: "2026-12-10" });
  const tier = addTier(store, event.id, { name: "General", priceKobo: 100, capacity: 5 });
  publishEvent(store, event.id);

  assertCode(() => bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "A".repeat(1_000_000) }), "VALIDATION");
  assertCode(() => bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "A".repeat(LIMITS.PERSON_NAME + 1) }), "VALIDATION");
  bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "A".repeat(LIMITS.PERSON_NAME) }); // exactly at the limit
});

test("BUILD 1 GAP 4: control characters are rejected in names", () => {
  const store = createStore();
  const event = createEvent(store, { title: "T", city: "C", venue: "V", date: "2026-12-10" });
  const tier = addTier(store, event.id, { name: "General", priceKobo: 100, capacity: 5 });
  publishEvent(store, event.id);

  for (const attendeeName of ["Ada\nBola", "Ada\tBola", "Ada\u0000", "Ada\rBola", "Ada\u0007", "Ada\u007F", "Ada\u0085"]) {
    assertCode(() => bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName }), "VALIDATION");
  }
  // ordinary unicode is fine
  bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "Chidinma Okafor-Eze" });
  bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "José Müller 李雷" });
});

// ---------------------------------------------------------------------------
// The helpers themselves
// ---------------------------------------------------------------------------

test("requireText trims, and enforces blank, length and control characters", () => {
  assert.equal(requireText("  hello  ", "f", { max: 10 }), "hello");
  assertCode(() => requireText("", "f"), "VALIDATION");
  assertCode(() => requireText("   ", "f"), "VALIDATION");
  assertCode(() => requireText(5, "f"), "VALIDATION");
  assertCode(() => requireText(null, "f"), "VALIDATION");
  assertCode(() => requireText("x".repeat(11), "f", { max: 10 }), "VALIDATION");
  assert.equal(requireText("x".repeat(10), "f", { max: 10 }), "x".repeat(10));
  assertCode(() => requireText("a\nb", "f"), "VALIDATION");
});

test("requireText TRIMS surrounding whitespace first, so a stray trailing newline is cleaned, not rejected", () => {
  // Trimming happens BEFORE the control-character check. "Ada\r" has only
  // whitespace at the end, so it becomes "Ada". A control character INSIDE the
  // text ("Ada\rBola") is still rejected (see BUILD 1 GAP 4).
  assert.equal(requireText("Ada\r", "f"), "Ada");
  assert.equal(requireText("\n Ada \t", "f"), "Ada");
  assertCode(() => requireText("Ada\rBola", "f"), "VALIDATION");
});

test("requireText measures the length AFTER trimming", () => {
  assert.equal(requireText(`${" ".repeat(50)}abc${" ".repeat(50)}`, "f", { max: 5 }), "abc");
});

test("requireInteger rejects everything that is not a whole number in range", () => {
  for (const bad of [2.5, NaN, Infinity, -Infinity, "3", null, undefined, [], {}, true]) {
    assertCode(() => requireInteger(bad, "f", { min: 0, max: 10 }), "VALIDATION");
  }
  assertCode(() => requireInteger(-1, "f", { min: 0, max: 10 }), "VALIDATION");
  assertCode(() => requireInteger(11, "f", { min: 0, max: 10 }), "VALIDATION");
  assert.equal(requireInteger(0, "f", { min: 0, max: 10 }), 0);
  assert.equal(requireInteger(10, "f", { min: 0, max: 10 }), 10);
});

test("requireObject accepts plain objects only", () => {
  assert.deepEqual(requireObject({ a: 1 }), { a: 1 });
  assert.deepEqual(requireObject(Object.create(null)), Object.create(null));
  for (const bad of [null, undefined, [], "x", 5, true, new Date(), new Map(), () => {}]) {
    assertCode(() => requireObject(bad), "VALIDATION");
  }
});

test("rejectUnknownKeys names the unknown field but keeps the message short", () => {
  rejectUnknownKeys({ a: 1 }, ["a", "b"]);
  assertCode(() => rejectUnknownKeys({ a: 1, cardNumber: "1" }, ["a"]), "VALIDATION");
  try {
    rejectUnknownKeys({ ["x".repeat(500)]: 1 }, ["a"]);
    assert.fail("should throw");
  } catch (error) {
    assert.ok(error.message.length < 200);
  }
});

test("requireUserId accepts safe ids and refuses everything else with UNAUTHENTICATED", () => {
  for (const good of ["org-1", "ada", "USER_42", "a".repeat(64)]) assert.equal(requireUserId(good), good);
  for (const bad of [undefined, null, "", " ", "a b", "a/b", "a;b", "é", "a".repeat(65), 5, {}, ["a"]]) {
    assertCode(() => requireUserId(bad), "UNAUTHENTICATED");
  }
});

test("validateNewEvent and validateNewTier return cleaned values", () => {
  assert.deepEqual(
    validateNewEvent({ title: "  Meetup ", city: "Lagos", venue: "Hub", date: "2026-12-10T18:00:00+01:00" }),
    { title: "Meetup", city: "Lagos", venue: "Hub", date: "2026-12-10T17:00:00.000Z" },
  );
  assert.deepEqual(validateNewTier({ name: " General ", priceKobo: 0, capacity: 1 }), {
    name: "General",
    priceKobo: 0,
    capacity: 1,
  });
});

test("validateQuantity allows exactly 1 to 10", () => {
  for (let q = 1; q <= 10; q++) assert.equal(validateQuantity(q), q);
  for (const bad of [0, 11, -1, 1.5, "1"]) assertCode(() => validateQuantity(bad), "VALIDATION");
});

test("validatePaymentToken accepts tokens and refuses card numbers without echoing them", () => {
  assert.equal(validatePaymentToken("tok_success"), "tok_success");
  assert.equal(validatePaymentToken("tok_declined"), "tok_declined");
  for (const bad of ["4242424242424242", "4242 4242 4242 4242", "tok_", "TOK_x", "tok-x", "", null, 5, "tok_" + "a".repeat(41)]) {
    try {
      validatePaymentToken(bad);
      assert.fail(`should have refused ${JSON.stringify(bad)}`);
    } catch (error) {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "VALIDATION");
      // The message gives an example token, so only check that digits typed
      // in (a card number) are never echoed back.
      if (typeof bad === "string" && /^\d/.test(bad)) assert.ok(!error.message.includes(bad));
    }
  }
});

test("the limits are what the docs say they are", () => {
  assert.equal(LIMITS.MAX_PRICE_KOBO, 1_000_000_000);
  assert.equal(LIMITS.MAX_TICKETS_PER_BOOKING, 10);
  // the biggest possible total must stay an exact number
  assert.ok(Number.isSafeInteger(LIMITS.MAX_PRICE_KOBO * LIMITS.MAX_TICKETS_PER_BOOKING));
  assert.throws(() => { LIMITS.MAX_PRICE_KOBO = 1; }, TypeError);
});
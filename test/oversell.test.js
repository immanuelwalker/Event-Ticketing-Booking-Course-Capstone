import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { newReference } from "../src/domain/ids.js";
import { naiveBookTickets } from "./helpers/naiveBooking.js";
import { withApi, publishedEvent } from "./helpers/apiHarness.js";
import { readFileSync } from "node:fs";

// S08: be certain the last ticket is sold to only one person.
//
// Every test here starts MANY requests at the same moment with Promise.all:
// all of them begin before any of them finishes. That is exactly the situation
// that oversold the event in Build 4.

const EVENT = { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One", date: "2027-02-20T10:00:00+01:00" };

// Build a world on SQLite (a throwaway in-memory database) or on the memory
// repository (optionally slowed down, like a real database).
async function world({ kind = "sqlite", capacity = 1, latencyMs = 0 } = {}) {
  const db = kind === "sqlite" ? openDatabase() : null;
  const repo = kind === "sqlite" ? createSqliteRepository({ db }) : createMemoryRepository({ latencyMs });
  const events = createEventService({ repo });
  const bookings = createBookingService({ repo, paymentGateway: createMockPaymentGateway() });

  const event = await events.createEvent({ userId: "org-1", input: EVENT });
  const tier = await events.addTier({
    userId: "org-1",
    eventId: event.id,
    input: { name: "Student", priceKobo: 1_500_000, capacity },
  });
  await events.publishEvent({ userId: "org-1", eventId: event.id });

  const book = (userId, quantity = 1) => bookings.bookTickets({ userId, input: { tierId: tier.id, quantity } });
  const state = async () => {
    const t = await repo.getTier(tier.id);
    return { sold: t.sold, capacity: t.capacity };
  };
  return { db, repo, bookings, tier, book, state };
}

const ok = (results) => results.filter((r) => r.status === "fulfilled");
const soldOut = (results) => results.filter((r) => r.status === "rejected" && r.reason?.code === "SOLD_OUT");

const KINDS = [
  { name: "SQLite", options: { kind: "sqlite" } },
  { name: "memory repository, instant", options: { kind: "memory" } },
  { name: "memory repository, 5 ms per call", options: { kind: "memory", latencyMs: 5 } },
];

// ---------------------------------------------------------------------------
// S08: the acceptance criteria
// ---------------------------------------------------------------------------

for (const { name, options } of KINDS) {
  test(`S08 (${name}): 50 people book the last seat at once, exactly 1 succeeds and 49 get SOLD_OUT`, async () => {
    const { book, state, db } = await world({ ...options, capacity: 1 });

    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => book(`person-${i}`)));

    assert.equal(ok(results).length, 1, "exactly one booking succeeds");
    assert.equal(soldOut(results).length, 49, "the other 49 get SOLD_OUT");
    assert.equal(results.length, ok(results).length + soldOut(results).length, "no other kind of error");

    const { sold, capacity } = await state();
    assert.equal(sold, 1);
    assert.ok(sold <= capacity, "seats sold never exceeds capacity");
    if (db) assert.equal(db.prepare("SELECT COUNT(*) AS n FROM bookings").get().n, 1, "exactly one booking row");
  });
}

test("S08: the same contest through the real HTTP API gives exactly one 201 and 49 409s", async () => {
  await withApi({ repo: createSqliteRepository({ db: openDatabase() }) }, async ({ call }) => {
    const { tier } = await publishedEvent(call, { tier: { capacity: 1 } });

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) => call("POST", "/api/bookings", { user: `person-${i}`, body: { tierId: tier.id, quantity: 1 } })),
    );

    assert.equal(responses.filter((r) => r.status === 201).length, 1);
    const rejected = responses.filter((r) => r.status === 409);
    assert.equal(rejected.length, 49);
    assert.ok(rejected.every((r) => r.json.error.code === "SOLD_OUT"));
  });
});

// ---------------------------------------------------------------------------
// More than one seat, mixed sizes, and the books must balance
// ---------------------------------------------------------------------------

for (const { name, options } of KINDS) {
  test(`S08 (${name}): 5 seats and 50 single-ticket requests give exactly 5 bookings`, async () => {
    const { book, state } = await world({ ...options, capacity: 5 });
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => book(`person-${i}`)));
    assert.equal(ok(results).length, 5);
    assert.equal(soldOut(results).length, 45);
    assert.deepEqual(await state(), { sold: 5, capacity: 5 });
  });

  test(`S08 (${name}): mixed group sizes never exceed capacity, and the counter equals the tickets promised`, async () => {
    const { book, state } = await world({ ...options, capacity: 10 });
    const sizes = Array.from({ length: 40 }, (_, i) => (i % 4) + 1); // 1, 2, 3, 4, 1, 2, ...
    const results = await Promise.allSettled(sizes.map((size, i) => book(`person-${i}`, size)));

    const promised = ok(results).reduce((sum, r) => sum + r.value.quantity, 0);
    const { sold, capacity } = await state();
    assert.ok(sold <= capacity, `sold ${sold} must not exceed ${capacity}`);
    assert.equal(sold, promised, "the counter equals the tickets actually promised to people");
    assert.equal(results.length, ok(results).length + soldOut(results).length);
  });
}

test("S08: a request for more seats than are left is refused and changes nothing", async () => {
  const { book, state } = await world({ capacity: 5 });
  await book("ada", 3);
  await assert.rejects(book("bola", 4), (e) => e.code === "SOLD_OUT");
  assert.deepEqual(await state(), { sold: 3, capacity: 5 });
  await book("bola", 2); // exactly the remaining seats
  assert.deepEqual(await state(), { sold: 5, capacity: 5 });
});

test("S08: the SOLD_OUT message still says how many seats are left", async () => {
  const { book } = await world({ capacity: 5 });
  await book("ada", 3);
  await assert.rejects(book("bola", 4), (e) => /Only 2 seat\(s\) left/.test(e.message));
});

// ---------------------------------------------------------------------------
// THE CONTROL: the Build 4 way DOES oversell, so these tests can detect the bug
// ---------------------------------------------------------------------------

for (const { name, options } of KINDS) {
  test(`CONTROL (${name}): the old look-wait-write way oversells under the very same contest`, async () => {
    const { repo, tier, state } = await world({ ...options, capacity: 1 });

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        naiveBookTickets(repo, { tierId: tier.id, quantity: 1, userId: `person-${i}`, reference: newReference() }),
      ),
    );

    // If this ever stops being true, the tests above could no longer catch
    // the bug, and they would be worthless.
    assert.ok(ok(results).length > 1, `the naive way let ${ok(results).length} people book 1 seat`);
    assert.equal((await state()).sold, 1, "and the counter looks innocent, which is what makes it dangerous");
  });
}

test("CONTROL: the database CHECK is a last line of defence, but it cannot see 'fifty people, one seat'", async () => {
  const { db, tier } = await world({ capacity: 1 });
  // An impossible number IS refused, whoever wrote it...
  assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = 2 WHERE id = ?").run(tier.id), /CHECK constraint failed/);
  // ...but fifty people each writing the harmless number 1 is not impossible, so only the atomic step can stop it.
});

// ---------------------------------------------------------------------------
// Cancelling under pressure
// ---------------------------------------------------------------------------

for (const { name, options } of KINDS) {
  test(`CANCEL (${name}): two cancels of one booking at once release its seats exactly once`, async () => {
    const { book, bookings, state } = await world({ ...options, capacity: 5 });
    const ada = await book("ada", 2);
    await book("bola", 1);
    assert.equal((await state()).sold, 3);

    const results = await Promise.allSettled([
      bookings.cancelBooking({ userId: "ada", reference: ada.reference }),
      bookings.cancelBooking({ userId: "ada", reference: ada.reference }),
    ]);

    assert.equal(ok(results).length, 1, "one cancel wins");
    const lost = results.filter((r) => r.status === "rejected");
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.code, "ALREADY_CANCELLED");
    assert.equal((await state()).sold, 1, "2 seats released once: 3 - 2 = 1 (not -1)");
  });
}

test("CANCEL: a cancel and a new booking at the same moment never break the books", async () => {
  const { book, bookings, state, repo, tier } = await world({ capacity: 1 });
  const ada = await book("ada", 1);

  const [cancel, bola] = await Promise.allSettled([
    bookings.cancelBooking({ userId: "ada", reference: ada.reference }),
    book("bola", 1),
  ]);

  assert.equal(cancel.status, "fulfilled");
  const { sold, capacity } = await state();
  assert.ok(sold <= capacity);
  // Bola either got the freed seat (sold 1) or was too early (sold 0). Never more.
  assert.equal(sold, bola.status === "fulfilled" ? 1 : 0);
  assert.ok((await repo.getTier(tier.id)).sold >= 0);
});

test("a failed save gives the seats back, so seats are never locked by a booking that does not exist", async () => {
  const sqliteRepo = createSqliteRepository({ db: openDatabase() });
  const events = createEventService({ repo: sqliteRepo });
  const event = await events.createEvent({ userId: "org-1", input: EVENT });
  const tier = await events.addTier({ userId: "org-1", eventId: event.id, input: { name: "S", priceKobo: 100, capacity: 3 } });
  await events.publishEvent({ userId: "org-1", eventId: event.id });

  // A repository whose saveBooking always fails.
  const failing = { ...sqliteRepo, saveBooking: async () => { throw new Error("disk full"); } };
  const bookings = createBookingService({ repo: failing, paymentGateway: createMockPaymentGateway() });

  await assert.rejects(bookings.bookTickets({ userId: "ada", input: { tierId: tier.id, quantity: 2 } }), /disk full/);
  assert.equal((await sqliteRepo.getTier(tier.id)).sold, 0, "the 2 reserved seats were given back");
});

test("released seats can be booked again (reserve, cancel, reserve)", async () => {
  const { book, bookings, state } = await world({ capacity: 1 });
  const ada = await book("ada", 1);
  await assert.rejects(book("bola", 1), (e) => e.code === "SOLD_OUT");
  await bookings.cancelBooking({ userId: "ada", reference: ada.reference });
  await book("bola", 1);
  assert.deepEqual(await state(), { sold: 1, capacity: 1 });
});

// ---------------------------------------------------------------------------
// The fix must live in the right place
// ---------------------------------------------------------------------------

test("RULE CHECK: bookTickets reserves seats atomically and never writes the seat counter itself", () => {
  const source = readFileSync(new URL("../src/services/bookingService.js", import.meta.url), "utf8");
  const code = source.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.match(code, /repo\.reserveSeats\(/, "the booking service must reserve seats with reserveSeats");
  assert.doesNotMatch(code, /repo\.saveTier\(/, "the booking service must never overwrite a tier (that is the lost-update bug)");
  assert.doesNotMatch(code, /\.sold\s*(\+|-)?=/, "the booking service must never do arithmetic on the seat counter");
});

test("RULE CHECK: the SQL that reserves seats is one statement with the guard inside it", () => {
  const source = readFileSync(new URL("../src/repositories/sqlite.js", import.meta.url), "utf8");
  assert.match(source, /UPDATE ticket_tiers SET sold = sold \+ \? WHERE id = \? AND sold \+ \? <= capacity/);
});
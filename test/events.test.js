import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStore,
  createEvent,
  addTier,
  publishEvent,
  unpublishEvent,
  listEventSummaries,
  bookTickets,
  cancelBooking,
  joinWaitlist,
  getSeatsLeft,
} from "../src/domain/inventory.js";
import { searchEvents } from "../src/domain/eventSearch.js";
import { DomainError } from "../src/domain/errors.js";

const GOOD_EVENT = {
  title: "Lagos JavaScript Meetup",
  city: "Lagos",
  venue: "Yaba Hub",
  date: "2026-11-20T18:00:00+01:00",
};

function assertDomainError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DomainError, "should be a DomainError");
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------
// S02: create an event
// ---------------------------------------------------------------------------

test("S02: a valid event is saved as a draft with a new id, and is not on the public list", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);

  assert.ok(event.id);
  assert.equal(event.status, "draft");
  assert.equal(store.events.size, 1);
  assert.deepEqual(listEventSummaries(store), []); // public list is empty
});

test("S02: two events get different ids", () => {
  const store = createStore();
  const a = createEvent(store, GOOD_EVENT);
  const b = createEvent(store, GOOD_EVENT);
  assert.notEqual(a.id, b.id);
});

test("S02: missing title or city is rejected with VALIDATION and nothing is saved", () => {
  const store = createStore();
  for (const bad of [
    { ...GOOD_EVENT, title: undefined },
    { ...GOOD_EVENT, title: "   " },
    { ...GOOD_EVENT, city: "" },
    { ...GOOD_EVENT, city: null },
    { ...GOOD_EVENT, venue: undefined },
  ]) {
    assertDomainError(() => createEvent(store, bad), "VALIDATION");
  }
  assert.equal(store.events.size, 0);
});

test("S02: a date that is not a real date is rejected with VALIDATION", () => {
  const store = createStore();
  for (const bad of [
    "not a date",
    "2026-02-30", // 30 February does not exist (built-in Date accepts it!)
    "2026-04-31",
    "2026-13-01",
    "12/05/2026",
    "2026-12-05T17:00:00", // no offset: ambiguous
    undefined,
    null,
    12345,
  ]) {
    assertDomainError(() => createEvent(store, { ...GOOD_EVENT, date: bad }), "VALIDATION");
  }
  assert.equal(store.events.size, 0);
});

test("S02: a valid date-only value and a leap day are accepted", () => {
  const store = createStore();
  createEvent(store, { ...GOOD_EVENT, date: "2026-12-05" });
  createEvent(store, { ...GOOD_EVENT, date: "2028-02-29" }); // 2028 is a leap year
  assertDomainError(
    () => createEvent(store, { ...GOOD_EVENT, date: "2027-02-29" }), // 2027 is not
    "VALIDATION",
  );
});

test("S02: the stored date is a consistent ISO string", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  assert.equal(event.date, "2026-11-20T17:00:00.000Z"); // 18:00 in Lagos = 17:00 UTC
});

// ---------------------------------------------------------------------------
// S03: add ticket tiers
// ---------------------------------------------------------------------------

test("S03: adding 'General' at 500000 kobo with capacity 100 gives 0 sold and 100 seats left", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  const tier = addTier(store, event.id, {
    name: "General",
    priceKobo: 500_000,
    capacity: 100,
  });

  assert.equal(tier.name, "General");
  assert.equal(tier.priceKobo, 500_000);
  assert.equal(tier.sold, 0);
  assert.equal(tier.seatsLeft, 100);
  assert.equal(getSeatsLeft(store, tier.id), 100);
});

test("S03: a price that is not a whole number, or capacity below 1, is rejected with VALIDATION", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);

  for (const bad of [
    { name: "X", priceKobo: 10.5, capacity: 5 },
    { name: "X", priceKobo: -1, capacity: 5 },
    { name: "X", priceKobo: "500", capacity: 5 },
    { name: "X", priceKobo: NaN, capacity: 5 },
    { name: "X", priceKobo: 100, capacity: 0 },
    { name: "X", priceKobo: 100, capacity: -3 },
    { name: "X", priceKobo: 100, capacity: 2.5 },
    { name: "  ", priceKobo: 100, capacity: 5 },
  ]) {
    assertDomainError(() => addTier(store, event.id, bad), "VALIDATION");
  }
  assert.equal(store.tiers.size, 0); // nothing was saved
});

test("S03: an event id that does not exist is rejected with NOT_FOUND", () => {
  const store = createStore();
  assertDomainError(
    () => addTier(store, "no-such-event", { name: "General", priceKobo: 100, capacity: 5 }),
    "NOT_FOUND",
  );
});

test("S03: a free tier (price 0) is allowed", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  const tier = addTier(store, event.id, { name: "Free RSVP", priceKobo: 0, capacity: 150 });
  assert.equal(tier.priceKobo, 0);
});

// ---------------------------------------------------------------------------
// S04: publish and unpublish
// ---------------------------------------------------------------------------
// NOTE: the course says YOU write the S04 criteria in class. These tests match
// the draft criteria in docs/build-2.md. Edit both together if yours differ.

function eventWithTier(store) {
  const event = createEvent(store, GOOD_EVENT);
  addTier(store, event.id, { name: "General", priceKobo: 500_000, capacity: 100 });
  return event;
}

test("S04: publishing a draft event with a tier makes it public", () => {
  const store = createStore();
  const event = eventWithTier(store);

  const published = publishEvent(store, event.id);
  assert.equal(published.status, "published");

  const publicList = listEventSummaries(store);
  assert.equal(publicList.length, 1);
  assert.equal(publicList[0].id, event.id);
});

test("S04: publishing an event with no tiers is rejected with INVALID_STATE and it stays a draft", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT); // no tiers

  assertDomainError(() => publishEvent(store, event.id), "INVALID_STATE");
  assert.equal(store.events.get(event.id).status, "draft");
  assert.equal(listEventSummaries(store).length, 0);
});

test("S04: unpublishing takes the event off the public list but keeps its bookings", () => {
  const store = createStore();
  const event = eventWithTier(store);
  publishEvent(store, event.id);
  const tierId = event.tierIds[0] ?? [...store.tiers.keys()][0];
  const booking = bookTickets(store, { tierId, quantity: 2, attendeeName: "Ada" });

  const result = unpublishEvent(store, event.id);

  assert.equal(result.status, "draft");
  assert.equal(listEventSummaries(store).length, 0);
  assert.ok(store.bookings.has(booking.reference)); // booking survives
});

test("S04: publishing or unpublishing an unknown event is rejected with NOT_FOUND", () => {
  const store = createStore();
  assertDomainError(() => publishEvent(store, "nope"), "NOT_FOUND");
  assertDomainError(() => unpublishEvent(store, "nope"), "NOT_FOUND");
});

test("EDGE CASE: publishing twice is harmless", () => {
  const store = createStore();
  const event = eventWithTier(store);
  publishEvent(store, event.id);
  assert.equal(publishEvent(store, event.id).status, "published");
  assert.equal(listEventSummaries(store).length, 1);
});

test("S04: an unpublished event can be published again", () => {
  const store = createStore();
  const event = eventWithTier(store);
  publishEvent(store, event.id);
  unpublishEvent(store, event.id);
  publishEvent(store, event.id);
  assert.equal(listEventSummaries(store).length, 1);
});

test("S04: drafts are included only when publishedOnly is false", () => {
  const store = createStore();
  eventWithTier(store); // a draft
  assert.equal(listEventSummaries(store).length, 0);
  assert.equal(listEventSummaries(store, { publishedOnly: false }).length, 1);
});

// ---------------------------------------------------------------------------
// S06: book tickets
// ---------------------------------------------------------------------------

function publishedEventWithGeneral(capacity) {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  const tier = addTier(store, event.id, { name: "General", priceKobo: 500_000, capacity });
  publishEvent(store, event.id);
  return { store, event, tier };
}

test("S06: booking 2 of 3 seats makes a pending booking priced in whole kobo, leaving 1 seat", () => {
  const { store, tier } = publishedEventWithGeneral(3);
  const booking = bookTickets(store, { tierId: tier.id, quantity: 2, attendeeName: "Ada" });

  assert.equal(booking.status, "pending");
  assert.equal(booking.quantity, 2);
  assert.equal(booking.totalKobo, 1_000_000);
  assert.ok(Number.isInteger(booking.totalKobo));
  assert.equal(getSeatsLeft(store, tier.id), 1);
});

test("S06: asking for 2 when 1 seat is left is rejected with SOLD_OUT and nothing changes", () => {
  const { store, tier } = publishedEventWithGeneral(3);
  bookTickets(store, { tierId: tier.id, quantity: 2, attendeeName: "Ada" });
  const bookingsBefore = store.bookings.size;

  assertDomainError(
    () => bookTickets(store, { tierId: tier.id, quantity: 2, attendeeName: "Bola" }),
    "SOLD_OUT",
  );

  assert.equal(getSeatsLeft(store, tier.id), 1);
  assert.equal(store.bookings.size, bookingsBefore);
});

test("S06: a quantity of 0, negative, fractional or more than 10 is rejected with VALIDATION", () => {
  const { store, tier } = publishedEventWithGeneral(100);
  for (const bad of [0, -1, 1.5, 11, 100, "2", NaN, null, undefined]) {
    assertDomainError(
      () => bookTickets(store, { tierId: tier.id, quantity: bad, attendeeName: "Ada" }),
      "VALIDATION",
    );
  }
  assert.equal(getSeatsLeft(store, tier.id), 100);
});

test("S06: exactly 10 tickets is allowed", () => {
  const { store, tier } = publishedEventWithGeneral(100);
  const booking = bookTickets(store, { tierId: tier.id, quantity: 10, attendeeName: "Ada" });
  assert.equal(booking.quantity, 10);
});

test("S06: booking a DRAFT event is rejected with INVALID_STATE and nothing changes", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  const tier = addTier(store, event.id, { name: "General", priceKobo: 500_000, capacity: 5 });
  // not published

  assertDomainError(
    () => bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "Ada" }),
    "INVALID_STATE",
  );
  assert.equal(getSeatsLeft(store, tier.id), 5);
});

test("S06: an unpublished event cannot take waitlist sign-ups either", () => {
  const { store, event, tier } = publishedEventWithGeneral(1);
  bookTickets(store, { tierId: tier.id, quantity: 1, attendeeName: "Ada" });
  unpublishEvent(store, event.id);
  assertDomainError(
    () => joinWaitlist(store, { tierId: tier.id, attendeeName: "Bola" }),
    "INVALID_STATE",
  );
});

test("S06: people can still cancel after an event is unpublished", () => {
  const { store, event, tier } = publishedEventWithGeneral(2);
  const booking = bookTickets(store, { tierId: tier.id, quantity: 2, attendeeName: "Ada" });
  unpublishEvent(store, event.id);

  cancelBooking(store, booking.reference);
  assert.equal(getSeatsLeft(store, tier.id), 2);
});

// ---------------------------------------------------------------------------
// Summaries and the whole chain: store -> summaries -> search
// ---------------------------------------------------------------------------

test("summaries report the cheapest tier and total seats left across all tiers", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  const general = addTier(store, event.id, { name: "General", priceKobo: 500_000, capacity: 10 });
  addTier(store, event.id, { name: "Student", priceKobo: 200_000, capacity: 5 });
  publishEvent(store, event.id);
  bookTickets(store, { tierId: general.id, quantity: 4, attendeeName: "Ada" });

  const [summary] = listEventSummaries(store);
  assert.equal(summary.cheapestPriceKobo, 200_000);
  assert.equal(summary.seatsLeft, 11); // (10 - 4) + 5
  assert.equal(summary.tierCount, 2);
});

test("returned events are copies: editing them cannot change the store", () => {
  const store = createStore();
  const event = createEvent(store, GOOD_EVENT);
  event.status = "published";
  event.tierIds.push("fake");

  assert.equal(store.events.get(event.id).status, "draft");
  assert.deepEqual(store.events.get(event.id).tierIds, []);
});

test("INTEGRATION: real events flow through summaries into search and sort", () => {
  const store = createStore();

  function makeEvent(title, city, date, priceKobo, capacity) {
    const event = createEvent(store, { title, city, venue: "Main Hall", date });
    addTier(store, event.id, { name: "General", priceKobo, capacity });
    publishEvent(store, event.id);
    return event;
  }

  makeEvent("Lagos Tech Meetup", "Lagos", "2026-12-10T18:00:00+01:00", 0, 150);
  makeEvent("Abuja Jazz Night", "Abuja", "2026-12-05T20:00:00+01:00", 800_000, 40);
  makeEvent("Lagos DevCon", "Lagos", "2026-12-05T09:00:00+01:00", 3_500_000, 300);
  createEvent(store, { title: "Secret Draft", city: "Lagos", venue: "X", date: "2026-12-01" });

  const summaries = listEventSummaries(store);
  assert.equal(summaries.length, 3); // the draft is hidden

  const lagos = searchEvents(summaries, { city: "LAGOS" }, "date");
  assert.deepEqual(lagos.map((e) => e.title), ["Lagos DevCon", "Lagos Tech Meetup"]);

  const jazz = searchEvents(summaries, { q: "jazz" });
  assert.deepEqual(jazz.map((e) => e.title), ["Abuja Jazz Night"]);

  const cheap = searchEvents(summaries, { maxPriceKobo: 1_000_000 }, "price");
  assert.deepEqual(cheap.map((e) => e.title), ["Lagos Tech Meetup", "Abuja Jazz Night"]);

  const upToDec5 = searchEvents(summaries, { to: "2026-12-05" }, "date");
  assert.deepEqual(upToDec5.map((e) => e.title), ["Lagos DevCon", "Abuja Jazz Night"]);
});
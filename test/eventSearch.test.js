import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterEvents,
  sortEvents,
  searchEvents,
} from "../src/domain/eventSearch.js";
import { DomainError } from "../src/domain/errors.js";

// Build a summary quickly. Anything not given gets a sensible default.
let counter = 0;
function summary(overrides = {}) {
  counter += 1;
  return {
    id: `id-${String(counter).padStart(3, "0")}`,
    title: `Event ${counter}`,
    city: "Lagos",
    venue: "Yaba Hub",
    date: "2026-12-01T18:00:00+01:00",
    status: "published",
    tierCount: 1,
    cheapestPriceKobo: 500_000,
    seatsLeft: 10,
    ...overrides,
  };
}

// Freeze the list AND every event in it. If our code tried to change any of
// them, JavaScript would throw an error and the test would fail.
function frozen(list) {
  list.forEach(Object.freeze);
  return Object.freeze(list);
}

function titles(list) {
  return list.map((event) => event.title);
}

function assertValidation(fn) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DomainError, "should be a DomainError");
    assert.equal(error.code, "VALIDATION");
    return true;
  });
}

// ---------------------------------------------------------------------------
// S05: search, filter and sort
// ---------------------------------------------------------------------------

test("S05: searching 'JAZZ' returns only Abuja Jazz Night", () => {
  const events = frozen([
    summary({ title: "Lagos Tech Meetup" }),
    summary({ title: "Abuja Jazz Night", city: "Abuja" }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { q: "JAZZ" })), [
    "Abuja Jazz Night",
  ]);
});

test("S05: text search also matches the venue", () => {
  const events = frozen([
    summary({ title: "A", venue: "Hub One" }),
    summary({ title: "B", venue: "Convention Centre" }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { q: "convention" })), ["B"]);
});

test("S05: filtering by city 'lagos' returns only Lagos events, any capitals", () => {
  const events = frozen([
    summary({ title: "A", city: "Lagos" }),
    summary({ title: "B", city: "Abuja" }),
    summary({ title: "C", city: "LAGOS" }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { city: "lagos" })), ["A", "C"]);
});

test("S05: city must match exactly, not just contain the text", () => {
  const events = frozen([summary({ city: "Port Harcourt" })]);
  assert.equal(filterEvents(events, { city: "port" }).length, 0);
});

test("S05: max price + sort by price = cheapest first, no-tier events left out", () => {
  const events = frozen([
    summary({ title: "Mid", cheapestPriceKobo: 1_500_000 }),
    summary({ title: "Cheap", cheapestPriceKobo: 500_000 }),
    summary({ title: "Pricey", cheapestPriceKobo: 3_500_000 }),
    summary({ title: "No tiers", cheapestPriceKobo: null, tierCount: 0 }),
    summary({ title: "Free", cheapestPriceKobo: 0 }),
  ]);
  const result = searchEvents(events, { maxPriceKobo: 2_000_000 }, "price");
  assert.deepEqual(titles(result), ["Free", "Cheap", "Mid"]);
});

test("S05: two events at the same time stay in title order when sorted by date", () => {
  const events = frozen([
    summary({ title: "Zulu Night", date: "2026-12-05T17:00:00+01:00" }),
    summary({ title: "Alpha Night", date: "2026-12-05T17:00:00+01:00" }),
    summary({ title: "Early Bird", date: "2026-12-04T09:00:00+01:00" }),
  ]);
  assert.deepEqual(titles(sortEvents(events, "date")), [
    "Early Bird",
    "Alpha Night",
    "Zulu Night",
  ]);
});

test("S05: on the same day, the earlier time comes first", () => {
  const events = frozen([
    summary({ title: "Evening", date: "2026-12-05T19:00:00+01:00" }),
    summary({ title: "Morning", date: "2026-12-05T09:00:00+01:00" }),
  ]);
  assert.deepEqual(titles(sortEvents(events, "date")), ["Morning", "Evening"]);
});

test("S05: an event at 5 PM on 5 December is included by to = 2026-12-05", () => {
  const events = frozen([
    summary({ title: "Five PM", date: "2026-12-05T17:00:00+01:00" }),
    summary({ title: "Next day", date: "2026-12-06T10:00:00+01:00" }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { to: "2026-12-05" })), [
    "Five PM",
  ]);
});

test("S05: 'from' is inclusive and a date-only 'from' starts at the beginning of the day", () => {
  const events = frozen([
    summary({ title: "Early", date: "2026-12-05T00:30:00Z" }),
    summary({ title: "Day before", date: "2026-12-04T23:59:00Z" }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { from: "2026-12-05" })), [
    "Early",
  ]);
});

test("S05: a 'to' that includes a time is used exactly", () => {
  const events = frozen([
    summary({ title: "Before", date: "2026-12-05T10:00:00Z" }),
    summary({ title: "After", date: "2026-12-05T12:00:01Z" }),
  ]);
  assert.deepEqual(
    titles(filterEvents(events, { to: "2026-12-05T12:00:00Z" })),
    ["Before"],
  );
});

test("S05: onlyAvailable removes sold-out events", () => {
  const events = frozen([
    summary({ title: "Open", seatsLeft: 3 }),
    summary({ title: "Full", seatsLeft: 0 }),
  ]);
  assert.deepEqual(titles(filterEvents(events, { onlyAvailable: true })), [
    "Open",
  ]);
});

test("S05: sort by availability puts the most seats first", () => {
  const events = frozen([
    summary({ title: "A", seatsLeft: 5 }),
    summary({ title: "B", seatsLeft: 50 }),
    summary({ title: "C", seatsLeft: 0 }),
  ]);
  assert.deepEqual(titles(sortEvents(events, "availability")), ["B", "A", "C"]);
});

test("S05: sort by price puts events with no price last", () => {
  const events = frozen([
    summary({ title: "None", cheapestPriceKobo: null }),
    summary({ title: "Cheap", cheapestPriceKobo: 100 }),
  ]);
  assert.deepEqual(titles(sortEvents(events, "price")), ["Cheap", "None"]);
});

test("S05: equal sort keys are broken by title, then id", () => {
  const events = frozen([
    summary({ id: "b", title: "Same", seatsLeft: 5 }),
    summary({ id: "a", title: "Same", seatsLeft: 5 }),
    summary({ id: "c", title: "Another", seatsLeft: 5 }),
  ]);
  assert.deepEqual(
    sortEvents(events, "availability").map((e) => e.id),
    ["c", "a", "b"],
  );
});

test("S05: several criteria combine (all must match)", () => {
  const events = frozen([
    summary({ title: "Lagos JS", city: "Lagos", cheapestPriceKobo: 0 }),
    summary({ title: "Lagos Go", city: "Lagos", cheapestPriceKobo: 9_000_000 }),
    summary({ title: "Abuja JS", city: "Abuja", cheapestPriceKobo: 0 }),
  ]);
  const result = searchEvents(events, {
    q: "js",
    city: "lagos",
    maxPriceKobo: 1_000_000,
  });
  assert.deepEqual(titles(result), ["Lagos JS"]);
});

test("S05: no criteria returns every event, sorted by date by default", () => {
  const events = frozen([
    summary({ title: "Later", date: "2026-12-10T10:00:00Z" }),
    summary({ title: "Sooner", date: "2026-12-02T10:00:00Z" }),
  ]);
  assert.deepEqual(titles(searchEvents(events)), ["Sooner", "Later"]);
});

test("S05: a blank search box means no text filter", () => {
  const events = frozen([summary(), summary()]);
  assert.equal(filterEvents(events, { q: "   ", city: "" }).length, 2);
});

// --- Validation ------------------------------------------------------------

test("S05: a bad date is rejected with VALIDATION", () => {
  const events = frozen([summary()]);
  for (const bad of [
    "not a date",
    "2026-02-30", // there is no 30 February
    "2026-13-01",
    "12/05/2026", // ambiguous format
    "2026-12-05T17:00:00", // time with no offset
    20261205,
    "",
  ]) {
    assertValidation(() => filterEvents(events, { from: bad }));
    assertValidation(() => filterEvents(events, { to: bad }));
  }
});

test("S05: a price that is not a whole number is rejected with VALIDATION", () => {
  const events = frozen([summary()]);
  for (const bad of [10.5, -1, "500", NaN, Infinity]) {
    assertValidation(() => filterEvents(events, { maxPriceKobo: bad }));
  }
});

test("S05: an unknown sort option is rejected with VALIDATION", () => {
  const events = frozen([summary()]);
  for (const bad of ["popularity", "", 5, "DATE"]) {
    assertValidation(() => sortEvents(events, bad));
    assertValidation(() => searchEvents(events, {}, bad));
  }
});

test("S05: 'from' after 'to' is rejected with VALIDATION", () => {
  assertValidation(() =>
    filterEvents(frozen([summary()]), { from: "2026-12-10", to: "2026-12-01" }),
  );
});

test("S05: an unknown search option (a typo) is rejected, not ignored", () => {
  assertValidation(() =>
    filterEvents(frozen([summary()]), { maxPriceCents: 100 }),
  );
});

test("S05: wrong types are rejected with VALIDATION", () => {
  const events = frozen([summary()]);
  assertValidation(() => filterEvents(events, { q: 5 }));
  assertValidation(() => filterEvents(events, { city: ["Lagos"] }));
  assertValidation(() => filterEvents(events, { onlyAvailable: "yes" }));
  assertValidation(() => filterEvents(events, "lagos"));
  assertValidation(() => filterEvents("not a list", {}));
  assertValidation(() => sortEvents(null, "date"));
});

test("EDGE CASE: bad criteria are reported even when the list is empty", () => {
  assertValidation(() => filterEvents([], { from: "garbage" }));
});

// --- Immutability and edge cases --------------------------------------------

test("S05: the original list is unchanged after filtering, sorting and searching", () => {
  const events = frozen([
    summary({ title: "C", cheapestPriceKobo: 300 }),
    summary({ title: "A", cheapestPriceKobo: 100 }),
    summary({ title: "B", cheapestPriceKobo: 200 }),
  ]);
  const snapshot = JSON.stringify(events);
  const criteria = Object.freeze({ maxPriceKobo: 250, q: "" });

  filterEvents(events, criteria);
  sortEvents(events, "price");
  searchEvents(events, criteria, "price");

  assert.equal(JSON.stringify(events), snapshot);
});

test("S05: results are new arrays, even when nothing is filtered out", () => {
  const events = frozen([summary()]);
  assert.notEqual(filterEvents(events, {}), events);
  assert.notEqual(sortEvents(events, "date"), events);
});

test("EDGE CASE: an empty list works for every function", () => {
  assert.deepEqual(filterEvents([], { q: "x" }), []);
  assert.deepEqual(sortEvents([], "price"), []);
  assert.deepEqual(searchEvents([], { city: "lagos" }, "availability"), []);
});

test("EDGE CASE: nothing matches returns an empty list, not an error", () => {
  const events = frozen([summary({ title: "Lagos Tech Meetup" })]);
  assert.deepEqual(filterEvents(events, { q: "zzz" }), []);
});

test("EDGE CASE: sorting 5,000 events works (merge sort scales)", () => {
  const many = Array.from({ length: 5000 }, (_, i) =>
    summary({ title: `E${i}`, seatsLeft: (i * 7919) % 1000 }),
  );
  const sorted = sortEvents(many, "availability");
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(sorted[i - 1].seatsLeft >= sorted[i].seatsLeft);
  }
});
import { test } from "node:test";
import assert from "node:assert/strict";
import { withApi, createEvent, addTier, publish, book } from "./helpers/apiHarness.js";

// S05 through the API: the same criteria as Build 2, but now the criteria
// arrive as a QUERY STRING (?city=lagos&sort=price) and the answer is JSON.

// Make a published event with one tier.
async function make(call, { title, city = "Lagos", date, priceKobo = 500_000, capacity = 10, venue = "Main Hall" }) {
  const event = await createEvent(call, "org-1", { title, city, venue, date });
  const tier = await addTier(call, event.id, "org-1", { priceKobo, capacity });
  await publish(call, event.id);
  return { event, tier };
}

const titles = (res) => res.json.events.map((e) => e.title);

test("S05: searching 'JAZZ' returns only Abuja Jazz Night", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Lagos Tech Meetup", date: "2026-12-10T18:00:00+01:00" });
    await make(call, { title: "Abuja Jazz Night", city: "Abuja", date: "2026-12-11T20:00:00+01:00" });

    const res = await call("GET", "/api/events?q=JAZZ");
    assert.equal(res.status, 200);
    assert.deepEqual(titles(res), ["Abuja Jazz Night"]);
  });
});

test("S05: filtering by city 'lagos' returns only Lagos events, whatever the capitals", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "A", city: "Lagos", date: "2026-12-10T10:00:00Z" });
    await make(call, { title: "B", city: "Abuja", date: "2026-12-11T10:00:00Z" });
    await make(call, { title: "C", city: "LAGOS", date: "2026-12-12T10:00:00Z" });

    assert.deepEqual(titles(await call("GET", "/api/events?city=lagos")), ["A", "C"]);
  });
});

test("S05: a max price with sort=price gives cheapest first, and leaves out events with no tiers", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Mid", priceKobo: 1_500_000, date: "2026-12-10T10:00:00Z" });
    await make(call, { title: "Cheap", priceKobo: 500_000, date: "2026-12-11T10:00:00Z" });
    await make(call, { title: "Pricey", priceKobo: 3_500_000, date: "2026-12-12T10:00:00Z" });
    await make(call, { title: "Free", priceKobo: 0, date: "2026-12-13T10:00:00Z" });

    const res = await call("GET", "/api/events?maxPriceKobo=2000000&sort=price");
    assert.deepEqual(titles(res), ["Free", "Cheap", "Mid"]);
  });
});

test("S05: events with no price are never in a price search (drafts are not on the list at all)", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Priced", date: "2026-12-10T10:00:00Z" });
    await createEvent(call, "org-1", { title: "Draft, no tiers" });
    assert.deepEqual(titles(await call("GET", "/api/events?maxPriceKobo=99999999")), ["Priced"]);
  });
});

test("S05: two events at the same time stay in title order when sorted by date", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Zulu Night", date: "2026-12-05T17:00:00+01:00" });
    await make(call, { title: "Alpha Night", date: "2026-12-05T17:00:00+01:00" });
    await make(call, { title: "Early Bird", date: "2026-12-04T09:00:00+01:00" });

    assert.deepEqual(titles(await call("GET", "/api/events?sort=date")), [
      "Early Bird",
      "Alpha Night",
      "Zulu Night",
    ]);
  });
});

test("S05: an event at 5 PM on 5 December is included by to=2026-12-05", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Five PM", date: "2026-12-05T17:00:00+01:00" });
    await make(call, { title: "Next day", date: "2026-12-06T10:00:00+01:00" });

    assert.deepEqual(titles(await call("GET", "/api/events?to=2026-12-05")), ["Five PM"]);
  });
});

test("S05: from and to together give a date range", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Before", date: "2026-12-01T10:00:00Z" });
    await make(call, { title: "Inside", date: "2026-12-05T10:00:00Z" });
    await make(call, { title: "After", date: "2026-12-20T10:00:00Z" });

    assert.deepEqual(titles(await call("GET", "/api/events?from=2026-12-03&to=2026-12-10")), ["Inside"]);
  });
});

test("S05: sort=availability puts the most seats first, and onlyAvailable removes sold-out events", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Small", capacity: 5, date: "2026-12-10T10:00:00Z" });
    await make(call, { title: "Big", capacity: 50, date: "2026-12-11T10:00:00Z" });
    const full = await make(call, { title: "Full", capacity: 1, date: "2026-12-12T10:00:00Z" });
    await book(call, full.tier.id, 1);

    assert.deepEqual(titles(await call("GET", "/api/events?sort=availability")), ["Big", "Small", "Full"]);
    assert.deepEqual(titles(await call("GET", "/api/events?sort=availability&onlyAvailable=true")), ["Big", "Small"]);
    assert.deepEqual(titles(await call("GET", "/api/events?onlyAvailable=false&sort=availability")), ["Big", "Small", "Full"]);
  });
});

test("S05: criteria combine, and the default sort is by date", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Lagos JS", city: "Lagos", priceKobo: 0, date: "2026-12-12T10:00:00Z" });
    await make(call, { title: "Lagos Go", city: "Lagos", priceKobo: 9_000_000, date: "2026-12-11T10:00:00Z" });
    await make(call, { title: "Abuja JS", city: "Abuja", priceKobo: 0, date: "2026-12-10T10:00:00Z" });

    assert.deepEqual(titles(await call("GET", "/api/events?q=js&city=lagos&maxPriceKobo=1000000")), ["Lagos JS"]);
    assert.deepEqual(titles(await call("GET", "/api/events")), ["Abuja JS", "Lagos Go", "Lagos JS"]);
  });
});

test("S05: percent-encoded values work (a space written as %20)", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Port Harcourt Hack", city: "Port Harcourt", date: "2026-12-10T10:00:00Z" });
    assert.deepEqual(titles(await call("GET", "/api/events?city=port%20harcourt")), ["Port Harcourt Hack"]);
  });
});

test("S05: blank query values are ignored, like an empty search box", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Only", date: "2026-12-10T10:00:00Z" });
    const res = await call("GET", "/api/events?q=&city=&from=&to=&maxPriceKobo=&sort=");
    assert.equal(res.status, 200);
    assert.deepEqual(titles(res), ["Only"]);
  });
});

test("S05: a bad date, a price that is not a whole number, or an unknown sort gives 400 VALIDATION", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Only", date: "2026-12-10T10:00:00Z" });
    const bad = [
      "/api/events?from=not-a-date",
      "/api/events?to=2026-02-30",
      "/api/events?from=12/05/2026",
      "/api/events?maxPriceKobo=10.5",
      "/api/events?maxPriceKobo=-5",
      "/api/events?maxPriceKobo=abc",
      "/api/events?maxPriceKobo=1e3",
      "/api/events?sort=popularity",
      "/api/events?sort=DATE",
      "/api/events?onlyAvailable=yes",
      "/api/events?from=2026-12-10&to=2026-12-01",
    ];
    for (const path of bad) {
      const res = await call("GET", path);
      assert.equal(res.status, 400, path);
      assert.equal(res.json.error.code, "VALIDATION", path);
    }
  });
});

test("S05: an unknown query name (a typo) is refused, not ignored", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("GET", "/api/events?maxPriceCents=100");
    assert.equal(res.status, 400);
    assert.match(res.json.error.message, /maxPriceCents/);
  });
});

test("S05: no events gives an empty list, not an error", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("GET", "/api/events");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { events: [] });
  });
});

test("S05: nothing matching gives an empty list, not an error", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Lagos Tech Meetup", date: "2026-12-10T10:00:00Z" });
    const res = await call("GET", "/api/events?q=zzz");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { events: [] });
  });
});

test("S05: summaries show the cheapest tier and the total seats left", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call, "org-1", { title: "Two tiers" });
    const general = await addTier(call, event.id, "org-1", { name: "General", priceKobo: 500_000, capacity: 10 });
    await addTier(call, event.id, "org-1", { name: "Student", priceKobo: 200_000, capacity: 5 });
    await publish(call, event.id);
    await book(call, general.id, 4);

    const [summary] = (await call("GET", "/api/events")).json.events;
    assert.equal(summary.cheapestPriceKobo, 200_000);
    assert.equal(summary.seatsLeft, 11); // (10 - 4) + 5
    assert.equal(summary.tierCount, 2);
  });
});

test("S05: when a query name repeats, the last value wins", async () => {
  await withApi({}, async ({ call }) => {
    await make(call, { title: "Lagos one", city: "Lagos", date: "2026-12-10T10:00:00Z" });
    await make(call, { title: "Abuja one", city: "Abuja", date: "2026-12-11T10:00:00Z" });
    assert.deepEqual(titles(await call("GET", "/api/events?city=lagos&city=abuja")), ["Abuja one"]);
  });
});
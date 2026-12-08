import { test } from "node:test";
import assert from "node:assert/strict";
import {
  withApi,
  GOOD_EVENT,
  createEvent,
  addTier,
  publish,
  publishedEvent,
  book,
} from "./helpers/apiHarness.js";

// Every test here talks to the REAL server over HTTP. The Build 2 criteria for
// S02, S03 and S04 must now pass through the API as well.

// ---------------------------------------------------------------------------
// S02: create an event
// ---------------------------------------------------------------------------

test("S02: a valid event is saved as a draft with a new id, and is not on the public list", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("POST", "/api/events", { user: "org-1", body: GOOD_EVENT });

    assert.equal(res.status, 201);
    assert.ok(res.json.id);
    assert.equal(res.json.status, "draft");
    assert.equal(res.json.organizerId, "org-1");
    assert.deepEqual(res.json.tiers, []);
    assert.equal(res.json.date, "2026-12-10T17:00:00.000Z"); // 18:00 in Lagos = 17:00 UTC
    assert.equal(res.headers.get("location"), `/api/events/${res.json.id}`);

    const list = await call("GET", "/api/events");
    assert.deepEqual(list.json, { events: [] });
  });
});

test("S02: two events get different ids", async () => {
  await withApi({}, async ({ call }) => {
    const a = await createEvent(call);
    const b = await createEvent(call);
    assert.notEqual(a.id, b.id);
  });
});

test("S02: a missing title or city, or a date that is not real, gives 400 VALIDATION and nothing is saved", async () => {
  await withApi({}, async ({ call, repo }) => {
    const bad = [
      { ...GOOD_EVENT, title: undefined },
      { ...GOOD_EVENT, title: "   " },
      { ...GOOD_EVENT, city: "" },
      { ...GOOD_EVENT, city: null },
      { ...GOOD_EVENT, venue: undefined },
      { ...GOOD_EVENT, date: "not a date" },
      { ...GOOD_EVENT, date: "2026-02-30" }, // there is no 30 February
      { ...GOOD_EVENT, date: "12/05/2026" },
      { ...GOOD_EVENT, date: "2026-12-05T17:00:00" }, // no offset
      { ...GOOD_EVENT, date: 12345 },
      { ...GOOD_EVENT, date: undefined },
    ];
    for (const body of bad) {
      const res = await call("POST", "/api/events", { user: "org-1", body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error.code, "VALIDATION");
    }
    assert.deepEqual(await repo.listEvents(), []);
  });
});

test("S02: text fields have limits (length and control characters)", async () => {
  await withApi({}, async ({ call, repo }) => {
    const bad = [
      { ...GOOD_EVENT, title: "x".repeat(121) },
      { ...GOOD_EVENT, city: "x".repeat(81) },
      { ...GOOD_EVENT, venue: "x".repeat(121) },
      { ...GOOD_EVENT, title: "Line one\nLine two" },
      { ...GOOD_EVENT, title: "Tab\there" },
      { ...GOOD_EVENT, title: "Null\u0000char" },
    ];
    for (const body of bad) {
      const res = await call("POST", "/api/events", { user: "org-1", body });
      assert.equal(res.status, 400);
      assert.equal(res.json.error.code, "VALIDATION");
    }
    assert.deepEqual(await repo.listEvents(), []);

    // exactly at the limit is fine
    const ok = await call("POST", "/api/events", {
      user: "org-1",
      body: { ...GOOD_EVENT, title: "x".repeat(120) },
    });
    assert.equal(ok.status, 201);
  });
});

test("S02: a body that is not a JSON object, or has unknown fields, gives 400 VALIDATION", async () => {
  await withApi({}, async ({ call }) => {
    for (const rawBody of ["[]", '"just text"', "42", "null", "true"]) {
      const res = await call("POST", "/api/events", { user: "org-1", rawBody });
      assert.equal(res.status, 400, rawBody);
      assert.equal(res.json.error.code, "VALIDATION");
    }
    const none = await call("POST", "/api/events", { user: "org-1" }); // no body at all
    assert.equal(none.status, 400);
    assert.equal(none.json.error.code, "VALIDATION");

    const extra = await call("POST", "/api/events", {
      user: "org-1",
      body: { ...GOOD_EVENT, organizerId: "someone-else" },
    });
    assert.equal(extra.status, 400);
    assert.match(extra.json.error.message, /organizerId/);
  });
});

test("S02: bad JSON gives 400 INVALID_JSON", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("POST", "/api/events", { user: "org-1", rawBody: "{not json" });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "INVALID_JSON");
  });
});

test("a JSON body that starts with a Windows byte-order mark is still accepted", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("POST", "/api/events", {
      user: "org-1",
      rawBody: `\uFEFF${JSON.stringify(GOOD_EVENT)}`,
    });
    assert.equal(res.status, 201);
  });
});

// ---------------------------------------------------------------------------
// Who is asking: the x-user-id header
// ---------------------------------------------------------------------------

test("no x-user-id header gives 401 UNAUTHENTICATED on every route that needs one", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);

    const routes = [
      ["POST", "/api/events", GOOD_EVENT],
      ["POST", `/api/events/${event.id}/tiers`, { name: "X", priceKobo: 1, capacity: 1 }],
      ["POST", `/api/events/${event.id}/publish`],
      ["POST", `/api/events/${event.id}/unpublish`],
      ["POST", "/api/bookings", { tierId: tier.id, quantity: 1 }],
      ["GET", `/api/bookings/${booking.reference}`],
      ["POST", `/api/bookings/${booking.reference}/pay`, { paymentToken: "tok_success" }],
      ["POST", `/api/bookings/${booking.reference}/cancel`],
    ];
    for (const [method, path, body] of routes) {
      const res = await call(method, path, { body });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.json.error.code, "UNAUTHENTICATED");
    }
  });
});

test("an x-user-id that is empty, too long or has odd characters gives 401", async () => {
  await withApi({}, async ({ call }) => {
    for (const user of ["", " ", "a b", "x".repeat(65), "bad;id", "ünï", "a/b", "<script>"]) {
      const res = await call("POST", "/api/events", { user, body: GOOD_EVENT });
      assert.equal(res.status, 401, JSON.stringify(user));
    }
    const ok = await call("POST", "/api/events", { user: "x".repeat(64), body: GOOD_EVENT });
    assert.equal(ok.status, 201);
  });
});

test("the public routes need no x-user-id", async () => {
  await withApi({}, async ({ call }) => {
    const { event } = await publishedEvent(call);
    assert.equal((await call("GET", "/api/events")).status, 200);
    assert.equal((await call("GET", `/api/events/${event.id}`)).status, 200);
    assert.equal((await call("GET", "/health")).status, 200);
  });
});

// ---------------------------------------------------------------------------
// S03: ticket tiers
// ---------------------------------------------------------------------------

test("S03: adding 'General' at 500000 kobo with capacity 100 gives 0 sold and 100 seats left", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const res = await call("POST", `/api/events/${event.id}/tiers`, {
      user: "org-1",
      body: { name: "General", priceKobo: 500_000, capacity: 100 },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.name, "General");
    assert.equal(res.json.priceKobo, 500_000);
    assert.equal(res.json.sold, 0);
    assert.equal(res.json.seatsLeft, 100);
    assert.equal(res.json.eventId, event.id);

    const shown = await call("GET", `/api/events/${event.id}`, { user: "org-1" });
    assert.equal(shown.json.tiers.length, 1);
    assert.equal(shown.json.tiers[0].seatsLeft, 100);
  });
});

test("S03: a price that is not a whole number, or capacity below 1, gives 400 VALIDATION", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const bad = [
      { name: "X", priceKobo: 10.5, capacity: 5 },
      { name: "X", priceKobo: -1, capacity: 5 },
      { name: "X", priceKobo: "500", capacity: 5 },
      { name: "X", priceKobo: null, capacity: 5 },
      { name: "X", priceKobo: 100, capacity: 0 },
      { name: "X", priceKobo: 100, capacity: -3 },
      { name: "X", priceKobo: 100, capacity: 2.5 },
      { name: "X", priceKobo: 100, capacity: "10" },
      { name: "  ", priceKobo: 100, capacity: 5 },
      { priceKobo: 100, capacity: 5 },
    ];
    for (const body of bad) {
      const res = await call("POST", `/api/events/${event.id}/tiers`, { user: "org-1", body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error.code, "VALIDATION");
    }
    const shown = await call("GET", `/api/events/${event.id}`, { user: "org-1" });
    assert.deepEqual(shown.json.tiers, []); // nothing was saved
  });
});

test("S03: prices and capacities have ceilings, so money can never overflow", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const tooBig = [
      { name: "X", priceKobo: 1_000_000_001, capacity: 5 },
      { name: "X", priceKobo: Number.MAX_SAFE_INTEGER, capacity: 5 },
      { name: "X", priceKobo: 100, capacity: 1_000_001 },
      { name: "X", priceKobo: 100, capacity: 1e21 },
      { name: "x".repeat(61), priceKobo: 100, capacity: 5 },
    ];
    for (const body of tooBig) {
      const res = await call("POST", `/api/events/${event.id}/tiers`, { user: "org-1", body });
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    }
    // The maximum price is accepted, and 10 tickets of it is still an exact number.
    const max = await addTier(call, event.id, "org-1", { priceKobo: 1_000_000_000, capacity: 10 });
    assert.equal(max.priceKobo, 1_000_000_000);
    const booking = await book(call, (await publishThenTier(call, event, max)).id, 10);
    assert.equal(booking.totalKobo, 10_000_000_000);
    assert.ok(Number.isSafeInteger(booking.totalKobo));
  });
});

async function publishThenTier(call, event, tier) {
  await publish(call, event.id);
  return tier;
}

test("S03: a free tier (price 0) is allowed", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const tier = await addTier(call, event.id, "org-1", { name: "Free RSVP", priceKobo: 0, capacity: 150 });
    assert.equal(tier.priceKobo, 0);
  });
});

test("S03: an event id that does not exist gives 404 NOT_FOUND", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("POST", "/api/events/no-such-event/tiers", {
      user: "org-1",
      body: { name: "General", priceKobo: 100, capacity: 5 },
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, "NOT_FOUND");
  });
});

test("S03: tier bodies with unknown fields are refused", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const res = await call("POST", `/api/events/${event.id}/tiers`, {
      user: "org-1",
      body: { name: "General", priceKobo: 100, capacity: 5, sold: 3 },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error.message, /sold/);
  });
});

// ---------------------------------------------------------------------------
// S04: publish and unpublish
// ---------------------------------------------------------------------------

test("S04: publishing a draft with a tier makes it public", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    await addTier(call, event.id);

    const res = await call("POST", `/api/events/${event.id}/publish`, { user: "org-1" });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "published");

    const list = await call("GET", "/api/events");
    assert.equal(list.json.events.length, 1);
    assert.equal(list.json.events[0].id, event.id);
  });
});

test("S04: publishing an event with no tiers gives 409 INVALID_STATE and it stays a draft", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const res = await call("POST", `/api/events/${event.id}/publish`, { user: "org-1" });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "INVALID_STATE");

    const shown = await call("GET", `/api/events/${event.id}`, { user: "org-1" });
    assert.equal(shown.json.status, "draft");
    assert.deepEqual((await call("GET", "/api/events")).json, { events: [] });
  });
});

test("S04: unpublishing takes the event off the public list but keeps its bookings", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 2);

    const res = await call("POST", `/api/events/${event.id}/unpublish`, { user: "org-1" });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "draft");
    assert.deepEqual((await call("GET", "/api/events")).json, { events: [] });

    const kept = await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" });
    assert.equal(kept.status, 200);
    assert.equal(kept.json.status, "pending");
  });
});

test("S04: publishing or unpublishing an unknown event gives 404", async () => {
  await withApi({}, async ({ call }) => {
    for (const action of ["publish", "unpublish"]) {
      const res = await call("POST", `/api/events/nope/${action}`, { user: "org-1" });
      assert.equal(res.status, 404);
    }
  });
});

test("S04: publishing twice is harmless, and an unpublished event can be published again", async () => {
  await withApi({}, async ({ call }) => {
    const { event } = await publishedEvent(call);
    assert.equal((await call("POST", `/api/events/${event.id}/publish`, { user: "org-1" })).status, 200);
    await call("POST", `/api/events/${event.id}/unpublish`, { user: "org-1" });
    await publish(call, event.id);
    assert.equal((await call("GET", "/api/events")).json.events.length, 1);
  });
});

// ---------------------------------------------------------------------------
// Ownership: only the organizer can change an event
// ---------------------------------------------------------------------------

test("OWNERSHIP: someone else cannot add tiers, publish or unpublish your event (403)", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call, "org-1");
    await addTier(call, event.id, "org-1");

    const attempts = [
      ["POST", `/api/events/${event.id}/tiers`, { name: "X", priceKobo: 1, capacity: 1 }],
      ["POST", `/api/events/${event.id}/publish`],
      ["POST", `/api/events/${event.id}/unpublish`],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(method, path, { user: "mallory", body });
      assert.equal(res.status, 403, path);
      assert.equal(res.json.error.code, "FORBIDDEN");
    }
    const shown = await call("GET", `/api/events/${event.id}`, { user: "org-1" });
    assert.equal(shown.json.status, "draft");
    assert.equal(shown.json.tiers.length, 1);
  });
});

test("OWNERSHIP: a draft is visible only to its organizer; everyone else gets 404", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call, "org-1");

    assert.equal((await call("GET", `/api/events/${event.id}`, { user: "org-1" })).status, 200);
    assert.equal((await call("GET", `/api/events/${event.id}`, { user: "mallory" })).status, 404);
    assert.equal((await call("GET", `/api/events/${event.id}`)).status, 404);
  });
});

test("a published event is public, with its tiers and seats left", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call);
    await book(call, tier.id, 2);

    const res = await call("GET", `/api/events/${event.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.json.tiers[0].sold, 2);
    assert.equal(res.json.tiers[0].seatsLeft, 1);
  });
});

test("an unknown event id gives 404 on GET", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("GET", "/api/events/no-such-event");
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, "NOT_FOUND");
  });
});
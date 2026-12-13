import { test } from "node:test";
import assert from "node:assert/strict";
import { createFullApp } from "../src/compose.js";
import { createMockApi } from "../public/js/api.js";
import { MOCK_EVENTS } from "../public/js/mockData.js";

// MOCK versus REAL
//
// The pages are built against a mock. If the mock quietly drifts from the real
// server, the pages work in the demo and break the day they are connected
// (Build 7). So this test runs the SAME scenario against BOTH and compares:
// the shape of every answer, the status, and the error code of every failure.
//
// It also contains a "real client": the same five functions as the mock, but
// talking to the real server over HTTP. That is what api.js becomes in Build 7.

const silent = { error() {}, log() {}, warn() {} };

/** A client for the REAL API with the same functions as the mock. */
function realClient(baseUrl, user = "demo-attendee") {
  async function send(method, path, { body, as } = {}) {
    const res = await fetch(baseUrl + path, {
      method,
      headers: { "x-user-id": as ?? user, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) {
      const error = new Error(json.error.message);
      Object.assign(error, { status: res.status, code: json.error.code });
      throw error;
    }
    return json;
  }
  return {
    send,
    listEvents(params = {}) {
      const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      return send("GET", `/api/events?${query}`);
    },
    getEvent: (id) => send("GET", `/api/events/${encodeURIComponent(id)}`),
    createBooking: (input) => send("POST", "/api/bookings", { body: input }),
    pay: ({ reference, paymentToken }) => send("POST", `/api/bookings/${reference}/pay`, { body: { paymentToken } }),
    cancelBooking: ({ reference }) => send("POST", `/api/bookings/${reference}/cancel`),
  };
}

// Put the real server in the same state as the mock data. Returns the real
// client plus a map from each mock tier id to the real one.
async function realWorld() {
  const app = createFullApp({ logger: silent });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  const close = () => new Promise((resolve) => { app.server.closeAllConnections(); app.server.close(resolve); });

  try {
    const organizer = realClient(baseUrl, "org-1");
    const tierIds = new Map();
    const eventIds = new Map();

    for (const event of MOCK_EVENTS) {
      const { id } = await organizer.send("POST", "/api/events", { body: { title: event.title, city: event.city, venue: event.venue, date: event.date } });
      eventIds.set(event.id, id);
      for (const tier of event.tiers) {
        const created = await organizer.send("POST", `/api/events/${id}/tiers`, { body: { name: tier.name, priceKobo: tier.priceKobo, capacity: tier.capacity } });
        tierIds.set(tier.id, created.id);
      }
      // Seats can only be booked on a PUBLISHED event, so publish first...
      await organizer.send("POST", `/api/events/${id}/publish`);
      // ...then reproduce how many seats are already sold (10 tickets at a time at most).
      for (const tier of event.tiers) {
        for (let left = tier.sold; left > 0; left -= 10) {
          await organizer.send("POST", "/api/bookings", { as: "seed-user", body: { tierId: tierIds.get(tier.id), quantity: Math.min(10, left) } });
        }
      }
    }
    return { client: realClient(baseUrl), tierIds, eventIds, close };
  } catch (error) {
    await close(); // never leave a server running if the setup failed
    throw error;
  }
}

// What happened, in a form that can be compared: the value, or the status and code of the failure.
async function outcome(run) {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, status: error.status, code: error.code, message: error.message };
  }
}

const keys = (object) => Object.keys(object).sort();
const summaryFields = (e) => ({ title: e.title, city: e.city, venue: e.venue, date: e.date, status: e.status, tierCount: e.tierCount, cheapestPriceKobo: e.cheapestPriceKobo, seatsLeft: e.seatsLeft });

async function withBoth(run) {
  const real = await realWorld();
  try {
    await run({ mock: createMockApi(), real: real.client, tierIds: real.tierIds, eventIds: real.eventIds });
  } finally {
    await real.close();
  }
}

// ---------------------------------------------------------------------------

test("PARITY: searching, filtering and sorting give the same events in the same order", async () => {
  await withBoth(async ({ mock, real }) => {
    const searches = [
      {}, { q: "sql" }, { q: "YABA" }, { q: "workshop" }, { city: "lagos" }, { city: "Port Harcourt" },
      { maxPriceKobo: 500_000, sort: "price" }, { maxPriceKobo: 0 }, { sort: "availability" }, { sort: "price" }, { sort: "date" },
      { onlyAvailable: true }, { onlyAvailable: true, sort: "availability" },
      { from: "2027-03-01" }, { to: "2027-02-20" }, { from: "2027-02-12", to: "2027-02-12" }, { to: "2027-02-12T17:00:00Z" },
      { q: "zzz" }, { q: "lagos", city: "lagos", maxPriceKobo: 4_000_000, sort: "price" },
    ];
    for (const params of searches) {
      const a = await mock.listEvents(params);
      const b = await real.listEvents(params);
      assert.deepEqual(a.events.map(summaryFields), b.events.map(summaryFields), `search ${JSON.stringify(params)}`);
      if (a.events.length > 0) assert.deepEqual(keys(a.events[0]), keys(b.events[0]), "the same fields");
    }
  });
});

test("PARITY: a bad search is refused with the same status and code", async () => {
  await withBoth(async ({ mock, real }) => {
    const bad = [
      { maxPriceKobo: 10.5 }, { maxPriceKobo: -1 }, { maxPriceKobo: "abc" }, { sort: "popularity" }, { from: "2026-02-30" },
      { to: "12/05/2026" }, { from: "2027-05-01", to: "2027-01-01" }, { onlyAvailable: "yes" }, { bogus: "x" },
    ];
    for (const params of bad) {
      const a = await outcome(() => mock.listEvents(params));
      const b = await outcome(() => real.listEvents(params));
      assert.equal(a.ok, false, `mock should refuse ${JSON.stringify(params)}`);
      assert.deepEqual({ status: a.status, code: a.code }, { status: b.status, code: b.code }, JSON.stringify(params));
    }
  });
});

test("PARITY: one event has the same fields and the same values, tier by tier", async () => {
  await withBoth(async ({ mock, real, eventIds }) => {
    for (const mockEvent of MOCK_EVENTS) {
      const a = await mock.getEvent(mockEvent.id);
      const b = await real.getEvent(eventIds.get(mockEvent.id));
      assert.deepEqual(keys(a), keys(b), `event fields of ${mockEvent.title}`);
      const strip = (e) => ({ ...e, id: null, tiers: e.tiers.map((t) => ({ ...t, id: null, eventId: null })) });
      assert.deepEqual(strip(a), strip(b), mockEvent.title);
      assert.deepEqual(keys(a.tiers[0]), keys(b.tiers[0]));
    }
    const a = await outcome(() => mock.getEvent("no-such-event"));
    const b = await outcome(() => real.getEvent("no-such-event"));
    assert.deepEqual({ status: a.status, code: a.code }, { status: b.status, code: b.code });
    assert.equal(a.status, 404);
  });
});

test("PARITY: booking gives the same fields, totals and statuses", async () => {
  await withBoth(async ({ mock, real, tierIds }) => {
    const tier = "evt-sql-standard";
    const a = await mock.createBooking({ tierId: tier, quantity: 2 });
    const b = await real.createBooking({ tierId: tierIds.get(tier), quantity: 2 });
    assert.deepEqual(keys(a), keys(b), "the same fields");
    for (const booking of [a, b]) {
      assert.equal(booking.status, "pending");
      assert.equal(booking.totalKobo, 5_000_000);
      assert.equal(booking.quantity, 2);
      assert.match(booking.reference, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.ok(!Number.isNaN(Date.parse(booking.createdAt)));
    }
    const seats = async (client, id) => (await client.getEvent(id)).tiers.find((t) => t.name === "Standard").seatsLeft;
    assert.equal(await seats(mock, "evt-sql"), 1);
    assert.equal(await seats(real, (await real.getEvent(b.eventId)).id), 1);
  });
});

test("PARITY: every way a booking can fail gives the same status, code and (for SOLD_OUT) the same words", async () => {
  await withBoth(async ({ mock, real, tierIds }) => {
    const cases = [
      ["a sold-out tier", { tierId: "evt-sql-student", quantity: 1 }],
      ["too many for what is left", { tierId: "evt-sql-standard", quantity: 4 }],
      ["a sold-out event", { tierId: "evt-rust-night-general", quantity: 1 }],
      ["quantity 0", { tierId: "evt-sql-standard", quantity: 0 }],
      ["quantity 11", { tierId: "evt-sql-standard", quantity: 11 }],
      ["quantity 1.5", { tierId: "evt-sql-standard", quantity: 1.5 }],
      ["quantity as text", { tierId: "evt-sql-standard", quantity: "2" }],
      ["no quantity", { tierId: "evt-sql-standard" }],
      ["an unknown field", { tierId: "evt-sql-standard", quantity: 1, totalKobo: 1 }],
      ["an unknown tier", { tierId: "no-such-tier", quantity: 1 }],
      ["no tier", { quantity: 1 }],
    ];
    for (const [label, input] of cases) {
      const a = await outcome(() => mock.createBooking(input));
      const b = await outcome(() => real.createBooking({ ...input, tierId: tierIds.get(input.tierId) ?? input.tierId }));
      assert.equal(a.ok, false, `mock should refuse: ${label}`);
      assert.deepEqual({ status: a.status, code: a.code }, { status: b.status, code: b.code }, label);
      if (a.code === "SOLD_OUT") assert.equal(a.message, b.message, `${label}: the same words`);
    }
  });
});

test("PARITY: paying behaves the same: success, decline and retry, twice, cancelled, card number, free", async () => {
  await withBoth(async ({ mock, real, tierIds }) => {
    const book = async (tier, quantity) => [
      await mock.createBooking({ tierId: tier, quantity }),
      await real.createBooking({ tierId: tierIds.get(tier), quantity }),
    ];
    const bothPay = async ([a, b], token) => [
      await outcome(() => mock.pay({ reference: a.reference, paymentToken: token })),
      await outcome(() => real.pay({ reference: b.reference, paymentToken: token })),
    ];
    const same = ([a, b], label) => {
      assert.equal(a.ok, b.ok, `${label}: both succeed or both fail`);
      if (a.ok) assert.deepEqual(keys(a.value), keys(b.value), `${label}: the same fields`);
      else assert.deepEqual({ status: a.status, code: a.code }, { status: b.status, code: b.code }, label);
    };

    const pair = await book("evt-hackathon-participant", 2);
    const [dA, dB] = await bothPay(pair, "tok_declined");
    same([dA, dB], "declined");
    assert.equal(dA.code, "PAYMENT_DECLINED");
    assert.equal(dA.status, 402);
    const stillPending = [await mock.pay({ reference: "ZZZZ-ZZZZ", paymentToken: "tok_success" }).catch((e) => e), null];
    assert.equal(stillPending[0].status, 404);

    const [okA, okB] = await bothPay(pair, "tok_success");
    same([okA, okB], "retry after a decline");
    assert.equal(okA.value.status, "paid");
    assert.equal(okB.value.status, "paid");
    assert.equal(okA.value.reference, pair[0].reference);
    assert.equal(okA.value.totalKobo, okB.value.totalKobo);
    assert.match(okA.value.chargeId, /^ch_/);
    assert.match(okB.value.chargeId, /^ch_/);

    same(await bothPay(pair, "tok_success"), "paying twice");

    const cancelled = await book("evt-hackathon-participant", 1);
    await mock.cancelBooking({ reference: cancelled[0].reference });
    await real.cancelBooking({ reference: cancelled[1].reference });
    same(await bothPay(cancelled, "tok_success"), "paying a cancelled booking");

    const card = await book("evt-hackathon-participant", 1);
    same(await bothPay(card, "4242424242424242"), "a card number");
    same(await bothPay(card, "tok_unknown"), "an unrecognised token");
    same(await bothPay(card, ""), "an empty token");

    const free = await book("evt-data-abuja-free", 2);
    const [fA, fB] = await bothPay(free, "tok_success");
    same([fA, fB], "a free booking");
    assert.equal(fA.value.chargeId, null);
    assert.equal(fB.value.chargeId, null);

    same([await outcome(() => mock.pay({ reference: "ZZZZ-ZZZZ", paymentToken: "tok_success" })), await outcome(() => real.pay({ reference: "ZZZZ-ZZZZ", paymentToken: "tok_success" }))], "an unknown reference");
  });
});

test("PARITY: cancelling behaves the same: unpaid, twice, paid, unknown, and the seats come back", async () => {
  await withBoth(async ({ mock, real, tierIds }) => {
    const tier = "evt-kano-mobile-student";
    const a = await mock.createBooking({ tierId: tier, quantity: 3 });
    const b = await real.createBooking({ tierId: tierIds.get(tier), quantity: 3 });

    const [ca, cb] = [await mock.cancelBooking({ reference: a.reference }), await real.cancelBooking({ reference: b.reference })];
    assert.deepEqual(keys(ca), keys(cb));
    assert.equal(ca.status, "cancelled");
    assert.equal(cb.status, "cancelled");

    const again = [await outcome(() => mock.cancelBooking({ reference: a.reference })), await outcome(() => real.cancelBooking({ reference: b.reference }))];
    assert.deepEqual({ status: again[0].status, code: again[0].code }, { status: again[1].status, code: again[1].code });
    assert.equal(again[0].code, "ALREADY_CANCELLED");

    const paidA = await mock.createBooking({ tierId: tier, quantity: 1 });
    const paidB = await real.createBooking({ tierId: tierIds.get(tier), quantity: 1 });
    await mock.pay({ reference: paidA.reference, paymentToken: "tok_success" });
    await real.pay({ reference: paidB.reference, paymentToken: "tok_success" });
    const paid = [await outcome(() => mock.cancelBooking({ reference: paidA.reference })), await outcome(() => real.cancelBooking({ reference: paidB.reference }))];
    assert.deepEqual({ status: paid[0].status, code: paid[0].code }, { status: paid[1].status, code: paid[1].code });
    assert.equal(paid[0].code, "INVALID_STATE");

    const unknown = [await outcome(() => mock.cancelBooking({ reference: "ZZZZ-ZZZZ" })), await outcome(() => real.cancelBooking({ reference: "ZZZZ-ZZZZ" }))];
    assert.deepEqual({ status: unknown[0].status, code: unknown[0].code }, { status: unknown[1].status, code: unknown[1].code });
  });
});

test("PARITY: after the same bookings, both worlds agree on every seat count", async () => {
  await withBoth(async ({ mock, real, tierIds }) => {
    const plan = [["evt-sql-standard", 3], ["evt-lagos-js-free", 10], ["evt-ph-cloud-premium", 1], ["evt-devcon-addon", 2], ["evt-kano-mobile-student", 7]];
    for (const [tier, quantity] of plan) {
      await mock.createBooking({ tierId: tier, quantity });
      await real.createBooking({ tierId: tierIds.get(tier), quantity });
    }
    const a = (await mock.listEvents({ sort: "date" })).events.map(summaryFields);
    const b = (await real.listEvents({ sort: "date" })).events.map(summaryFields);
    assert.deepEqual(a, b);
  });
});
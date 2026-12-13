import { test } from "node:test";
import assert from "node:assert/strict";
import { createMockApi, ApiError, SEAT_HOLD_SECONDS } from "../public/js/api.js";
import { MOCK_EVENTS } from "../public/js/mockData.js";

const reject = (promise, status, code) =>
  assert.rejects(promise, (e) => e instanceof ApiError && e.status === status && e.code === code, `expected ${status} ${code}`);

function clock(start = Date.parse("2027-01-10T10:00:00.000Z")) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

function fakeStorage() {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), data };
}

test("MOCK DATA: the fake data covers every screen state (so none is untested)", () => {
  const tiers = MOCK_EVENTS.flatMap((e) => e.tiers);
  assert.ok(tiers.some((t) => t.sold === t.capacity), "a sold-out tier");
  assert.ok(MOCK_EVENTS.some((e) => e.tiers.every((t) => t.sold === t.capacity)), "a sold-out event");
  assert.ok(MOCK_EVENTS.some((e) => e.tiers.some((t) => t.sold === t.capacity) && e.tiers.some((t) => t.sold < t.capacity)), "a sold-out tier inside an event that still has seats");
  assert.ok(tiers.some((t) => t.capacity - t.sold === 1), "a tier with exactly 1 seat left");
  assert.ok(tiers.some((t) => t.priceKobo === 0), "a free tier");
  assert.ok(new Set(MOCK_EVENTS.map((e) => e.city)).size >= 4, "several cities");
  assert.ok(MOCK_EVENTS.some((a, i) => MOCK_EVENTS.some((b, j) => i !== j && a.date === b.date)), "two events at the same moment");
  assert.ok(MOCK_EVENTS.every((e) => e.status === "published"));
  assert.ok(tiers.every((t) => Number.isInteger(t.priceKobo) && t.sold <= t.capacity), "prices are whole kobo and nothing is oversold");
  assert.equal(new Set(tiers.map((t) => t.id)).size, tiers.length, "tier ids are unique");
});

test("LIST: returns summaries in the real API's shape", async () => {
  const { events } = await createMockApi().listEvents();
  assert.equal(events.length, 8);
  assert.deepEqual(Object.keys(events[0]).sort(), ["cheapestPriceKobo", "city", "date", "id", "seatsLeft", "status", "tierCount", "title", "venue"]);
});

test("LIST: search, city, price, availability and dates all work, and the default sort is by date", async () => {
  const api = createMockApi();
  const names = async (p) => (await api.listEvents(p)).events.map((e) => e.title);
  assert.deepEqual(await names({ q: "SQL" }), ["Intro to SQL Workshop"]);
  assert.deepEqual(await names({ q: "yaba" }), ["Lagos JavaScript Meetup", "Rust Systems Night"], "matches the venue; same time sorts by title");
  assert.deepEqual(await names({ city: "kano" }), ["Kano Mobile Dev Summit"]);
  assert.equal((await names({ maxPriceKobo: 0 })).length, 3, "only free events");
  assert.ok(!(await names({ onlyAvailable: true })).includes("Rust Systems Night"));
  assert.deepEqual(await names({ from: "2027-04-01", to: "2027-04-30" }), ["Abuja Data and AI Meetup", "Port Harcourt Cloud Day"]);
  assert.deepEqual(await names({ to: "2027-02-12" }), ["Lagos JavaScript Meetup", "Rust Systems Night"], "a date-only 'to' is the whole day");
  assert.equal((await names({})).at(0), "Lagos JavaScript Meetup");
});

test("LIST: blank values mean 'no filter', like an empty search box", async () => {
  const { events } = await createMockApi().listEvents({ q: "", city: "", maxPriceKobo: "", sort: "" });
  assert.equal(events.length, 8);
});

test("LIST: bad input is a 400 VALIDATION, exactly as the real API does it", async () => {
  const api = createMockApi();
  for (const bad of [{ maxPriceKobo: 10.5 }, { maxPriceKobo: -1 }, { maxPriceKobo: "abc" }, { sort: "popularity" }, { from: "2026-02-30" }, { to: "12/05/2026" }, { from: "2027-05-01", to: "2027-01-01" }, { onlyAvailable: "yes" }, { bogus: "x" }, { q: 5 }]) {
    await reject(api.listEvents(bad), 400, "VALIDATION");
  }
});

test("GET EVENT: has its tiers with seats left, and an unknown id is a 404", async () => {
  const api = createMockApi();
  const event = await api.getEvent("evt-sql");
  assert.equal(event.tiers.length, 2);
  assert.deepEqual(Object.keys(event.tiers[0]).sort(), ["capacity", "eventId", "id", "name", "priceKobo", "seatsLeft", "sold"]);
  assert.equal(event.tiers[0].seatsLeft, 0);
  assert.equal(event.tiers[1].seatsLeft, 3);
  await reject(api.getEvent("nope"), 404, "NOT_FOUND");
});

test("BOOK: a pending booking in the real API's shape, and the seats go down", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 2 });
  assert.equal(booking.status, "pending");
  assert.equal(booking.totalKobo, 5_000_000);
  assert.match(booking.reference, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.deepEqual(Object.keys(booking).sort(), ["createdAt", "eventId", "id", "quantity", "reference", "status", "tierId", "totalKobo", "userId"]);
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 1);
});

test("BOOK: a sold-out tier is refused with SOLD_OUT and the same words as the real API", async () => {
  const api = createMockApi();
  await assert.rejects(api.createBooking({ tierId: "evt-sql-student", quantity: 1 }), (e) => e.status === 409 && e.code === "SOLD_OUT" && e.message === '"Student" is sold out');
  await assert.rejects(api.createBooking({ tierId: "evt-sql-standard", quantity: 4 }), (e) => e.code === "SOLD_OUT" && e.message === 'Only 3 seat(s) left in "Standard", you asked for 4');
});

test("BOOK: bad quantities, unknown tiers and unknown fields are refused", async () => {
  const api = createMockApi();
  for (const quantity of [0, -1, 11, 1.5, "2", null, undefined]) await reject(api.createBooking({ tierId: "evt-sql-standard", quantity }), 400, "VALIDATION");
  await reject(api.createBooking({ tierId: "nope", quantity: 1 }), 404, "NOT_FOUND");
  await reject(api.createBooking({ tierId: "", quantity: 1 }), 400, "VALIDATION");
  await reject(api.createBooking({ tierId: "evt-sql-standard", quantity: 1, totalKobo: 1 }), 400, "VALIDATION");
  await reject(api.createBooking(null), 400, "VALIDATION");
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3, "nothing was booked");
});

test("BOOK: the very last seat can be booked once, and no more", async () => {
  const api = createMockApi();
  await api.createBooking({ tierId: "evt-ph-cloud-premium", quantity: 1 });
  await reject(api.createBooking({ tierId: "evt-ph-cloud-premium", quantity: 1 }), 409, "SOLD_OUT");
});

test("PAY: success makes it paid; the booking code is the one it already had", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  const paid = await api.pay({ reference: booking.reference, paymentToken: "tok_success" });
  assert.equal(paid.status, "paid");
  assert.equal(paid.reference, booking.reference);
  assert.match(paid.chargeId, /^ch_/);
  assert.ok(paid.paidAt);
});

test("PAY: a declined card is a 402, the booking stays pending, and trying again works", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  await reject(api.pay({ reference: booking.reference, paymentToken: "tok_declined" }), 402, "PAYMENT_DECLINED");
  await reject(api.pay({ reference: booking.reference, paymentToken: "tok_whatever" }), 402, "PAYMENT_DECLINED");
  assert.equal((await api.pay({ reference: booking.reference, paymentToken: "tok_success" })).status, "paid");
});

test("PAY: paying twice, or paying a cancelled booking, is INVALID_TRANSITION", async () => {
  const api = createMockApi();
  const a = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  await api.pay({ reference: a.reference, paymentToken: "tok_success" });
  await reject(api.pay({ reference: a.reference, paymentToken: "tok_success" }), 409, "INVALID_TRANSITION");
  const b = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  await api.cancelBooking({ reference: b.reference });
  await reject(api.pay({ reference: b.reference, paymentToken: "tok_success" }), 409, "INVALID_TRANSITION");
});

test("PAY: a card number is refused and never repeated back", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  await assert.rejects(api.pay({ reference: booking.reference, paymentToken: "4242424242424242" }), (e) => e.code === "VALIDATION" && !e.message.includes("4242424242424242"));
  await reject(api.pay({ reference: "ZZZZ-ZZZZ", paymentToken: "tok_success" }), 404, "NOT_FOUND");
});

test("PAY: a free booking is paid without a charge", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-data-abuja-free", quantity: 2 });
  const paid = await api.pay({ reference: booking.reference, paymentToken: "tok_declined" }); // a declined card cannot matter: nothing is charged
  assert.equal(paid.status, "paid");
  assert.equal(paid.chargeId, null);
});

test("PAY: the reference works in any capitals", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  assert.equal((await api.pay({ reference: ` ${booking.reference.toLowerCase()} `, paymentToken: "tok_success" })).status, "paid");
});

test("CANCEL: an unpaid booking is cancelled and the seats come back; twice and paid are refused", async () => {
  const api = createMockApi();
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 2 });
  assert.equal((await api.cancelBooking({ reference: booking.reference })).status, "cancelled");
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3);
  await reject(api.cancelBooking({ reference: booking.reference }), 409, "ALREADY_CANCELLED");
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3, "not released twice");

  const paid = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  await api.pay({ reference: paid.reference, paymentToken: "tok_success" });
  await reject(api.cancelBooking({ reference: paid.reference }), 409, "INVALID_STATE");
  await reject(api.cancelBooking({ reference: "ZZZZ-ZZZZ" }), 404, "NOT_FOUND");
});

test("HOLD: seats are held for 10 minutes, then released, and the booking can no longer be paid", async () => {
  assert.equal(SEAT_HOLD_SECONDS, 600);
  const time = clock();
  const api = createMockApi({ now: time.now });
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 3 });
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 0);

  time.advance(599_000);
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 0, "still held after 9 minutes 59 seconds");
  time.advance(1_000);
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3, "released at 10 minutes");
  await reject(api.pay({ reference: booking.reference, paymentToken: "tok_success" }), 409, "INVALID_TRANSITION");
});

test("HOLD: a PAID booking is never released by time", async () => {
  const time = clock();
  const api = createMockApi({ now: time.now });
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 3 });
  await api.pay({ reference: booking.reference, paymentToken: "tok_success" });
  time.advance(3_600_000);
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 0);
});

test("HOLD: the length can be changed, and the page can ask what it is", async () => {
  assert.equal(createMockApi({ holdSeconds: 15 }).getHoldSeconds(), 15);
  assert.equal(createMockApi().getHoldSeconds(), 600);
});

test("PURE: what the mock hands out is a copy, so changing it changes nothing", async () => {
  const api = createMockApi();
  const event = await api.getEvent("evt-sql");
  event.tiers[1].sold = 0;
  event.title = "hacked";
  assert.equal((await api.getEvent("evt-sql")).title, "Intro to SQL Workshop");
  assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3);
  assert.equal(MOCK_EVENTS[2].tiers[1].sold, 12, "and the original data is untouched");
});

test("MOCK: two mock APIs do not share state", async () => {
  const a = createMockApi();
  const b = createMockApi();
  await a.createBooking({ tierId: "evt-sql-standard", quantity: 3 });
  assert.equal((await b.getEvent("evt-sql")).tiers[1].seatsLeft, 3);
});

test("STORAGE: bookings survive going to another page (saved), and Reset puts the fake data back", async () => {
  const storage = fakeStorage();
  const first = createMockApi({ storage });
  const booking = await first.createBooking({ tierId: "evt-sql-standard", quantity: 2 });

  const second = createMockApi({ storage }); // a new page load in the same tab
  assert.equal((await second.getEvent("evt-sql")).tiers[1].seatsLeft, 1);
  assert.equal((await second.pay({ reference: booking.reference, paymentToken: "tok_success" })).status, "paid");

  await second.resetMockData();
  assert.equal((await second.getEvent("evt-sql")).tiers[1].seatsLeft, 3);
  assert.equal(storage.data.size, 0);
  await reject(second.pay({ reference: booking.reference, paymentToken: "tok_success" }), 404, "NOT_FOUND");
});

test("STORAGE: damaged or hostile saved data is ignored, never trusted", async () => {
  for (const junk of ["not json", "null", '"text"', "[]", '{"sold":{"evt-sql-standard":-5},"bookings":"x"}', '{"sold":{"evt-sql-standard":999},"bookings":[{"reference":5}]}', '{"sold":{"nope":1}}']) {
    const storage = fakeStorage();
    storage.setItem("devsassemble.mock.v1", junk);
    const api = createMockApi({ storage });
    assert.equal((await api.getEvent("evt-sql")).tiers[1].seatsLeft, 3, junk);
  }
});

test("STORAGE: if saving fails (storage full or blocked) the demo still works", async () => {
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("blocked"); } };
  const api = createMockApi({ storage: broken });
  const booking = await api.createBooking({ tierId: "evt-sql-standard", quantity: 1 });
  assert.equal(booking.status, "pending");
  await api.resetMockData();
});

test("LATENCY: a slow mock really waits (so loading states can be seen)", async () => {
  const api = createMockApi({ latencyMs: 40 });
  const start = Date.now();
  await api.listEvents();
  assert.ok(Date.now() - start >= 35);
});

test("ERRORS: an ApiError carries status, code and message, like the real error body", () => {
  const error = new ApiError(409, "SOLD_OUT", "gone");
  assert.equal(error.status, 409);
  assert.equal(error.code, "SOLD_OUT");
  assert.equal(error.message, "gone");
  assert.ok(error instanceof Error);
});
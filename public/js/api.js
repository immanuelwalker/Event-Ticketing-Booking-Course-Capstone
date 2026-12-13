import { MOCK_EVENTS } from "./mockData.js";
import { MAX_TICKETS_PER_BOOKING } from "./logic.js";

// THE ONLY FILE THAT KNOWS WHERE DATA COMES FROM.
//
// The pages call these functions and never touch fetch() themselves:
//
//     listEvents(filters)  getEvent(id)  createBooking({tierId, quantity})
//     pay({reference, paymentToken})  cancelBooking({reference})
//
// Each returns a promise with the SAME SHAPE as the real API in
// docs/api-examples.md, and a failure is an ApiError carrying the same
// { status, code, message } as the real error body. Today the answers come
// from fake data (below). In Build 7 the body of these functions becomes
// fetch() calls to the real server, and the pages do not change at all.
//
// The mock copies the real rules where a screen needs them (published only,
// sold out, a declined card, seats held for a while). That is deliberate:
// pages built against a fantasy break the moment they meet the real thing.
// test/frontend.parity.test.js runs the mock and the REAL API through the
// same scenario and compares them.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** How long seats are held for an unpaid booking. Build 8 moves this to the server. */
export const SEAT_HOLD_SECONDS = 600;

const fail = (status, code, message) => {
  throw new ApiError(status, code, message);
};

const REFERENCE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0, O, 1, I or L
const PAYMENT_TOKEN = /^tok_[a-z0-9_]{1,40}$/;
const STORAGE_KEY = "devsassemble.mock.v1";

function randomValues(count) {
  const bytes = new Uint8Array(count);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}
const newReference = () => {
  const chars = [...randomValues(8)].map((b) => REFERENCE_ALPHABET[b % REFERENCE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
};
const newId = () => [...randomValues(8)].map((b) => b.toString(16).padStart(2, "0")).join("");

// A small copy of the server's strict date rules (src/domain/dates.js).
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function parseDate(value, name) {
  const match = typeof value === "string" ? DATE_ONLY.exec(value) ?? DATE_TIME.exec(value) : null;
  if (match) {
    const [year, month, day] = [match[1], match[2], match[3]].map(Number);
    const probe = new Date(0);
    probe.setUTCFullYear(year, month - 1, day);
    if (probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day) {
      return { ms: new Date(value).getTime(), dateOnly: DATE_ONLY.test(value) };
    }
  }
  fail(400, "VALIDATION", `${name} must be a real date like 2026-12-05 or 2026-12-05T17:00:00+01:00`);
}

/**
 * Build a mock API. Everything it needs comes in as an argument, so tests can
 * control time and start from clean data.
 */
export function createMockApi({
  events = MOCK_EVENTS,
  now = () => Date.now(),
  latencyMs = 0,
  holdSeconds = SEAT_HOLD_SECONDS,
  storage = null,
} = {}) {
  let tiers; // id -> tier
  let eventList; // events, in order
  let bookings; // reference -> booking

  function build() {
    tiers = new Map();
    bookings = new Map();
    eventList = structuredClone(events).map(({ tiers: eventTiers, ...rest }) => {
      for (const t of eventTiers) tiers.set(t.id, t);
      return { ...rest, tierIds: eventTiers.map((t) => t.id) };
    });
  }

  function save() {
    if (!storage) return;
    try {
      storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          sold: Object.fromEntries([...tiers].map(([id, t]) => [id, t.sold])),
          bookings: [...bookings.values()],
        }),
      );
    } catch {
      /* storage full or blocked: the demo still works, it just forgets on reload */
    }
  }

  function restore() {
    if (!storage) return;
    try {
      const saved = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
      if (!saved || typeof saved !== "object") return;
      for (const [id, sold] of Object.entries(saved.sold ?? {})) {
        const t = tiers.get(id);
        if (t && Number.isInteger(sold) && sold >= 0 && sold <= t.capacity) t.sold = sold;
      }
      for (const b of Array.isArray(saved.bookings) ? saved.bookings : []) {
        if (b && typeof b.reference === "string" && tiers.has(b.tierId)) bookings.set(b.reference, b);
      }
    } catch {
      /* corrupted data: ignore it and start fresh */
    }
  }

  build();
  restore();

  const delay = () => (latencyMs > 0 ? new Promise((resolve) => setTimeout(resolve, latencyMs)) : Promise.resolve());

  // Seats are only held for a while. A pending booking older than that is
  // cancelled and its seats go back (the same idea Build 8 builds on the server).
  function expireStale() {
    let changed = false;
    for (const b of bookings.values()) {
      if (b.status === "pending" && Date.parse(b.createdAt) + holdSeconds * 1000 <= now()) {
        b.status = "cancelled";
        tiers.get(b.tierId).sold -= b.quantity;
        changed = true;
      }
    }
    if (changed) save();
  }

  const seatsLeft = (t) => t.capacity - t.sold;
  const describeTier = (t) => ({ ...t, seatsLeft: seatsLeft(t) });
  const tiersOf = (e) => e.tierIds.map((id) => tiers.get(id));

  function summarise(e) {
    const list = tiersOf(e);
    return {
      id: e.id, title: e.title, city: e.city, venue: e.venue, date: e.date, status: e.status,
      tierCount: list.length,
      cheapestPriceKobo: list.length === 0 ? null : Math.min(...list.map((t) => t.priceKobo)),
      seatsLeft: list.reduce((total, t) => total + seatsLeft(t), 0),
    };
  }

  const findBooking = (reference) => {
    const found = bookings.get(String(reference ?? "").trim().toUpperCase());
    if (!found) fail(404, "NOT_FOUND", "No booking with that reference");
    return found;
  };

  // ----- the public functions -----

  async function listEvents(params = {}) {
    await delay();
    expireStale();

    const known = ["q", "city", "from", "to", "maxPriceKobo", "onlyAvailable", "sort"];
    for (const name of Object.keys(params)) {
      if (!known.includes(name)) fail(400, "VALIDATION", `Unknown search option "${name.slice(0, 40)}". Allowed: ${known.join(", ")}`);
    }
    // A blank value means "no filter", like an empty search box.
    const p = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined && v !== null));

    for (const name of ["q", "city"]) {
      if (name in p && typeof p[name] !== "string") fail(400, "VALIDATION", `${name} must be text`);
    }
    const q = p.q?.trim().toLowerCase() || null;
    const city = p.city?.trim().toLowerCase() || null;

    const fromMs = "from" in p ? parseDate(p.from, "from").ms : null;
    let toMs = null;
    if ("to" in p) {
      const { ms, dateOnly } = parseDate(p.to, "to");
      toMs = dateOnly ? ms + 24 * 3600 * 1000 - 1 : ms; // a date-only "to" is the whole day
    }
    if (fromMs !== null && toMs !== null && fromMs > toMs) fail(400, "VALIDATION", "from must not be after to");

    let maxPrice = p.maxPriceKobo;
    if (typeof maxPrice === "string" && /^\d+$/.test(maxPrice)) maxPrice = Number(maxPrice);
    if ("maxPriceKobo" in p && (!Number.isInteger(maxPrice) || maxPrice < 0)) {
      fail(400, "VALIDATION", "maxPriceKobo must be a whole number of kobo, 0 or more");
    }

    let onlyAvailable = p.onlyAvailable ?? false;
    if (onlyAvailable === "true") onlyAvailable = true;
    if (onlyAvailable === "false") onlyAvailable = false;
    if (typeof onlyAvailable !== "boolean") fail(400, "VALIDATION", "onlyAvailable must be true or false");

    const sort = p.sort ?? "date";
    if (!["date", "price", "availability"].includes(sort)) {
      fail(400, "VALIDATION", `sortBy must be one of: date, price, availability (got ${String(sort).slice(0, 20)})`);
    }

    const matches = eventList
      .filter((e) => e.status === "published")
      .map(summarise)
      .filter((s) => {
        if (q && !`${s.title}\n${s.venue}`.toLowerCase().includes(q)) return false;
        if (city && s.city.trim().toLowerCase() !== city) return false;
        const when = Date.parse(s.date);
        if (fromMs !== null && when < fromMs) return false;
        if (toMs !== null && when > toMs) return false;
        if (maxPrice !== undefined && (s.cheapestPriceKobo === null || s.cheapestPriceKobo > maxPrice)) return false;
        if (onlyAvailable && s.seatsLeft <= 0) return false;
        return true;
      });

    // Ties always fall back to title, then id, so the order never jumps around.
    const text = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
    const tie = (a, b) => text(a.title, b.title) || text(a.id, b.id);
    const order = {
      date: (a, b) => Date.parse(a.date) - Date.parse(b.date) || tie(a, b),
      price: (a, b) => {
        if ((a.cheapestPriceKobo === null) !== (b.cheapestPriceKobo === null)) return a.cheapestPriceKobo === null ? 1 : -1;
        return (a.cheapestPriceKobo ?? 0) - (b.cheapestPriceKobo ?? 0) || tie(a, b);
      },
      availability: (a, b) => b.seatsLeft - a.seatsLeft || tie(a, b),
    }[sort];

    return { events: matches.sort(order) };
  }

  async function getEvent(id) {
    await delay();
    expireStale();
    const found = eventList.find((e) => e.id === id && e.status === "published");
    if (!found) fail(404, "NOT_FOUND", `No event with id ${String(id).slice(0, 60)}`);
    const { tierIds, ...rest } = found;
    return structuredClone({ ...rest, tiers: tiersOf(found).map(describeTier) });
  }

  async function createBooking(input) {
    await delay();
    expireStale();
    if (input === null || typeof input !== "object" || Array.isArray(input)) fail(400, "VALIDATION", "booking must be a JSON object");
    for (const name of Object.keys(input)) {
      if (!["tierId", "quantity"].includes(name)) fail(400, "VALIDATION", `booking has an unknown field "${name.slice(0, 40)}". Allowed: tierId, quantity`);
    }
    if (typeof input.tierId !== "string" || input.tierId.trim() === "") fail(400, "VALIDATION", "tierId must be a non-empty text value");
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > MAX_TICKETS_PER_BOOKING) {
      fail(400, "VALIDATION", `quantity must be a whole number from 1 to ${MAX_TICKETS_PER_BOOKING}`);
    }

    const t = tiers.get(input.tierId);
    if (!t) fail(404, "NOT_FOUND", `No ticket tier with id ${input.tierId.slice(0, 60)}`);

    // Reserving is one step with no gap in it, like the real atomic UPDATE.
    if (input.quantity > seatsLeft(t)) {
      fail(409, "SOLD_OUT", seatsLeft(t) === 0 ? `"${t.name}" is sold out` : `Only ${seatsLeft(t)} seat(s) left in "${t.name}", you asked for ${input.quantity}`);
    }
    t.sold += input.quantity;

    const booking = {
      id: newId(),
      reference: newReference(),
      eventId: t.eventId,
      tierId: t.id,
      userId: "demo-attendee",
      quantity: input.quantity,
      totalKobo: t.priceKobo * input.quantity,
      status: "pending",
      createdAt: new Date(now()).toISOString(),
    };
    bookings.set(booking.reference, booking);
    save();
    return structuredClone(booking);
  }

  async function pay(input) {
    await delay();
    expireStale();
    if (input === null || typeof input !== "object") fail(400, "VALIDATION", "payment must be a JSON object");
    if (typeof input.paymentToken !== "string" || !PAYMENT_TOKEN.test(input.paymentToken)) {
      fail(400, "VALIDATION", 'paymentToken must be a payment token such as "tok_success". Never send a card number');
    }
    const booking = findBooking(input.reference);

    if (booking.status !== "pending") {
      fail(409, "INVALID_TRANSITION", `A ${booking.status} booking cannot become paid`);
    }

    let chargeId = null;
    if (booking.totalKobo > 0) {
      if (input.paymentToken !== "tok_success") {
        const reason = input.paymentToken === "tok_declined" ? "card_declined" : "unknown_token";
        fail(402, "PAYMENT_DECLINED", `The payment was declined (${reason}). The booking is still pending, so you can try again`);
      }
      chargeId = `ch_${newId()}`;
    }

    booking.status = "paid";
    booking.paidAt = new Date(now()).toISOString();
    booking.chargeId = chargeId;
    save();
    return structuredClone(booking);
  }

  async function cancelBooking(input) {
    await delay();
    expireStale();
    const booking = findBooking(input?.reference);
    if (booking.status === "cancelled") fail(409, "ALREADY_CANCELLED", `Booking ${booking.reference} is already cancelled`);
    if (booking.status !== "pending") {
      fail(409, "INVALID_STATE", "Only unpaid bookings can be cancelled for now. Cancelling a paid booking, with a refund, comes in Build 8");
    }
    booking.status = "cancelled";
    tiers.get(booking.tierId).sold -= booking.quantity;
    save();
    return structuredClone(booking);
  }

  /** Demo only: put the fake data back as it was. Build 7 removes this. */
  async function resetMockData() {
    build();
    if (storage) {
      try { storage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    }
  }

  return { listEvents, getEvent, createBooking, pay, cancelBooking, resetMockData, getHoldSeconds: () => holdSeconds };
}

// ---------------------------------------------------------------------------
// The API the pages use
// ---------------------------------------------------------------------------

// In a browser: a short delay (so loading states are visible), seats saved in
// sessionStorage (so a booking is still there when you go back to the list),
// and two demo shortcuts in the address bar: ?hold=15 shortens the seat hold to
// 15 seconds so you can watch it expire, and ?latency=0 removes the delay.
function browserOptions() {
  const options = { latencyMs: 0 };
  if (typeof globalThis.location === "undefined") return options; // tests and Node

  options.latencyMs = 300;
  const params = new URLSearchParams(globalThis.location.search);
  const hold = Number(params.get("hold"));
  if (Number.isInteger(hold) && hold >= 5 && hold <= 3600) options.holdSeconds = hold;
  const latency = Number(params.get("latency"));
  if (params.has("latency") && Number.isInteger(latency) && latency >= 0 && latency <= 5000) options.latencyMs = latency;
  try {
    options.storage = globalThis.sessionStorage;
  } catch {
    /* blocked by the browser: carry on without saving */
  }
  return options;
}

const api = createMockApi(browserOptions());

export const { listEvents, getEvent, createBooking, pay, cancelBooking, resetMockData, getHoldSeconds } = api;
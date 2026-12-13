import { test } from "node:test";
import assert from "node:assert/strict";
import { formatNaira, formatDate, formatCountdown, spokenCountdown, seatsLabel } from "../public/js/format.js";
import {
  MAX_TICKETS_PER_BOOKING, quantityLimit, validateQuantity, DEFAULT_FILTERS,
  filtersFromSearch, searchFromFilters, criteriaFromFilters, holdDeadlineMs, friendlyError,
} from "../public/js/logic.js";
import { startCountdown } from "../public/js/countdown.js";
import { safeUrl } from "../public/js/ui.js";

// ---------------------------------------------------------------------------
// Money: ONE function
// ---------------------------------------------------------------------------

test("MONEY: 250000 kobo shows as ₦2,500 (the example in the brief)", () => {
  assert.equal(formatNaira(250_000), "₦2,500");
});

test("MONEY: thousands are grouped, and kobo that are not a whole naira are shown", () => {
  assert.equal(formatNaira(100), "₦1");
  assert.equal(formatNaira(1_500_000), "₦15,000");
  assert.equal(formatNaira(150_050), "₦1,500.50");
  assert.equal(formatNaira(1), "₦0.01");
  assert.equal(formatNaira(99), "₦0.99");
  assert.equal(formatNaira(1_000_000_000), "₦10,000,000", "the highest price allowed");
  assert.equal(formatNaira(10_000_000_000), "₦100,000,000", "and the highest possible total (10 tickets)");
});

test("MONEY: zero is 'Free', unless you ask for ₦0", () => {
  assert.equal(formatNaira(0), "Free");
  assert.equal(formatNaira(0, { zero: null }), "₦0");
  assert.equal(formatNaira(0, { zero: "No charge" }), "No charge");
});

test("MONEY: a value that is not whole kobo is refused, never shown wrongly", () => {
  for (const bad of [-1, 1.5, NaN, Infinity, "250000", null, undefined, 2 ** 60]) {
    assert.throws(() => formatNaira(bad), RangeError, String(bad));
  }
});

// ---------------------------------------------------------------------------
// Dates, countdown text, seats
// ---------------------------------------------------------------------------

test("DATES: a UTC time is shown in Lagos time (one hour ahead)", () => {
  const text = formatDate("2027-02-12T17:00:00.000Z");
  assert.match(text, /12 Feb 2027/);
  assert.match(text, /18:00|6:00/);
  assert.match(formatDate("2027-02-12T17:00:00.000Z", { timeZone: "UTC" }), /17:00|5:00/);
});

test("DATES: nonsense is shown as 'Date to be confirmed', never 'Invalid Date'", () => {
  for (const bad of ["", "soon", null, undefined, "2027-13-45"]) assert.equal(formatDate(bad), "Date to be confirmed");
});

test("COUNTDOWN TEXT: minutes and seconds, with an hour when needed", () => {
  assert.equal(formatCountdown(600), "10:00");
  assert.equal(formatCountdown(581), "9:41");
  assert.equal(formatCountdown(59), "0:59");
  assert.equal(formatCountdown(0), "0:00");
  assert.equal(formatCountdown(3725), "1:02:05");
  assert.equal(formatCountdown(-5), "0:00", "never negative");
  assert.equal(formatCountdown(9.9), "0:09");
});

test("COUNTDOWN TEXT: spoken form for screen readers", () => {
  assert.equal(spokenCountdown(581), "9 minutes 41 seconds");
  assert.equal(spokenCountdown(60), "1 minute");
  assert.equal(spokenCountdown(61), "1 minute 1 second");
  assert.equal(spokenCountdown(30), "30 seconds");
  assert.equal(spokenCountdown(1), "1 second");
});

test("SEATS: the words never depend on colour alone", () => {
  assert.equal(seatsLabel(0), "Sold out");
  assert.equal(seatsLabel(-3), "Sold out");
  assert.equal(seatsLabel(1), "Only 1 left");
  assert.equal(seatsLabel(5), "Only 5 left");
  assert.equal(seatsLabel(6), "6 seats left");
  assert.equal(seatsLabel(300), "300 seats left");
});

// ---------------------------------------------------------------------------
// Quantity (S06)
// ---------------------------------------------------------------------------

test("QUANTITY: the limit is 10, or fewer if fewer seats are left", () => {
  assert.equal(MAX_TICKETS_PER_BOOKING, 10);
  assert.equal(quantityLimit(300), 10);
  assert.equal(quantityLimit(10), 10);
  assert.equal(quantityLimit(3), 3);
  assert.equal(quantityLimit(1), 1);
  assert.equal(quantityLimit(0), 0);
  assert.equal(quantityLimit(-4), 0);
});

test("QUANTITY: valid numbers are accepted, with the value returned as a number", () => {
  assert.deepEqual(validateQuantity("1", 50), { ok: true, value: 1, message: "" });
  assert.deepEqual(validateQuantity(" 10 ", 50), { ok: true, value: 10, message: "" });
  assert.equal(validateQuantity("3", 3).ok, true, "exactly the seats left");
  assert.equal(validateQuantity("007", 50).value, 7);
});

test("QUANTITY: every mistake gets its own plain explanation", () => {
  const msg = (raw, left) => validateQuantity(raw, left).message;
  assert.match(msg("0", 50), /at least 1/);
  assert.match(msg("11", 50), /at most 10/);
  assert.match(msg("4", 3), /Only 3 seats left/);
  assert.match(msg("2", 1), /Only 1 seat left/);
  assert.match(msg("1", 0), /sold out/);
  for (const raw of ["", " ", "abc", "1.5", "-2", "1e1", "0x10", "٣", "1 2", null, undefined]) {
    assert.match(msg(raw, 50), /whole number/, JSON.stringify(raw));
    assert.equal(validateQuantity(raw, 50).ok, false);
  }
});

test("QUANTITY: a huge number is refused, not turned into something else", () => {
  assert.match(validateQuantity("99999999999999999999999", 50).message, /at most 10/);
});

// ---------------------------------------------------------------------------
// Filters (S05)
// ---------------------------------------------------------------------------

test("FILTERS: the price is typed in naira and sent in kobo", () => {
  assert.deepEqual(criteriaFromFilters({ ...DEFAULT_FILTERS, maxPriceNaira: "5000" }).criteria, { maxPriceKobo: 500_000 });
  assert.deepEqual(criteriaFromFilters({ ...DEFAULT_FILTERS, maxPriceNaira: "5,000" }).criteria, { maxPriceKobo: 500_000 }, "commas are fine");
  assert.deepEqual(criteriaFromFilters({ ...DEFAULT_FILTERS, maxPriceNaira: "0" }).criteria, { maxPriceKobo: 0 }, "0 means free events only");
  assert.deepEqual(criteriaFromFilters(DEFAULT_FILTERS).criteria, {}, "empty means any price");
});

test("FILTERS: a bad price is an error, not a request", () => {
  for (const bad of ["abc", "12.5", "-5", "5k", "1e3", "99999999999"]) {
    const result = criteriaFromFilters({ ...DEFAULT_FILTERS, maxPriceNaira: bad });
    assert.match(result.error, /whole number of naira/, bad);
  }
});

test("FILTERS: blanks are left out, and text is trimmed", () => {
  const { criteria, sort, error } = criteriaFromFilters({ q: "  sql  ", city: "Abuja", maxPriceNaira: "", sort: "price" });
  assert.deepEqual(criteria, { q: "sql", city: "Abuja" });
  assert.equal(sort, "price");
  assert.equal(error, null);
  assert.deepEqual(criteriaFromFilters({ ...DEFAULT_FILTERS, q: "   " }).criteria, {});
});

test("FILTERS: they round-trip through the address bar", () => {
  const filters = { q: "dev con", city: "Port Harcourt", maxPriceNaira: "40000", sort: "availability" };
  const search = searchFromFilters(filters);
  assert.equal(search, "?q=dev+con&city=Port+Harcourt&maxPrice=40000&sort=availability");
  assert.deepEqual(filtersFromSearch(search), filters);
  assert.equal(searchFromFilters(DEFAULT_FILTERS), "", "defaults leave the address clean");
});

test("FILTERS: a hostile or broken address cannot put anything odd into the filters", () => {
  assert.deepEqual(filtersFromSearch("?sort=hack&maxPrice=abc&q=" + "x".repeat(500)), {
    q: "x".repeat(100), city: "", maxPriceNaira: "", sort: "date",
  });
  assert.deepEqual(filtersFromSearch("?maxPrice=5,000"), { ...DEFAULT_FILTERS, maxPriceNaira: "5000" });
  assert.deepEqual(filtersFromSearch(""), DEFAULT_FILTERS);
  assert.equal(filtersFromSearch("?q=%E0%A4%A").q.length >= 0, true, "bad percent-encoding does not crash");
});

// ---------------------------------------------------------------------------
// Hold deadline and error messages
// ---------------------------------------------------------------------------

test("HOLD: the deadline comes from the server's expiresAt if there is one, else from when it was booked", () => {
  const created = "2027-01-10T10:00:00.000Z";
  assert.equal(holdDeadlineMs({ createdAt: created }, 600), Date.parse(created) + 600_000);
  assert.equal(holdDeadlineMs({ createdAt: created, expiresAt: "2027-01-10T10:03:00.000Z" }, 600), Date.parse(created) + 180_000);
});

test("ERRORS: each known code has a human message, and anything unexpected is one calm sentence", () => {
  assert.match(friendlyError({ code: "SOLD_OUT" }), /just taken/);
  assert.match(friendlyError({ code: "PAYMENT_DECLINED" }), /not charged/);
  assert.match(friendlyError({ code: "INVALID_TRANSITION" }), /can no longer be paid/);
  assert.match(friendlyError({ code: "NOT_FOUND" }), /could not find/);
  assert.match(friendlyError({ code: "VALIDATION", message: "quantity must be a whole number from 1 to 10" }), /quantity must be/);
  for (const strange of [new TypeError("Failed to fetch https://10.0.0.5/secret"), { code: "INTERNAL_ERROR", message: "boom" }, null, undefined, "text", { status: 500 }]) {
    const text = friendlyError(strange);
    assert.match(text, /Something went wrong on our side/);
    assert.ok(!/secret|boom|fetch/.test(text), "no raw detail leaks through");
  }
});

// ---------------------------------------------------------------------------
// The countdown
// ---------------------------------------------------------------------------

function fakeTime(start = 1_000_000) {
  let time = start;
  const timers = new Map();
  let next = 1;
  return {
    now: () => time,
    schedule: (fn) => { timers.set(next, fn); return next++; },
    cancel: (id) => timers.delete(id),
    advance(ms) { time += ms; for (const fn of [...timers.values()]) fn(); },
    get timers() { return timers.size; },
  };
}

test("COUNTDOWN: shows the first value at once, then follows the clock", () => {
  const t = fakeTime();
  const seen = [];
  startCountdown({ deadlineMs: t.now() + 5000, onTick: (s) => seen.push(s), onExpire: () => seen.push("expired"), ...t });
  assert.deepEqual(seen, [5]);
  t.advance(1000);
  t.advance(1000);
  assert.deepEqual(seen, [5, 4, 3]);
});

test("COUNTDOWN: calls onExpire exactly once and stops its own timer", () => {
  const t = fakeTime();
  let expired = 0;
  startCountdown({ deadlineMs: t.now() + 2000, onTick: () => {}, onExpire: () => expired++, ...t });
  t.advance(1000);
  t.advance(1000);
  t.advance(1000);
  t.advance(1000);
  assert.equal(expired, 1);
  assert.equal(t.timers, 0);
});

test("COUNTDOWN: a late tick jumps straight to the truth (a tab that slept for minutes)", () => {
  const t = fakeTime();
  const seen = [];
  startCountdown({ deadlineMs: t.now() + 600_000, onTick: (s) => seen.push(s), onExpire() {}, ...t });
  t.advance(420_000);
  assert.deepEqual(seen, [600, 180]);
});

test("COUNTDOWN: a deadline already in the past expires immediately, without a timer", () => {
  const t = fakeTime();
  const seen = [];
  startCountdown({ deadlineMs: t.now() - 10_000, onTick: (s) => seen.push(s), onExpire: () => seen.push("expired"), ...t });
  assert.deepEqual(seen, [0, "expired"]);
  assert.equal(t.timers, 0);
});

test("COUNTDOWN: stop() cancels it, is safe to repeat, and stops further expiry", () => {
  const t = fakeTime();
  let expired = 0;
  const countdown = startCountdown({ deadlineMs: t.now() + 3000, onTick() {}, onExpire: () => expired++, ...t });
  countdown.stop();
  countdown.stop();
  t.advance(10_000);
  assert.equal(expired, 0);
  assert.equal(t.timers, 0);
});

test("COUNTDOWN: seconds left rounds UP, so it never shows 0:00 while a moment remains", () => {
  const t = fakeTime();
  const countdown = startCountdown({ deadlineMs: t.now() + 1500, onTick() {}, onExpire() {}, ...t });
  assert.equal(countdown.secondsLeft(), 2);
  t.advance(1400);
  assert.equal(countdown.secondsLeft(), 1);
});

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

test("LINKS: relative links and http, https, mailto are allowed", () => {
  for (const ok of ["event.html?id=evt-1", "/x", "#top", "../a.html", "https://example.com/a?b=c", "http://127.0.0.1:3000", "mailto:a@b.com"]) {
    assert.equal(safeUrl(ok), ok);
  }
});

test("LINKS: javascript:, data: and disguised versions are refused", () => {
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "jav&#x09;ascript:alert(1)".replace("&#x09;", "\u0000"), "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "file:///etc/passwd", "\u0001javascript:alert(1)"]) {
    assert.throws(() => safeUrl(bad), /Unsafe link refused/, JSON.stringify(bad));
  }
});
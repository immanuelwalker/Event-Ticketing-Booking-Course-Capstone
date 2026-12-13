import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createMockApi } from "../../public/js/api.js";
import { MOCK_EVENTS } from "../../public/js/mockData.js";
import { mountHome } from "../../public/js/pages/home.js";
import { mountEvent } from "../../public/js/pages/event.js";

// BROWSER-STYLE TESTS
//
// These load the real HTML, run the real page code against a simulated browser
// (jsdom), and drive it like a person: type, click, double-click, wait.
//
// jsdom is NOT part of this project (no outside packages). These tests skip
// themselves when it is missing. To run them:
//     npm install --no-save jsdom
//     npm test
// (--no-save keeps it out of package.json.)

let JSDOM = null;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  /* not installed: every test below is skipped */
}
const skip = JSDOM ? false : "jsdom is not installed (optional): npm install --no-save jsdom";

const PUBLIC = fileURLToPath(new URL("../../public/", import.meta.url));

function setup(file, search = "") {
  const html = fs.readFileSync(`${PUBLIC}${file}`, "utf8");
  const dom = new JSDOM(html, { url: `http://127.0.0.1:3000/${file}${search}`, pretendToBeVisual: true });
  globalThis.document = dom.window.document; // ui.js builds elements with the global `document`
  globalThis.window = dom.window;
  return { dom, win: dom.window, doc: dom.window.document, root: dom.window.document.getElementById("app") };
}
function teardown({ dom }) {
  dom.window.close();
  delete globalThis.document;
  delete globalThis.window;
}

// A controllable clock: time only moves when the test says so.
function fakeClock(start = Date.parse("2027-01-10T10:00:00.000Z")) {
  let time = start;
  const timers = new Map();
  let next = 1;
  return {
    now: () => time,
    setInterval: (fn) => { timers.set(next, fn); return next++; },
    clearInterval: (id) => timers.delete(id),
    advance(ms) { time += ms; for (const fn of [...timers.values()]) fn(); }, // ONE late tick, like a throttled background tab
    get running() { return timers.size; },
  };
}

const settle = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const fire = (win, node, type) => node.dispatchEvent(new win.Event(type, { bubbles: true }));
const typeInto = (win, input, text) => { input.value = text; fire(win, input, "input"); };

// Spy on an api so tests can count and inspect calls.
function spyOn(api) {
  const calls = [];
  const wrapped = { ...api };
  for (const name of ["listEvents", "getEvent", "createBooking", "pay", "cancelBooking"]) {
    wrapped[name] = (...args) => { calls.push({ name, args }); return api[name](...args); };
  }
  wrapped.callsTo = (name) => calls.filter((c) => c.name === name);
  return wrapped;
}

const titles = (root) => [...root.querySelectorAll(".card-title")].map((n) => n.textContent);

// ===========================================================================
// HOME PAGE (S05)
// ===========================================================================

async function home(options = {}) {
  const page = setup("index.html", options.search ?? "");
  const api = options.api ?? spyOn(createMockApi());
  const mounted = mountHome(page.root, { api, win: page.win, debounceMs: options.debounceMs ?? 0 });
  await mounted.ready;
  await settle();
  return { ...page, api, mounted };
}

test("HOME: shows every event as a card with a link, a date, a price and seats", { skip }, async () => {
  const page = await home();
  try {
    assert.equal(page.root.querySelectorAll(".card").length, 8);
    assert.match(page.root.querySelector(".result-count").textContent, /8 events found/);
    const first = page.root.querySelector(".card");
    assert.match(first.querySelector("a").getAttribute("href"), /^event\.html\?id=evt-lagos-js$/);
    assert.match(first.textContent, /Lagos JavaScript Meetup/);
    assert.match(first.textContent, /18:00|6:00/); // 17:00 UTC is shown in Lagos time
    assert.match(first.textContent, /Free/);
    assert.match(page.root.textContent, /From ₦3,000/, "prices are formatted in naira");
  } finally { teardown(page); }
});

test("HOME: a sold-out event is clearly marked with words, not only colour", { skip }, async () => {
  const page = await home();
  try {
    const rust = [...page.root.querySelectorAll(".card")].find((c) => c.textContent.includes("Rust Systems Night"));
    assert.ok(rust.classList.contains("sold-out"));
    assert.match(rust.querySelector(".badge").textContent, /Sold out/);
  } finally { teardown(page); }
});

test("HOME: searching 'sql' shows only the SQL workshop (and says how many were found)", { skip }, async () => {
  const page = await home();
  try {
    typeInto(page.win, page.root.querySelector("#filter-q"), "SQL");
    await settle();
    assert.deepEqual(titles(page.root), ["Intro to SQL Workshop"]);
    assert.match(page.root.querySelector(".result-count").textContent, /1 event found/);
  } finally { teardown(page); }
});

test("HOME: the city list is built from the data, and choosing a city filters", { skip }, async () => {
  const page = await home();
  try {
    const options = [...page.root.querySelectorAll("#filter-city option")].map((o) => o.textContent);
    assert.deepEqual(options, ["All cities", "Abuja", "Ibadan", "Kano", "Lagos", "Port Harcourt"]);

    const select = page.root.querySelector("#filter-city");
    select.value = "Lagos";
    fire(page.win, select, "change");
    await settle();
    assert.deepEqual(titles(page.root), ["Lagos JavaScript Meetup", "Rust Systems Night", "West Africa DevCon"]);
    assert.equal(page.root.querySelectorAll("#filter-city option").length, 6, "the list of cities does not shrink");
  } finally { teardown(page); }
});

test("HOME: the maximum price is typed in NAIRA and sent to the API in KOBO", { skip }, async () => {
  const page = await home();
  try {
    typeInto(page.win, page.root.querySelector("#filter-price"), "5,000");
    await settle();
    const last = page.api.callsTo("listEvents").at(-1).args[0];
    assert.equal(last.maxPriceKobo, 500_000);
    assert.ok(titles(page.root).every((t) => t !== "West Africa DevCon"), "events whose cheapest tier is over 5,000 naira are hidden");
    assert.ok(titles(page.root).includes("Kano Mobile Dev Summit")); // cheapest tier 4,000
  } finally { teardown(page); }
});

test("HOME: a price that is not a number shows an error and does NOT ask the API", { skip }, async () => {
  const page = await home();
  try {
    const before = page.api.callsTo("listEvents").length;
    const price = page.root.querySelector("#filter-price");
    typeInto(page.win, price, "abc");
    await settle();
    const error = page.root.querySelector("#filter-price-error");
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /whole number of naira/);
    assert.equal(price.getAttribute("aria-invalid"), "true");
    assert.equal(page.api.callsTo("listEvents").length, before, "no request was made");

    typeInto(page.win, price, "");
    await settle();
    assert.equal(error.hidden, true);
    assert.equal(price.getAttribute("aria-invalid"), null);
  } finally { teardown(page); }
});

test("HOME: the sort menu changes the order", { skip }, async () => {
  const page = await home();
  try {
    const sort = page.root.querySelector("#filter-sort");
    sort.value = "price";
    fire(page.win, sort, "change");
    await settle();
    assert.deepEqual(titles(page.root), [
      "Abuja Data and AI Meetup", "Lagos JavaScript Meetup", "Women in Tech Hackathon", // free, in title order
      "Rust Systems Night", "Kano Mobile Dev Summit", "West Africa DevCon", "Port Harcourt Cloud Day", "Intro to SQL Workshop",
    ]);

    sort.value = "availability";
    fire(page.win, sort, "change");
    await settle();
    assert.deepEqual(titles(page.root), [
      "Kano Mobile Dev Summit", // 290 seats left
      "West Africa DevCon", // 162
      "Women in Tech Hackathon", // 75
      "Port Harcourt Cloud Day", // 61
      "Abuja Data and AI Meetup", // 42
      "Lagos JavaScript Meetup", // 38
      "Intro to SQL Workshop", // 3
      "Rust Systems Night", // 0: sold out, so last
    ]);
  } finally { teardown(page); }
});

test("HOME: nothing matching shows a friendly message and a way back", { skip }, async () => {
  const page = await home();
  try {
    typeInto(page.win, page.root.querySelector("#filter-q"), "zzzz");
    await settle();
    assert.match(page.root.querySelector(".empty").textContent, /No events match/);
    page.root.querySelector(".empty button").click();
    await settle();
    assert.equal(page.root.querySelectorAll(".card").length, 8);
    assert.equal(page.root.querySelector("#filter-q").value, "");
    assert.equal(page.doc.activeElement, page.root.querySelector("#filter-q"), "focus returns to the search box");
  } finally { teardown(page); }
});

test("HOME: typing waits a moment, so a quick word is ONE request, not one per letter", { skip }, async () => {
  const page = await home({ debounceMs: 40 });
  try {
    const before = page.api.callsTo("listEvents").length;
    const q = page.root.querySelector("#filter-q");
    for (const text of ["l", "la", "lag", "lago", "lagos"]) typeInto(page.win, q, text);
    await settle(120);
    assert.equal(page.api.callsTo("listEvents").length - before, 1);
  } finally { teardown(page); }
});

test("HOME: the filters live in the address, so a refresh or a shared link keeps them", { skip }, async () => {
  const first = await home();
  try {
    typeInto(first.win, first.root.querySelector("#filter-q"), "devcon");
    const sort = first.root.querySelector("#filter-sort");
    sort.value = "price";
    fire(first.win, sort, "change");
    await settle();
    assert.equal(first.win.location.search, "?q=devcon&sort=price");
  } finally { teardown(first); }

  const second = await home({ search: "?q=devcon&city=lagos&maxPrice=40000&sort=price" });
  try {
    assert.equal(second.root.querySelector("#filter-q").value, "devcon");
    assert.equal(second.root.querySelector("#filter-city").value, "Lagos");
    assert.equal(second.root.querySelector("#filter-price").value, "40000");
    assert.equal(second.root.querySelector("#filter-sort").value, "price");
    assert.deepEqual(titles(second.root), ["West Africa DevCon"]);
  } finally { teardown(second); }
});

test("HOME: a slow OLD answer can never overwrite a newer one", { skip }, async () => {
  const real = createMockApi();
  const pending = [];
  const api = {
    ...real,
    listEvents: (params) => {
      if (Object.keys(params).length === 0) return real.listEvents(params); // the city list
      return new Promise((resolve) => pending.push({ params, resolve }));
    },
  };
  const page = setup("index.html");
  const mounted = mountHome(page.root, { api, win: page.win, debounceMs: 0 });
  try {
    await settle();
    typeInto(page.win, page.root.querySelector("#filter-q"), "lagos");
    await settle();
    assert.equal(pending.length, 2, "the first load and the 'lagos' search are both still waiting");

    // The NEWER search ('lagos') answers first, the OLDER one (everything) answers last.
    pending[1].resolve(await real.listEvents({ q: "lagos" }));
    await settle();
    assert.deepEqual(titles(page.root), ["Lagos JavaScript Meetup"]);
    pending[0].resolve(await real.listEvents({}));
    await settle();
    assert.deepEqual(titles(page.root), ["Lagos JavaScript Meetup"], "the late, out-of-date answer was ignored");
    await mounted.ready;
  } finally { teardown(page); }
});

test("HOME: if loading fails the person sees a calm message and can try again", { skip }, async () => {
  const real = createMockApi();
  let broken = true;
  const api = { ...real, listEvents: (p) => (broken ? Promise.reject(new TypeError("Failed to fetch https://secret.internal/db")) : real.listEvents(p)) };
  const page = await home({ api });
  try {
    const alert = page.root.querySelector(".alert");
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /Something went wrong on our side/);
    assert.ok(!page.root.textContent.includes("secret.internal"), "raw error details never reach the screen");

    broken = false;
    alert.querySelector("button").click();
    await settle();
    assert.equal(page.root.querySelectorAll(".card").length, 8);
    assert.equal(page.root.querySelector(".alert").hidden, true);
  } finally { teardown(page); }
});

test("HOME: event data is shown as TEXT, so a hostile title cannot run code", { skip }, async () => {
  const evil = structuredClone(MOCK_EVENTS.slice(0, 1));
  evil[0].title = '<img src=x onerror="window.pwned=1">Evil <script>window.pwned=2</script>';
  evil[0].venue = '"><svg onload=window.pwned=3>';
  evil[0].city = "Lagos";
  const page = await home({ api: createMockApi({ events: evil }) });
  try {
    assert.equal(page.root.querySelectorAll("img, svg, script").length, 0, "no element was created from the data");
    assert.match(page.root.querySelector(".card-title").textContent, /<img src=x onerror=/, "the characters are shown as plain text");
    assert.equal(page.win.pwned, undefined);
  } finally { teardown(page); }
});

test("HOME: every control has a label, and the page has one h1, a search landmark and a status region", { skip }, async () => {
  const page = await home();
  try {
    for (const control of page.root.querySelectorAll("input, select")) {
      const label = page.root.querySelector(`label[for="${control.id}"]`);
      assert.ok(label && label.textContent.trim(), `#${control.id} has a visible label`);
    }
    assert.equal(page.doc.querySelectorAll("h1").length, 1);
    assert.ok(page.root.querySelector('form[role="search"]'));
    assert.ok(page.root.querySelector('[role="status"][aria-live="polite"]'));
    for (const button of page.root.querySelectorAll("button")) assert.ok(button.textContent.trim(), "every button has words");
    assert.ok(page.doc.querySelector('a[href="#app"].skip-link'));
  } finally { teardown(page); }
});

// ===========================================================================
// EVENT PAGE (S06, S07 and the screen checks)
// ===========================================================================

async function eventPage(id, options = {}) {
  const page = setup("event.html", `?id=${id}`);
  const clock = options.clock ?? fakeClock();
  const api = options.api ?? spyOn(createMockApi({ now: clock.now, holdSeconds: options.holdSeconds ?? 600 }));
  const mounted = mountEvent(page.root, { api, win: page.win, clock });
  await mounted.ready;
  await settle();
  return { ...page, api, clock, mounted };
}

const tierCard = (page, name) => [...page.root.querySelectorAll(".tier")].find((t) => t.querySelector("h3").textContent === name);
const reserve = async (page, name, quantity) => {
  const card = tierCard(page, name);
  const input = card.querySelector("input[name=quantity]");
  if (quantity !== undefined) typeInto(page.win, input, String(quantity));
  card.querySelector("button[type=submit]").click();
  await settle();
};

test("EVENT: shows the event, its time and place, and every tier with price and seats", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    assert.equal(page.root.querySelector("h1").textContent, "Intro to SQL Workshop");
    assert.match(page.root.textContent, /Hub One, Wuse 2, Abuja/);
    assert.equal(page.root.querySelectorAll(".tier").length, 2);
    assert.match(tierCard(page, "Standard").textContent, /₦25,000/);
    assert.match(tierCard(page, "Standard").textContent, /Only 3 left/);
    assert.equal(page.doc.title, "Intro to SQL Workshop · DevsAssemble");
    assert.equal(page.doc.activeElement, page.root.querySelector("h1"), "focus moves to the heading");
  } finally { teardown(page); }
});

test("SCREEN CHECK: a sold-out tier is marked 'Sold out' and cannot be booked", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    const sold = tierCard(page, "Student");
    assert.ok(sold.classList.contains("sold-out"));
    assert.match(sold.querySelector(".badge").textContent, /Sold out/);
    assert.match(sold.textContent, /cannot be booked/);
    assert.equal(sold.querySelector("form"), null, "there is no form to fill in");
    assert.equal(sold.querySelector("input"), null, "and no quantity box");
    const button = sold.querySelector("button");
    assert.equal(button.disabled, true);
    assert.equal(button.textContent, "Sold out");
    button.click();
    await settle();
    assert.equal(page.api.callsTo("createBooking").length, 0, "clicking it does nothing");
  } finally { teardown(page); }
});

test("EVENT: a whole event that is sold out cannot be booked on any tier", { skip }, async () => {
  const page = await eventPage("evt-rust-night");
  try {
    assert.equal(page.root.querySelectorAll("form").length, 0);
    assert.ok([...page.root.querySelectorAll(".tier button")].every((b) => b.disabled));
  } finally { teardown(page); }
});

test("QUANTITY: the box is capped at 10, or at the seats left if that is fewer", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    assert.equal(tierCard(page, "Standard").querySelector("input").getAttribute("max"), "3");
  } finally { teardown(page); }
  const big = await eventPage("evt-devcon");
  try {
    assert.equal(tierCard(big, "Standard").querySelector("input").getAttribute("max"), "10");
  } finally { teardown(big); }
});

test("QUANTITY: more than the seats left, more than 10, zero and nonsense are explained and nothing is booked", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    const card = tierCard(page, "Standard");
    const input = card.querySelector("input");
    const error = card.querySelector(".error-text");
    const cases = [["4", /Only 3 seats left/], ["11", /at most 10/], ["0", /at least 1/], ["", /whole number/], ["abc", /whole number/], ["1.5", /whole number/], ["-2", /whole number/]];
    for (const [typed, message] of cases) {
      typeInto(page.win, input, typed);
      assert.equal(error.hidden, false, `"${typed}" shows a message`);
      assert.match(error.textContent, message, `"${typed}"`);
      assert.equal(input.getAttribute("aria-invalid"), "true");
      card.querySelector("button[type=submit]").click();
      await settle();
    }
    assert.equal(page.api.callsTo("createBooking").length, 0, "no request was ever sent");
    typeInto(page.win, input, "2");
    assert.equal(error.hidden, true);
  } finally { teardown(page); }
});

test("QUANTITY: the total follows the number typed", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    const card = tierCard(page, "Standard");
    const input = card.querySelector("input");
    assert.equal(card.querySelector("output").textContent, "₦25,000");
    typeInto(page.win, input, "3");
    assert.equal(card.querySelector("output").textContent, "₦75,000");
    typeInto(page.win, input, "9");
    assert.equal(card.querySelector("output").textContent, "—", "no total for an impossible number");
  } finally { teardown(page); }
});

test("QUANTITY: exactly the last seat can be booked", { skip }, async () => {
  const page = await eventPage("evt-ph-cloud");
  try {
    const premium = tierCard(page, "Premium");
    assert.match(premium.textContent, /Only 1 left/);
    assert.equal(premium.querySelector("input").getAttribute("max"), "1");
    assert.match(premium.querySelector(".hint").textContent, /Up to 1 ticket\./);
    await reserve(page, "Premium", 1);
    assert.equal(page.root.querySelector("h1").textContent, "Checkout");
  } finally { teardown(page); }
});

test("SCREEN CHECK: checkout shows the order and a countdown of how long the seats are held", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 2);
    assert.equal(page.root.querySelector("h1").textContent, "Checkout");
    assert.equal(page.doc.activeElement, page.root.querySelector("h1"));
    const summary = page.root.querySelector(".summary").textContent;
    assert.match(summary, /Intro to SQL Workshop/);
    assert.match(summary, /Standard/);
    assert.match(summary, /₦50,000/);
    const timer = page.root.querySelector("[role=timer]");
    assert.equal(timer.textContent, "10:00");
    assert.match(page.root.querySelector(".hold").textContent, /held for 10:00/);
    assert.match(page.root.querySelector("button[type=submit]").textContent, /Pay ₦50,000/);

    page.clock.advance(1000);
    assert.equal(timer.textContent, "9:59");
    page.clock.advance(61_000);
    assert.equal(timer.textContent, "8:58");
  } finally { teardown(page); }
});

test("COUNTDOWN: it reads the real clock, so a late tick (a sleeping tab) cannot make it wrong", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 1);
    page.clock.advance(7 * 60 * 1000); // the tab was asleep for 7 minutes: ONE tick arrives
    assert.equal(page.root.querySelector("[role=timer]").textContent, "3:00");
  } finally { teardown(page); }
});

test("COUNTDOWN: warnings are spoken at a few moments only, each once", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 1);
    const voice = page.root.querySelector(".visually-hidden[role=status]");
    assert.equal(voice.textContent, "", "nothing is spoken at the start");
    const heard = [];
    for (let second = 1; second <= 600; second++) {
      page.clock.advance(1000);
      if (voice.textContent && voice.textContent !== heard.at(-1)) heard.push(voice.textContent);
    }
    assert.deepEqual(heard, [
      "Your seats are held for 5 minutes.",
      "Your seats are held for 2 minutes.",
      "Your seats are held for 1 minute.",
      "Your seats are held for 30 seconds.",
      "Your seats are held for 10 seconds.",
    ]);
  } finally { teardown(page); }
});

test("COUNTDOWN: when it reaches zero the form is locked, the person is told, and can start again", { skip }, async () => {
  const page = await eventPage("evt-sql", { holdSeconds: 30 });
  try {
    await reserve(page, "Standard", 3);
    page.clock.advance(31_000);
    const alert = page.root.querySelector(".alert");
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /hold has expired/);
    assert.equal(page.root.querySelector("button[type=submit]").disabled, true);
    assert.ok([...page.root.querySelectorAll("input[name=payment]")].every((r) => r.disabled));
    assert.equal(page.clock.running, 0, "the timer stopped itself");

    alert.querySelector("button").click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "Intro to SQL Workshop");
    assert.match(tierCard(page, "Standard").textContent, /Only 3 left/, "the seats went back");
  } finally { teardown(page); }
});

test("SCREEN CHECK: a declined card shows an error and the person can try again", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 2);
    page.root.querySelector("#payment-1").checked = true; // the test card that is declined
    page.root.querySelector("button[type=submit]").click();
    await settle();

    const error = page.root.querySelector(".alert:not([hidden])");
    assert.match(error.textContent, /declined/);
    assert.match(error.textContent, /not charged/);
    assert.equal(page.root.querySelector("h1").textContent, "Checkout", "still on the checkout");
    const pay = page.root.querySelector("button[type=submit]");
    assert.equal(pay.disabled, false, "the Pay button works again");
    assert.equal(pay.textContent, "Pay ₦50,000");
    assert.notEqual(page.clock.running, 0, "the countdown is still running");

    page.root.querySelector("#payment-0").checked = true; // the card that works
    pay.click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "You are booked!");
  } finally { teardown(page); }
});

test("S07: a successful payment shows the booking code", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 2);
    page.root.querySelector("button[type=submit]").click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "You are booked!");
    assert.match(page.root.querySelector("#booking-reference").textContent, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.match(page.root.querySelector(".summary").textContent, /Paid.*₦50,000/);
    assert.equal(page.clock.running, 0, "the countdown was stopped");
    assert.equal(page.doc.activeElement, page.root.querySelector("h1"));
  } finally { teardown(page); }
});

test("DOUBLE CLICK: pressing Pay twice quickly charges once", { skip }, async () => {
  const slow = createMockApi({ now: fakeClock().now, latencyMs: 20 });
  const page = await eventPage("evt-sql", { api: spyOn(slow) });
  try {
    await reserve(page, "Standard", 1);
    await settle(40);
    const pay = page.root.querySelector("button[type=submit]");
    pay.click();
    pay.click();
    page.root.querySelector("form").dispatchEvent(new page.win.Event("submit", { bubbles: true, cancelable: true }));
    await settle(80);
    assert.equal(page.api.callsTo("pay").length, 1, "the payment was sent once");
  } finally { teardown(page); }
});

test("DOUBLE CLICK: pressing Reserve twice quickly books once", { skip }, async () => {
  const slow = createMockApi({ now: fakeClock().now, latencyMs: 20 });
  const page = await eventPage("evt-sql", { api: spyOn(slow) });
  try {
    const button = tierCard(page, "Standard").querySelector("button[type=submit]");
    button.click();
    button.click();
    await settle(80);
    assert.equal(page.api.callsTo("createBooking").length, 1);
  } finally { teardown(page); }
});

test("EVENT: 'Release these seats' cancels the booking and returns the seats", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    await reserve(page, "Standard", 2);
    [...page.root.querySelectorAll("button")].find((b) => b.textContent === "Release these seats").click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "Intro to SQL Workshop");
    assert.match(page.root.querySelector(".notice").textContent, /seats were released/);
    assert.match(tierCard(page, "Standard").textContent, /Only 3 left/);
    assert.equal(page.clock.running, 0);
  } finally { teardown(page); }
});

test("RACE: if someone else takes the seats first, the person is told and sees the new numbers", { skip }, async () => {
  const clock = fakeClock();
  const real = createMockApi({ now: clock.now });
  const page = await eventPage("evt-sql", { api: spyOn(real), clock });
  try {
    await real.createBooking({ tierId: "evt-sql-standard", quantity: 3 }); // another visitor takes all 3
    await reserve(page, "Standard", 2);
    const alert = page.root.querySelector(".alert");
    assert.match(alert.textContent, /just taken/);
    assert.match(tierCard(page, "Standard").textContent, /Sold out/);
    assert.equal(tierCard(page, "Standard").querySelector("form"), null);
  } finally { teardown(page); }
});

test("EVENT: if the SERVER says the hold has run out (the page's own clock was wrong), paying is refused and the person starts again", { skip }, async () => {
  const clock = fakeClock();
  const real = createMockApi({ now: clock.now, holdSeconds: 30 }); // the server holds seats for 30 seconds...
  const api = spyOn({ ...real, getHoldSeconds: () => 99_999 }); // ...but the page believes it is far longer
  const page = await eventPage("evt-sql", { api, clock });
  try {
    await reserve(page, "Standard", 2);
    clock.advance(31_000); // the server's hold is over; the page's countdown has not noticed
    assert.equal(page.root.querySelector(".alert:not([hidden])"), null, "the page does not know yet");

    page.root.querySelector("button[type=submit]").click();
    await settle();

    const alert = page.root.querySelector(".alert:not([hidden])");
    assert.match(alert.textContent, /can no longer be paid/);
    assert.equal(page.root.querySelector("button[type=submit]").disabled, true, "the form is locked");
    assert.equal(page.clock.running, 0, "the countdown was stopped");

    alert.querySelector("button").click();
    await settle();
    assert.match(tierCard(page, "Standard").textContent, /Only 3 left/, "the expired seats were released");
  } finally { teardown(page); }
});

test("EVENT: a free booking has nothing to pay and no payment methods", { skip }, async () => {
  const page = await eventPage("evt-data-abuja");
  try {
    await reserve(page, "Free RSVP", 2);
    assert.equal(page.root.querySelector("fieldset"), null);
    const button = page.root.querySelector("button[type=submit]");
    assert.equal(button.textContent, "Confirm free booking");
    button.click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "You are booked!");
    assert.match(page.root.querySelector(".summary").textContent, /Paid.*Free/);
  } finally { teardown(page); }
});

test("EVENT: no event chosen, or an unknown one, shows a clear 'not found'", { skip }, async () => {
  const none = setup("event.html", "");
  const mounted = mountEvent(none.root, { api: createMockApi(), win: none.win, clock: fakeClock() });
  await mounted.ready;
  try {
    assert.equal(none.root.querySelector("h1").textContent, "Event not found");
    assert.ok(none.root.querySelector('a[href="index.html"]'));
  } finally { teardown(none); }

  const unknown = await eventPage("no-such-event");
  try {
    assert.equal(unknown.root.querySelector("h1").textContent, "Event not found");
    assert.match(unknown.root.querySelector(".alert").textContent, /could not find/);
  } finally { teardown(unknown); }
});

test("EVENT: if loading fails the person can try again, and no raw error is shown", { skip }, async () => {
  const real = createMockApi();
  let broken = true;
  const api = { ...real, getEvent: (id) => (broken ? Promise.reject(new Error("ECONNREFUSED 10.0.0.5:5432")) : real.getEvent(id)) };
  const page = await eventPage("evt-sql", { api });
  try {
    assert.match(page.root.querySelector(".alert").textContent, /Something went wrong/);
    assert.ok(!page.root.textContent.includes("ECONNREFUSED"));
    broken = false;
    page.root.querySelector(".alert + button, button").click();
    await settle();
    assert.equal(page.root.querySelector("h1").textContent, "Intro to SQL Workshop");
  } finally { teardown(page); }
});

test("EVENT: event data is shown as TEXT, so a hostile title or venue cannot run code", { skip }, async () => {
  const evil = structuredClone(MOCK_EVENTS.slice(2, 3));
  evil[0].id = "evil";
  evil[0].title = '<img src=x onerror="window.pwned=1">';
  evil[0].venue = '<script>window.pwned=2</script>';
  evil[0].tiers[1].name = '<b onmouseover="window.pwned=3">Tier</b>';
  const page = await eventPage("evil", { api: createMockApi({ events: evil }) });
  try {
    assert.equal(page.root.querySelectorAll("img, script, b").length, 0);
    assert.match(page.root.textContent, /<img src=x onerror=/);
    assert.equal(page.win.pwned, undefined);
  } finally { teardown(page); }
});

test("A11Y: every control on the event and checkout screens has a label; payment methods sit in a fieldset with a legend", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    for (const input of page.root.querySelectorAll("input")) {
      assert.ok(page.root.querySelector(`label[for="${input.id}"]`)?.textContent.trim(), `#${input.id} has a label`);
    }
    await reserve(page, "Standard", 1);
    for (const input of page.root.querySelectorAll("input")) {
      assert.ok(page.root.querySelector(`label[for="${input.id}"]`)?.textContent.trim(), `#${input.id} has a label`);
    }
    assert.ok(page.root.querySelector("fieldset > legend"));
    assert.ok(page.root.querySelector("[role=timer]"));
    assert.ok([...page.root.querySelectorAll("button")].every((b) => b.textContent.trim()));
    assert.equal(page.doc.querySelectorAll("h1").length, 1);
  } finally { teardown(page); }
});

test("A11Y: navigation is a link and actions are buttons", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    assert.ok(page.root.querySelector("a[href]"), "going somewhere is a link");
    assert.equal(page.root.querySelectorAll("a:not([href])").length, 0);
    assert.equal(page.root.querySelectorAll('[onclick], [role=button]').length, 0);
    await reserve(page, "Standard", 1);
    const release = [...page.root.querySelectorAll("button")].find((b) => b.textContent.includes("Release"));
    assert.equal(release.getAttribute("type"), "button", "a button that does something, not a link");
  } finally { teardown(page); }
});

test("DEMO: the banner says this is fake, and Reset puts the demo data back", { skip }, async () => {
  const page = await eventPage("evt-sql");
  try {
    assert.match(page.doc.getElementById("demo-banner").textContent, /Demo mode/);
    await reserve(page, "Standard", 3);
    assert.equal(page.root.querySelector("h1").textContent, "Checkout");
    page.doc.querySelector("#demo-banner button").click();
    await settle(40);
    assert.equal(page.root.querySelector("h1").textContent, "Intro to SQL Workshop");
    assert.match(tierCard(page, "Standard").textContent, /Only 3 left/, "the fake booking is gone");
  } finally { teardown(page); }
});
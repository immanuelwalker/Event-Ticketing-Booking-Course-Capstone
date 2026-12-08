// THE RACE DEMO: evidence for Build 5.
//
// The services in Build 4 do this when someone books:
//
//     1. LOOK:   read the tier        (are there seats left?)
//     2. AWAIT:  ...time passes...
//     3. WRITE:  save the tier        (one more seat sold)
//
// If two requests are between step 1 and step 3 at the same moment, BOTH see
// "1 seat left", BOTH book it, and the event is oversold. The brief says: no
// locks or transactions yet. This script shows why Build 5 needs them.
//
//   npm run race

import { createFullApp } from "../src/compose.js";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";

const silent = { error() {}, log() {}, warn() {} };

async function start({ repoLatencyMs = 0, gatewayLatencyMs = 0 }) {
  const app = createFullApp({
    logger: silent,
    repo: createMemoryRepository({ latencyMs: repoLatencyMs }),
    paymentGateway: createMockPaymentGateway({ latencyMs: gatewayLatencyMs }),
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function api(method, path, user, body) {
    const res = await fetch(base + path, {
      method,
      headers: { "x-user-id": user, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  const stop = () =>
    new Promise((resolve) => {
      app.server.closeAllConnections();
      app.server.close(resolve);
    });

  return { app, api, stop };
}

async function publishedTier({ api }, capacity, priceKobo) {
  const event = (
    await api("POST", "/api/events", "org-1", {
      title: "Intro to SQL Workshop",
      city: "Abuja",
      venue: "Hub One",
      date: "2026-12-10T10:00:00+01:00",
    })
  ).json;
  const tier = (await api("POST", `/api/events/${event.id}/tiers`, "org-1", { name: "Student", priceKobo, capacity })).json;
  await api("POST", `/api/events/${event.id}/publish`, "org-1");
  return { event, tier };
}

// ---------------------------------------------------------------------------

const CAPACITY = 5;
const REQUESTS = 30;

async function overselling(repoLatencyMs) {
  const world = await start({ repoLatencyMs });
  try {
    const { event, tier } = await publishedTier(world, CAPACITY, 500_000);

    // 30 different people press "Book" for 1 ticket at the same moment.
    const results = await Promise.all(
      Array.from({ length: REQUESTS }, (_, i) =>
        world.api("POST", "/api/bookings", `user-${i}`, { tierId: tier.id, quantity: 1 }),
      ),
    );

    const confirmed = results.filter((r) => r.status === 201).length;
    const after = (await world.api("GET", `/api/events/${event.id}`, "org-1")).json.tiers[0];
    return { confirmed, sold: after.sold };
  } finally {
    await world.stop();
  }
}

async function doubleCharge(gatewayLatencyMs) {
  const world = await start({ gatewayLatencyMs });
  try {
    const { tier } = await publishedTier(world, 10, 500_000);
    const booking = (await world.api("POST", "/api/bookings", "ada", { tierId: tier.id, quantity: 1 })).json;

    // Ada double-clicks "Pay": two requests for the same booking at once.
    const pay = () =>
      world.api("POST", `/api/bookings/${booking.reference}/pay`, "ada", { paymentToken: "tok_success" });
    await Promise.all([pay(), pay()]);

    return { charges: world.app.paymentGateway.getCharges().length };
  } finally {
    await world.stop();
  }
}

console.log(`\n=== 1. OVERSELLING: ${REQUESTS} people book the last of ${CAPACITY} seats at the same moment ===`);
for (const latency of [0, 5]) {
  const { confirmed, sold } = await overselling(latency);
  const label = latency === 0 ? "instant repository             " : `repository taking ${latency} ms per call`;
  // What matters is how many PEOPLE were told "you have a seat", not what the
  // seat counter says. The counter itself can be wrong, as the second line shows.
  const verdict =
    confirmed > CAPACITY
      ? `OVERSOLD: ${confirmed} people hold a seat, only ${CAPACITY} exist (counter says ${sold})`
      : `ok (${confirmed} people hold a seat, counter says ${sold})`;
  console.log(`  ${label}: ${verdict}`);
}

console.log("\n=== 2. DOUBLE CHARGE: Ada double-clicks Pay on one booking ===");
for (const latency of [0, 20]) {
  const { charges } = await doubleCharge(latency);
  const label = latency === 0 ? "instant payment gateway              " : `payment gateway taking ${latency} ms          `;
  const verdict = charges > 1 ? `CHARGED ${charges} TIMES` : "charged once";
  console.log(`  ${label}: ${verdict}`);
}

console.log(`
What this shows:
  - With an instant, in-memory repository the code looks safe, but only
    because nothing ever happens BETWEEN the look and the write.
  - The moment a step takes real time (a database, a payment provider) many
    requests can all pass the check before any of them writes.
  - It is worse than "one seat too many": the seat counter gets corrupted too
    (each request read "0 sold" and wrote back "1 sold"), so nothing in the
    data warns you that anything went wrong.
  - The brief says no locks or transactions in Build 4. Build 5 (SQLite and
    the overselling fix) is where this gets fixed properly.
`);
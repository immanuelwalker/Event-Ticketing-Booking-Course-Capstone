// THE API WALKTHROUGH: watch the whole story happen over real HTTP.
//
//   npm run api-demo
//
// It starts the server in this process on a free port, plays the story of
// docs/api-examples.md, prints every request and answer, and shuts down.

import { createFullApp } from "../src/compose.js";

const silent = { error() {}, log() {}, warn() {} };
const app = createFullApp({ logger: silent });
await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;

const naira = (kobo) =>
  new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(kobo / 100);

let step = 0;
async function call(title, method, path, { user, body } = {}) {
  step += 1;
  console.log(`\n=== ${step}. ${title} ===`);
  console.log(`${method} ${path}${user ? `   (x-user-id: ${user})` : ""}`);
  if (body) console.log(`body: ${JSON.stringify(body)}`);

  const res = await fetch(base + path, {
    method,
    headers: { ...(user ? { "x-user-id": user } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  console.log(`-> ${res.status} ${res.statusText}`);
  console.log(JSON.stringify(json, null, 2).split("\n").map((l) => `   ${l}`).join("\n"));
  return json;
}

try {
  const event = await call("The organizer creates an event (a draft)", "POST", "/api/events", {
    user: "org-1",
    body: { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One, Wuse 2", date: "2026-11-14T10:00:00+01:00" },
  });

  const tier = await call("The organizer adds a ticket tier", "POST", `/api/events/${event.id}/tiers`, {
    user: "org-1",
    body: { name: "Student", priceKobo: 1_500_000, capacity: 3 },
  });

  await call("Attendees cannot see a draft yet", "GET", "/api/events?q=sql");

  await call("The organizer publishes the event", "POST", `/api/events/${event.id}/publish`, { user: "org-1" });

  await call("An attendee searches", "GET", "/api/events?q=sql&city=abuja&sort=price");

  const booking = await call("Ada books 2 tickets", "POST", "/api/bookings", {
    user: "ada",
    body: { tierId: tier.id, quantity: 2 },
  });
  console.log(`\n   (2 tickets x ${naira(1_500_000)} = ${naira(booking.totalKobo)}, and the booking is "${booking.status}")`);

  await call("Ada's card is declined", "POST", `/api/bookings/${booking.reference}/pay`, {
    user: "ada",
    body: { paymentToken: "tok_declined" },
  });

  await call("Someone else tries to pay for Ada's booking", "POST", `/api/bookings/${booking.reference}/pay`, {
    user: "mallory",
    body: { paymentToken: "tok_success" },
  });

  await call("Ada tries again with a card that works", "POST", `/api/bookings/${booking.reference}/pay`, {
    user: "ada",
    body: { paymentToken: "tok_success" },
  });

  await call("Ada pays a second time (refused, and not charged again)", "POST", `/api/bookings/${booking.reference}/pay`, {
    user: "ada",
    body: { paymentToken: "tok_success" },
  });

  const after = await call("The event now shows the seats left", "GET", `/api/events/${event.id}`);
  console.log(`\n   (the card was charged ${app.paymentGateway.getCharges().length} time(s); seats left: ${after.tiers[0].seatsLeft})`);
} finally {
  app.server.closeAllConnections();
  await new Promise((resolve) => app.server.close(resolve));
}
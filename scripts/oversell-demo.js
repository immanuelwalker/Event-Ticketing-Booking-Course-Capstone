// THE OVERSELL DEMO: 50 people try to buy the last ticket at the same moment.
//
//   npm run oversell
//
// It runs the same contest twice on a real SQLite database:
//   BEFORE: the Build 4 way (look, wait, write)
//   AFTER:  the real bookingService, which reserves seats in the database

import { openDatabase } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createEventService } from "../src/services/eventService.js";
import { createBookingService } from "../src/services/bookingService.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";
import { newReference } from "../src/domain/ids.js";
import { naiveBookTickets } from "../test/helpers/naiveBooking.js";

const PEOPLE = 50;

// A fresh database with ONE event that has exactly 1 seat.
async function setUp() {
  const db = openDatabase(":memory:");
  const repo = createSqliteRepository({ db });
  const events = createEventService({ repo });
  const bookings = createBookingService({ repo, paymentGateway: createMockPaymentGateway() });

  const event = await events.createEvent({
    userId: "org-1",
    input: { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One", date: "2027-02-20T10:00:00+01:00" },
  });
  const tier = await events.addTier({
    userId: "org-1",
    eventId: event.id,
    input: { name: "Student", priceKobo: 1_500_000, capacity: 1 },
  });
  await events.publishEvent({ userId: "org-1", eventId: event.id });
  return { db, repo, bookings, tier };
}

// Everyone presses "Book" at the same moment: all 50 start before any finishes.
async function contest(label, book) {
  const { db, tier, ...rest } = await setUp();
  const results = await Promise.allSettled(
    Array.from({ length: PEOPLE }, (_, i) => book({ ...rest, tierId: tier.id, userId: `person-${i}` })),
  );

  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  const soldOut = results.filter((r) => r.status === "rejected" && r.reason?.code === "SOLD_OUT").length;
  const other = PEOPLE - succeeded - soldOut;
  const { sold, capacity } = db.prepare("SELECT sold, capacity FROM ticket_tiers WHERE id = ?").get(tier.id);
  const rows = db.prepare("SELECT COUNT(*) AS n FROM bookings").get().n;

  console.log(`\n=== ${label} ===`);
  console.log(`  ${PEOPLE} people tried to book the last seat (capacity ${capacity}).`);
  console.log(`  bookings that succeeded : ${succeeded}`);
  console.log(`  rejected as SOLD_OUT    : ${soldOut}${other ? `   (other errors: ${other})` : ""}`);
  console.log(`  booking rows in the database: ${rows}`);
  console.log(`  seat counter says "sold": ${sold} of ${capacity}`);
  console.log(
    succeeded === 1 && sold === capacity
      ? "  RESULT: correct. Exactly one person got the seat."
      : `  RESULT: WRONG. ${succeeded} people were promised ONE seat, and the counter says ${sold}.`,
  );
  db.close();
}

await contest("BEFORE: the Build 4 way (look, wait, write)", ({ repo, tierId, userId }) =>
  naiveBookTickets(repo, { tierId, quantity: 1, userId, reference: newReference() }),
);

await contest("AFTER: the real bookingService (reserve seats in the database)", ({ bookings, tierId, userId }) =>
  bookings.bookTickets({ userId, input: { tierId, quantity: 1 } }),
);
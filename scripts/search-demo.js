import {
  createStore,
  createEvent,
  addTier,
  publishEvent,
  listEventSummaries,
} from "../src/domain/inventory.js";
import { searchEvents } from "../src/domain/eventSearch.js";
import { DomainError } from "../src/domain/errors.js";

const naira = (kobo) =>
  kobo === null
    ? "no price"
    : new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(kobo / 100);

// --- Set up some events -------------------------------------------------------
const store = createStore();

function add(title, city, date, tiers, publish = true) {
  const event = createEvent(store, { title, city, venue: "Main Hall", date });
  for (const [name, priceKobo, capacity] of tiers) {
    addTier(store, event.id, { name, priceKobo, capacity });
  }
  if (publish) publishEvent(store, event.id);
}

add("Lagos JavaScript Meetup", "Lagos", "2026-12-10T18:00:00+01:00", [["Free RSVP", 0, 150], ["Supporter", 500_000, 30]]);
add("Intro to SQL Workshop", "Abuja", "2026-12-05T10:00:00+01:00", [["Student", 1_500_000, 15]]);
add("West Africa DevCon", "Lagos", "2026-12-05T09:00:00+01:00", [["Early Bird", 2_000_000, 100], ["Standard", 3_500_000, 300]]);
add("Women in Tech Hackathon", "Ibadan", "2026-12-20T09:00:00+01:00", [["Participant", 500_000, 80]]);
add("Secret Draft Event", "Lagos", "2026-12-01", [["General", 100_000, 10]], false); // NOT published

const summaries = listEventSummaries(store);

function show(title, list) {
  console.log(`\n=== ${title} ===`);
  if (list.length === 0) console.log("  (no events)");
  for (const e of list) {
    console.log(`  ${e.date.slice(0, 16)}  ${e.title.padEnd(26)} ${e.city.padEnd(7)} from ${naira(e.cheapestPriceKobo).padEnd(12)} seats ${e.seatsLeft}`);
  }
}

show(`All public events (${summaries.length}; the draft is hidden)`, summaries);
show('Search "JAVASCRIPT"', searchEvents(summaries, { q: "JAVASCRIPT" }));
show('City "lagos", sorted by date', searchEvents(summaries, { city: "lagos" }, "date"));
show("Cheapest tier up to ₦20,000, sorted by price", searchEvents(summaries, { maxPriceKobo: 2_000_000 }, "price"));
show("Up to 2026-12-05 (the whole day counts)", searchEvents(summaries, { to: "2026-12-05" }, "date"));
show("Most seats left first", searchEvents(summaries, {}, "availability"));

// --- The original list must be unchanged ------------------------------------------
console.log(`\nOriginal list still has ${summaries.length} events, first is "${summaries[0].title}" (unchanged).`);

// --- Bad input is rejected --------------------------------------------------------
console.log("\n=== Bad input ===");
for (const [label, run] of [
  ["date 2026-02-30", () => searchEvents(summaries, { from: "2026-02-30" })],
  ["price 10.5", () => searchEvents(summaries, { maxPriceKobo: 10.5 })],
  ['sort "popularity"', () => searchEvents(summaries, {}, "popularity")],
]) {
  try {
    run();
    console.log(`  ${label}: accepted (this would be a bug)`);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    console.log(`  ${label}: rejected with ${error.code}`);
  }
}
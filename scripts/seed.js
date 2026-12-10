// SEED THE DATABASE: fill it once with sample data.
//
//   npm run seed
//
// It goes through the real services (so the data obeys every rule), and it
// refuses to run twice: if the database already has events it does nothing.
// To start again, stop the server and delete the file in data/.

import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createEventService } from "../src/services/eventService.js";

const config = loadConfig();
const db = openDatabase(config.databasePath);
const repo = createSqliteRepository({ db });
const events = createEventService({ repo });

const existing = db.prepare("SELECT COUNT(*) AS n FROM events").get().n;
if (existing > 0) {
  console.log(`The database already has ${existing} event(s), so nothing was added.`);
  console.log(`(${config.databasePath})`);
  db.close();
  process.exit(0);
}

// The users table is not used by the API until login arrives (Build 7), but
// it is filled so you can see what it will hold.
const insertUser = db.prepare(
  "INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
);
const now = new Date().toISOString();
for (const [id, name, email, role] of [
  ["org-1", "Tunde Organizer", "tunde@example.com", "organizer"],
  ["ada", "Ada Attendee", "ada@example.com", "attendee"],
  ["bola", "Bola Attendee", "bola@example.com", "attendee"],
  ["staff-1", "Sade Staff", "sade@example.com", "staff"],
]) {
  insertUser.run(id, name, email, role, now);
}

// The sample events from the README. Prices are in kobo.
const samples = [
  {
    event: { title: "Lagos JavaScript Meetup", city: "Lagos", venue: "Yaba Hub", date: "2027-02-12T18:00:00+01:00" },
    tiers: [["Free RSVP", 0, 150], ["Supporter", 500_000, 30]],
  },
  {
    event: { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One, Wuse 2", date: "2027-02-20T10:00:00+01:00" },
    tiers: [["Student", 1_500_000, 15], ["Standard", 2_500_000, 15]],
  },
  {
    event: { title: "West Africa DevCon", city: "Lagos", venue: "Eko Convention Centre", date: "2027-03-05T09:00:00+01:00" },
    tiers: [["Early Bird", 2_000_000, 100], ["Standard", 3_500_000, 300], ["Workshop Add-on", 1_000_000, 40]],
  },
  {
    event: { title: "Women in Tech Hackathon", city: "Ibadan", venue: "Innovation Hall", date: "2027-03-20T09:00:00+01:00" },
    tiers: [["Participant", 500_000, 80], ["Mentor", 0, 20]],
  },
];

for (const { event, tiers } of samples) {
  const created = await events.createEvent({ userId: "org-1", input: event });
  for (const [name, priceKobo, capacity] of tiers) {
    await events.addTier({ userId: "org-1", eventId: created.id, input: { name, priceKobo, capacity } });
  }
  await events.publishEvent({ userId: "org-1", eventId: created.id });
  console.log(`  added "${created.title}" with ${tiers.length} tier(s)`);
}

// One draft, so you can see that drafts stay hidden from the public list.
const draft = await events.createEvent({
  userId: "org-1",
  input: { title: "Secret Draft Event", city: "Lagos", venue: "TBA", date: "2027-04-01T18:00:00+01:00" },
});
console.log(`  added "${draft.title}" (a draft, not public)`);

console.log(`\nSeeded ${samples.length} published events, 1 draft and 4 users into ${config.databasePath}`);
db.close();
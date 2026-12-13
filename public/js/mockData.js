// FAKE DATA, shaped exactly like the answers of the real API
// (see docs/api-examples.md): an event has its tiers, each tier has `sold`
// and `capacity`, and prices are whole kobo. Everything is published.
//
// The mix is on purpose, so every screen state can be seen:
//   - a tier that is SOLD OUT inside an event that still has other tiers
//   - a whole event that is sold out
//   - a tier with exactly 1 seat left
//   - free and paid tiers, and several cities
//   - two events at the same moment (to see ties sorted by title)

const tier = (eventId, slug, name, priceKobo, capacity, sold) => ({
  id: `${eventId}-${slug}`,
  eventId,
  name,
  priceKobo,
  capacity,
  sold,
});

const event = (id, title, city, venue, date, tiers) => ({
  id,
  organizerId: "org-1",
  title,
  city,
  venue,
  date, // an ISO time in UTC
  status: "published",
  tiers: tiers.map((t) => tier(id, ...t)),
});

export const MOCK_EVENTS = [
  event("evt-lagos-js", "Lagos JavaScript Meetup", "Lagos", "Yaba Hub", "2027-02-12T17:00:00.000Z", [
    ["free", "Free RSVP", 0, 150, 112],
    ["supporter", "Supporter", 500_000, 30, 30], // SOLD OUT
  ]),
  event("evt-rust-night", "Rust Systems Night", "Lagos", "Yaba Hub", "2027-02-12T17:00:00.000Z", [
    ["general", "General", 300_000, 25, 25], // the whole event is SOLD OUT
  ]),
  event("evt-sql", "Intro to SQL Workshop", "Abuja", "Hub One, Wuse 2", "2027-02-20T09:00:00.000Z", [
    ["student", "Student", 1_500_000, 15, 15], // SOLD OUT
    ["standard", "Standard", 2_500_000, 15, 12], // 3 left
  ]),
  event("evt-devcon", "West Africa DevCon", "Lagos", "Eko Convention Centre", "2027-03-05T08:00:00.000Z", [
    ["early", "Early Bird", 2_000_000, 100, 100], // SOLD OUT
    ["standard", "Standard", 3_500_000, 300, 140],
    ["addon", "Workshop Add-on", 1_000_000, 40, 38], // 2 left
  ]),
  event("evt-hackathon", "Women in Tech Hackathon", "Ibadan", "Innovation Hall", "2027-03-20T08:00:00.000Z", [
    ["participant", "Participant", 500_000, 80, 20],
    ["mentor", "Mentor", 0, 20, 5],
  ]),
  event("evt-data-abuja", "Abuja Data and AI Meetup", "Abuja", "Silicon Hub", "2027-04-08T16:00:00.000Z", [
    ["free", "Free RSVP", 0, 60, 18],
  ]),
  event("evt-ph-cloud", "Port Harcourt Cloud Day", "Port Harcourt", "Rivers Tech Park", "2027-04-24T08:00:00.000Z", [
    ["standard", "Standard", 1_200_000, 120, 60],
    ["premium", "Premium", 4_500_000, 20, 19], // exactly 1 seat left
  ]),
  event("evt-kano-mobile", "Kano Mobile Dev Summit", "Kano", "Bayero Auditorium", "2027-05-15T08:00:00.000Z", [
    ["student", "Student", 400_000, 200, 40],
    ["standard", "Standard", 1_000_000, 200, 70],
  ]),
];
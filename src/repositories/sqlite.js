// THE SQLITE REPOSITORY
//
// Same job as memory.js (load and save, no business rules) and the SAME
// methods, so a service works with either one and never has to change.
//
// Three rules for every query in this file:
//
//   1. PLACEHOLDERS ONLY. Values are always passed separately (?), never
//      joined into the SQL text. Joining strings together is how SQL
//      INJECTION happens: a title like  x'); DROP TABLE events; --  would
//      become part of the command. With a placeholder it is just text.
//
//   2. THE DATABASE DOES THE ATOMIC STEPS. Anything that must happen as one
//      indivisible step (reserving seats) is a single SQL statement, not
//      "read in JavaScript, then write in JavaScript".
//
//   3. NO BUSINESS RULES. This file does not know what a full tier means to a
//      customer, or who may cancel. It reports facts (true or false).
//
// The `db` is handed in, not imported, like every dependency in this project.

// ---- rows (snake_case columns) <-> objects (camelCase fields) -----------------

const toEvent = (row) =>
  row === undefined
    ? null
    : {
        id: row.id,
        organizerId: row.organizer_id,
        title: row.title,
        city: row.city,
        venue: row.venue,
        date: row.date,
        status: row.status,
      };

const toTier = (row) =>
  row === undefined
    ? null
    : {
        id: row.id,
        eventId: row.event_id,
        name: row.name,
        priceKobo: row.price_kobo,
        capacity: row.capacity,
        sold: row.sold,
      };

const toBooking = (row) => {
  if (row === undefined) return null;
  const booking = {
    id: row.id,
    reference: row.reference,
    eventId: row.event_id,
    tierId: row.tier_id,
    userId: row.user_id,
    quantity: row.quantity,
    totalKobo: row.total_kobo,
    status: row.status,
    createdAt: row.created_at,
  };
  // paidAt and chargeId exist together, and only once the booking was paid.
  if (row.paid_at !== null) {
    booking.paidAt = row.paid_at;
    booking.chargeId = row.charge_id;
  }
  return booking;
};

function assertWholePositive(quantity) {
  // A mistake in OUR code, not bad user input, so it fails loudly.
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new TypeError("quantity must be a positive whole number");
  }
}

/** @param {{ db: import("node:sqlite").DatabaseSync }} dependencies */
export function createSqliteRepository({ db }) {
  // A statement is prepared (parsed) once and reused.
  const sql = {
    upsertEvent: db.prepare(
      `INSERT INTO events (id, organizer_id, title, city, venue, date, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         organizer_id = excluded.organizer_id, title = excluded.title, city = excluded.city,
         venue = excluded.venue, date = excluded.date, status = excluded.status`,
    ),
    getEvent: db.prepare("SELECT * FROM events WHERE id = ?"),
    listEvents: db.prepare("SELECT * FROM events ORDER BY rowid"),
    listPublishedEvents: db.prepare("SELECT * FROM events WHERE status = 'published' ORDER BY rowid"),

    upsertTier: db.prepare(
      `INSERT INTO ticket_tiers (id, event_id, name, price_kobo, capacity, sold)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         event_id = excluded.event_id, name = excluded.name, price_kobo = excluded.price_kobo,
         capacity = excluded.capacity, sold = excluded.sold`,
    ),
    getTier: db.prepare("SELECT * FROM ticket_tiers WHERE id = ?"),
    listTiers: db.prepare("SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid"),

    // THE FIX FOR S08. One statement that checks AND changes in a single step:
    //   "add these seats, but ONLY IF they still fit".
    // SQLite runs a statement as one indivisible unit, so two requests cannot
    // both slip in between the check and the change.
    reserveSeats: db.prepare(
      "UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity",
    ),
    releaseSeats: db.prepare(
      "UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold - ? >= 0",
    ),

    upsertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, event_id, tier_id, user_id, quantity, total_kobo, status, created_at, paid_at, charge_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (reference) DO UPDATE SET
         status = excluded.status, paid_at = excluded.paid_at, charge_id = excluded.charge_id`,
    ),
    getBooking: db.prepare("SELECT * FROM bookings WHERE reference = ?"),
    transitionBooking: db.prepare("UPDATE bookings SET status = ? WHERE reference = ? AND status = ?"),
  };

  // Every method is async, like a real database client would be. The calls
  // inside are synchronous, so each method runs from start to finish without
  // another request getting in the middle of it.
  return {
    // ----- events -----
    async saveEvent(e) {
      sql.upsertEvent.run(e.id, e.organizerId, e.title, e.city, e.venue, e.date, e.status);
    },
    async getEvent(id) {
      return toEvent(sql.getEvent.get(id));
    },
    async listEvents({ publishedOnly = false } = {}) {
      return (publishedOnly ? sql.listPublishedEvents : sql.listEvents).all().map(toEvent);
    },

    // ----- tiers -----
    async saveTier(t) {
      sql.upsertTier.run(t.id, t.eventId, t.name, t.priceKobo, t.capacity, t.sold);
    },
    async getTier(id) {
      return toTier(sql.getTier.get(id));
    },
    async listTiers(eventId) {
      return sql.listTiers.all(eventId).map(toTier);
    },

    /**
     * Take `quantity` seats IF they still fit. Returns true if we got them,
     * false if there were not enough. `changes` is how many rows the UPDATE
     * changed: 1 means we won the seats, 0 means the guard said no.
     */
    async reserveSeats(tierId, quantity) {
      assertWholePositive(quantity);
      return sql.reserveSeats.run(quantity, tierId, quantity).changes === 1;
    },

    /** Give seats back. Returns false if that would make the count negative. */
    async releaseSeats(tierId, quantity) {
      assertWholePositive(quantity);
      return sql.releaseSeats.run(quantity, tierId, quantity).changes === 1;
    },

    // ----- bookings -----
    async saveBooking(b) {
      sql.upsertBooking.run(
        b.id, b.reference, b.eventId, b.tierId, b.userId, b.quantity, b.totalKobo,
        b.status, b.createdAt, b.paidAt ?? null, b.chargeId ?? null,
      );
    },
    async getBookingByReference(reference) {
      return toBooking(sql.getBooking.get(reference));
    },

    /**
     * Change a booking's status ONLY IF it still has the status we expect.
     * Returns true if we made the change. If two requests try the same move
     * at once, exactly one gets true.
     */
    async transitionBooking(reference, from, to) {
      return sql.transitionBooking.run(to, reference, from).changes === 1;
    },
  };
}
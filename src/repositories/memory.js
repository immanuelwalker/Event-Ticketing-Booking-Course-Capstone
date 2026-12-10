// THE IN-MEMORY REPOSITORY
//
// A repository loads and saves data. That is ALL it does. It contains no
// business rules: it does not know what a full tier is, or who may cancel a
// booking. The services decide; the repository only stores.
//
// Every method is ASYNC even though memory is instant. A real database call
// takes time, so the services are written with `await` from the start. In
// Build 5 this file is replaced by SQLite and the services do not change.
//
// It hands out COPIES (structuredClone), never the stored objects, so no
// caller can change stored data by accident. To change something you load it,
// change your copy, and save it again.
//
// `latencyMs` adds an artificial pause to every call. It is 0 normally. The
// race demo (npm run race) turns it on to imitate a slow database.

export function createMemoryRepository({ latencyMs = 0 } = {}) {
  const events = new Map(); // id -> event
  const tiers = new Map(); // id -> tier
  const bookings = new Map(); // reference -> booking

  const pause =
    latencyMs > 0
      ? () => new Promise((resolve) => setTimeout(resolve, latencyMs))
      : () => Promise.resolve();

  const out = (value) => (value === undefined ? null : structuredClone(value));

  function assertWholePositive(quantity) {
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      throw new TypeError("quantity must be a positive whole number");
    }
  }

  return {
    // ----- events -----
    async saveEvent(event) {
      await pause();
      events.set(event.id, structuredClone(event));
    },
    async getEvent(id) {
      await pause();
      return out(events.get(id));
    },
    /** Events in the order they were created. */
    async listEvents({ publishedOnly = false } = {}) {
      await pause();
      const all = [...events.values()];
      return structuredClone(publishedOnly ? all.filter((e) => e.status === "published") : all);
    },

    // ----- tiers -----
    async saveTier(tier) {
      await pause();
      tiers.set(tier.id, structuredClone(tier));
    },
    async getTier(id) {
      await pause();
      return out(tiers.get(id));
    },
    /** The tiers of one event, in the order they were added. */
    async listTiers(eventId) {
      await pause();
      return structuredClone([...tiers.values()].filter((t) => t.eventId === eventId));
    },

    // ----- atomic steps (the same contract as the SQLite repository) -----
    //
    // "Atomic" means: nothing can happen between the check and the change. In
    // this file that is true only because there is NO `await` between them.
    // The pause comes FIRST. If it were placed between the check and the
    // change, another request could sneak in, and this would be the very bug
    // Build 5 exists to fix.

    /** Take `quantity` seats IF they still fit. True if we got them. */
    async reserveSeats(tierId, quantity) {
      assertWholePositive(quantity);
      await pause();
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + quantity > tier.capacity) return false;
      tier.sold += quantity;
      return true;
    },

    /** Give seats back. False if that would make the count negative. */
    async releaseSeats(tierId, quantity) {
      assertWholePositive(quantity);
      await pause();
      const tier = tiers.get(tierId);
      if (!tier || tier.sold - quantity < 0) return false;
      tier.sold -= quantity;
      return true;
    },

    // ----- bookings -----
    async saveBooking(booking) {
      await pause();
      bookings.set(booking.reference, structuredClone(booking));
    },
    async getBookingByReference(reference) {
      await pause();
      return out(bookings.get(reference));
    },

    /**
     * Change a booking's status ONLY IF it still has the status we expect.
     * True if we made the change. Of two simultaneous tries, exactly one wins.
     */
    async transitionBooking(reference, from, to) {
      await pause();
      const booking = bookings.get(reference);
      if (!booking || booking.status !== from) return false;
      booking.status = to;
      return true;
    },
  };
}
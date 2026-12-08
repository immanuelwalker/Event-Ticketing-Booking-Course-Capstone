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

    // ----- bookings -----
    async saveBooking(booking) {
      await pause();
      bookings.set(booking.reference, structuredClone(booking));
    },
    async getBookingByReference(reference) {
      await pause();
      return out(bookings.get(reference));
    },
  };
}
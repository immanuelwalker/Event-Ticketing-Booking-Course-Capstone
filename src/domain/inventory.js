import { DomainError, ErrorCodes } from "./errors.js";
import { newId, newReference, normaliseReference } from "./ids.js";
import { Queue } from "./waitlistQueue.js";
import { BookingState, assertTransition } from "./bookingStateMachine.js";
import {
  LIMITS,
  requireObject,
  validateNewEvent,
  validateNewTier,
  validateQuantity,
  validatePersonName,
} from "./validation.js";
import {
  seatsLeft,
  describeTier,
  assertEventPublished,
  assertCanPublish,
  assertSeatsAvailable,
  totalFor,
  summariseEvent,
} from "./bookingRules.js";

// THE IN-MEMORY DOMAIN (Builds 1 and 2)
//
// Everything lives in one object in memory. The scripts (demo, benchmark,
// probe) and the early tests use it directly.
//
// Since Build 4 the real application does NOT use this file. It uses the
// services (src/services/) and a repository (src/repositories/). Both share
// the SAME rules as this file: validation.js, bookingRules.js and the state
// machine. So a rule is written once, and this file only does the storing.
//
//   events    id        -> event
//   tiers     id        -> tier
//   bookings  reference -> booking   <- this Map gives O(1) lookup by reference
//   waitlists tierId    -> { queue, names }

export const MAX_TICKETS_PER_BOOKING = LIMITS.MAX_TICKETS_PER_BOOKING;

export function createStore() {
  return {
    events: new Map(),
    tiers: new Map(),
    bookings: new Map(),
    waitlists: new Map(),
  };
}

// Rule of this module: VALIDATE EVERYTHING FIRST, CHANGE THINGS AFTERWARDS.
// If anything is wrong we throw before touching the store, so a failed call
// leaves no half-finished changes behind.

function fail(code, message) {
  throw new DomainError(code, message);
}

function getEvent(store, eventId) {
  const event = store.events.get(eventId);
  if (!event) fail(ErrorCodes.NOT_FOUND, `No event with id ${eventId}`);
  return event;
}

function getTier(store, tierId) {
  const tier = store.tiers.get(tierId);
  if (!tier) fail(ErrorCodes.NOT_FOUND, `No ticket tier with id ${tierId}`);
  return tier;
}

// Callers receive COPIES, never the real objects inside the store. Otherwise
// outside code could write tier.sold = 0 and quietly break the capacity rule.
// structuredClone makes a DEEP copy, so arrays inside (like tierIds) are
// copied too. A shallow { ...object } copy would still share them.
function copy(object) {
  return structuredClone(object);
}

// ---------------------------------------------------------------------------
// Events and tiers
// ---------------------------------------------------------------------------

/**
 * Create an event as a DRAFT. (S02)
 * Drafts are hidden from the public list until the event is published.
 */
export function createEvent(store, input) {
  const event = {
    id: newId(),
    ...validateNewEvent(input),
    status: "draft",
    tierIds: [],
  };
  store.events.set(event.id, event);
  return copy(event);
}

/**
 * Add a ticket tier to an event. (S03)
 * Price is in whole kobo and can be 0 for free tickets.
 * Capacity must be at least 1.
 */
export function addTier(store, eventId, input) {
  const event = getEvent(store, eventId);

  const tier = {
    id: newId(),
    eventId,
    ...validateNewTier(input),
    sold: 0,
  };

  // Only now that every field is valid do we change the store.
  store.tiers.set(tier.id, tier);
  event.tierIds.push(tier.id);
  return describeTier(copy(tier));
}

/**
 * Publish an event so it appears on the public list. (S04)
 * An event with no ticket tiers cannot be published (INVALID_STATE).
 * Publishing an already-published event is harmless: nothing changes.
 */
export function publishEvent(store, eventId) {
  const event = getEvent(store, eventId);
  assertCanPublish(event, event.tierIds);
  event.status = "published";
  return copy(event);
}

/**
 * Take an event off the public list. (S04)
 * Existing bookings are kept. Unpublishing a draft is harmless.
 */
export function unpublishEvent(store, eventId) {
  const event = getEvent(store, eventId);
  event.status = "draft";
  return copy(event);
}

/**
 * One flat summary per event, ready to search, filter and sort.
 * By default only PUBLISHED events are returned, so drafts stay hidden.
 */
export function listEventSummaries(store, { publishedOnly = true } = {}) {
  const summaries = [];

  for (const event of store.events.values()) {
    if (publishedOnly && event.status !== "published") continue;
    const tiers = event.tierIds.map((id) => store.tiers.get(id));
    summaries.push(summariseEvent(event, tiers));
  }

  return summaries;
}

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

/**
 * Book 1 to 10 tickets from one tier of a PUBLISHED event. (S06)
 * The booking starts as "pending". Payment (Build 4) will confirm it.
 * If there are not enough seats, throws SOLD_OUT and changes nothing.
 */
export function bookTickets(store, input) {
  // 1. Validate everything.
  const { tierId, quantity, attendeeName } = requireObject(input, "booking");
  const name = validatePersonName(attendeeName);
  const count = validateQuantity(quantity);
  const tier = getTier(store, tierId);
  assertEventPublished(getEvent(store, tier.eventId));

  // 2. Check the capacity rule.
  assertSeatsAvailable(tier, count);

  // 3. Prepare the booking. Make a reference that is not already used.
  let reference = newReference();
  while (store.bookings.has(reference)) {
    reference = newReference();
  }

  const booking = {
    id: newId(),
    reference,
    eventId: tier.eventId,
    tierId: tier.id,
    attendeeName: name,
    quantity: count,
    totalKobo: totalFor(tier, count),
    status: BookingState.PENDING,
    createdAt: new Date().toISOString(),
  };

  // 4. Only now change the store. These lines cannot fail.
  tier.sold += count;
  store.bookings.set(reference, booking);

  return copy(booking);
}

/**
 * Cancel a booking and release its seats.
 * Cancelling a second time is an error.
 *
 * Returns the cancelled booking and `nextInLine`: the person at the front of
 * that tier's waitlist (or null). We only NAME them here. We do not remove
 * them from the line or give them a seat. Offering seats comes in Build 8.
 */
export function cancelBooking(store, reference) {
  const booking = store.bookings.get(normaliseReference(reference));
  if (!booking) {
    fail(ErrorCodes.NOT_FOUND, `No booking with reference ${reference}`);
  }
  if (booking.status === BookingState.CANCELLED) {
    fail(
      ErrorCodes.ALREADY_CANCELLED,
      `Booking ${booking.reference} is already cancelled`,
    );
  }
  // The state machine decides whether this booking may be cancelled at all.
  // A refunded or checked-in booking is final, so it is refused here
  // (INVALID_TRANSITION) before anything is changed.
  assertTransition(booking.status, BookingState.CANCELLED);

  const tier = getTier(store, booking.tierId);

  booking.status = BookingState.CANCELLED;
  tier.sold -= booking.quantity; // release exactly the seats this booking held

  const waitlist = store.waitlists.get(tier.id);
  const next = waitlist ? waitlist.queue.peek() : undefined;

  return {
    booking: copy(booking),
    seatsLeft: seatsLeft(tier),
    nextInLine: next ? copy(next) : null,
  };
}

/**
 * Find a booking by its reference code in O(1) using a Map.
 * Returns the booking, or null when there is no such booking. (Searching and
 * finding nothing is a normal answer, not an error.)
 */
export function findBookingByReference(store, reference) {
  const booking = store.bookings.get(normaliseReference(reference));
  return booking ? copy(booking) : null;
}

// ---------------------------------------------------------------------------
// Waitlist
// ---------------------------------------------------------------------------

/**
 * Join the waitlist for a sold-out tier of a published event.
 * First in, first out.
 * - Only allowed while the tier is sold out.
 * - The same person cannot join the same waitlist twice.
 * Returns their position in line (1 = front).
 */
export function joinWaitlist(store, input) {
  const { tierId, attendeeName } = requireObject(input, "waitlist entry");
  const name = validatePersonName(attendeeName);
  const tier = getTier(store, tierId);
  assertEventPublished(getEvent(store, tier.eventId));

  if (seatsLeft(tier) > 0) {
    fail(
      ErrorCodes.NOT_SOLD_OUT,
      `"${tier.name}" still has ${seatsLeft(tier)} seat(s). Book instead of waiting`,
    );
  }

  let waitlist = store.waitlists.get(tier.id);
  if (!waitlist) {
    // `names` is a Set so "is this person already waiting?" is an O(1) check.
    waitlist = { queue: new Queue(), names: new Set() };
    store.waitlists.set(tier.id, waitlist);
  }

  const key = name.toLowerCase();
  if (waitlist.names.has(key)) {
    fail(ErrorCodes.ALREADY_WAITLISTED, `${name} is already on this waitlist`);
  }

  waitlist.names.add(key);
  waitlist.queue.enqueue({
    attendeeName: name,
    tierId: tier.id,
    joinedAt: new Date().toISOString(),
  });

  return { position: waitlist.queue.size };
}

/** Helper for demos and later builds: how many seats are left in a tier. */
export function getSeatsLeft(store, tierId) {
  return seatsLeft(getTier(store, tierId));
}
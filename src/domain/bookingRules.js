import { DomainError, ErrorCodes } from "./errors.js";

// BOOKING AND EVENT RULES
//
// Pure functions: plain data goes in, a decision comes out (or a DomainError
// is thrown). They never read or write the data store. That is what lets the
// old in-memory code AND the new services use exactly the same rules.

/** Seats not yet taken. Never stored, always worked out from the tier. */
export function seatsLeft(tier) {
  return tier.capacity - tier.sold;
}

/** A tier as clients see it: the stored fields plus the seats left. */
export function describeTier(tier) {
  return { ...tier, seatsLeft: seatsLeft(tier) };
}

/** People can only book or wait for events on the public list. */
export function assertEventPublished(event) {
  if (event.status !== "published") {
    throw new DomainError(
      ErrorCodes.INVALID_STATE,
      `"${event.title}" is not published, so it cannot take bookings`,
    );
  }
}

/** An event with nothing to buy cannot be published. */
export function assertCanPublish(event, tiers) {
  if (tiers.length === 0) {
    throw new DomainError(
      ErrorCodes.INVALID_STATE,
      `"${event.title}" has no ticket tiers, so it cannot be published`,
    );
  }
}

/** The capacity rule: ask for more seats than are left and it is SOLD_OUT. */
export function assertSeatsAvailable(tier, quantity) {
  const remaining = seatsLeft(tier);
  if (quantity > remaining) {
    throw new DomainError(
      ErrorCodes.SOLD_OUT,
      remaining === 0
        ? `"${tier.name}" is sold out`
        : `Only ${remaining} seat(s) left in "${tier.name}", you asked for ${quantity}`,
    );
  }
}

/** Whole kobo times a whole number is whole kobo. */
export function totalFor(tier, quantity) {
  return tier.priceKobo * quantity;
}

/**
 * One flat summary of an event, ready to search, filter and sort.
 *   cheapestPriceKobo  the lowest tier price, or null if there are no tiers
 *   seatsLeft          seats still available across ALL tiers
 */
export function summariseEvent(event, tiers) {
  return {
    id: event.id,
    title: event.title,
    city: event.city,
    venue: event.venue,
    date: event.date,
    status: event.status,
    tierCount: tiers.length,
    cheapestPriceKobo:
      tiers.length === 0 ? null : Math.min(...tiers.map((tier) => tier.priceKobo)),
    seatsLeft: tiers.reduce((total, tier) => total + seatsLeft(tier), 0),
  };
}
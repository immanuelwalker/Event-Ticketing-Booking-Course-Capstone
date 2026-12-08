import { DomainError, ErrorCodes } from "../domain/errors.js";
import { newId } from "../domain/ids.js";
import {
  requireObject,
  rejectUnknownKeys,
  requireUserId,
  validateId,
  validateNewEvent,
  validateNewTier,
} from "../domain/validation.js";
import { assertCanPublish, describeTier, summariseEvent } from "../domain/bookingRules.js";
import { searchEvents as searchSummaries } from "../domain/eventSearch.js";

// THE EVENT SERVICE: one function per use case for organizers and browsers.
//
// A service does three things, in this order:
//   1. check the input (using the shared rules in src/domain/)
//   2. ask the rules whether the action is allowed
//   3. load and save through the repository
//
// The repository is handed in as an argument. This file never imports it, so
// the same service works with memory today and SQLite in Build 5.

/**
 * @param {{ repo: object, makeId?: () => string }} dependencies
 */
export function createEventService({ repo, makeId = newId }) {
  // ----- helpers -------------------------------------------------------------

  async function loadEvent(eventId) {
    const id = validateId(eventId, "eventId");
    const event = await repo.getEvent(id);
    if (!event) throw new DomainError(ErrorCodes.NOT_FOUND, `No event with id ${id}`);
    return event;
  }

  // Only the organizer who created an event may change it.
  function assertOrganizer(event, userId) {
    if (event.organizerId !== userId) {
      throw new DomainError(ErrorCodes.FORBIDDEN, "Only the organizer of this event can do that");
    }
  }

  // An event as clients see it: its fields plus its tiers, each with seats left.
  async function withTiers(event) {
    const tiers = await repo.listTiers(event.id);
    return { ...event, tiers: tiers.map(describeTier) };
  }

  // ----- use cases -----------------------------------------------------------

  /** S02: create an event. It starts as a draft, owned by the caller. */
  async function createEvent({ userId, input }) {
    const organizerId = requireUserId(userId);
    rejectUnknownKeys(requireObject(input, "event"), ["title", "city", "venue", "date"], "event");

    const event = {
      id: makeId(),
      organizerId,
      ...validateNewEvent(input),
      status: "draft",
    };
    await repo.saveEvent(event);
    return withTiers(event);
  }

  /** S03: add a ticket tier to one of your events. */
  async function addTier({ userId, eventId, input }) {
    const caller = requireUserId(userId);
    const event = await loadEvent(eventId);
    assertOrganizer(event, caller);

    rejectUnknownKeys(requireObject(input, "tier"), ["name", "priceKobo", "capacity"], "tier");
    const tier = { id: makeId(), eventId: event.id, ...validateNewTier(input), sold: 0 };

    await repo.saveTier(tier);
    return describeTier(tier);
  }

  /** S04: publish one of your events. It needs at least one tier. */
  async function publishEvent({ userId, eventId }) {
    const caller = requireUserId(userId);
    const event = await loadEvent(eventId);
    assertOrganizer(event, caller);

    const tiers = await repo.listTiers(event.id);
    assertCanPublish(event, tiers);

    event.status = "published";
    await repo.saveEvent(event);
    return withTiers(event);
  }

  /** S04: take one of your events off the public list. Its bookings are kept. */
  async function unpublishEvent({ userId, eventId }) {
    const caller = requireUserId(userId);
    const event = await loadEvent(eventId);
    assertOrganizer(event, caller);

    event.status = "draft";
    await repo.saveEvent(event);
    return withTiers(event);
  }

  /**
   * Look at one event. A published event is public. A draft is visible only
   * to its organizer; everyone else is told it does not exist.
   */
  async function getEvent({ userId, eventId }) {
    const event = await loadEvent(eventId);
    const isOrganizer = userId !== undefined && event.organizerId === userId;
    if (event.status !== "published" && !isOrganizer) {
      throw new DomainError(ErrorCodes.NOT_FOUND, `No event with id ${event.id}`);
    }
    return withTiers(event);
  }

  /** S05: search, filter and sort PUBLISHED events. Uses the shared search rules. */
  async function searchEvents({ criteria = {}, sortBy = "date" } = {}) {
    const events = await repo.listEvents({ publishedOnly: true });
    const summaries = await Promise.all(
      events.map(async (event) => summariseEvent(event, await repo.listTiers(event.id))),
    );
    return searchSummaries(summaries, criteria, sortBy);
  }

  return { createEvent, addTier, publishEvent, unpublishEvent, getEvent, searchEvents };
}
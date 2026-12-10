import { DomainError, ErrorCodes } from "../domain/errors.js";
import { newId, newReference, normaliseReference } from "../domain/ids.js";
import {
  requireObject,
  rejectUnknownKeys,
  requireUserId,
  validateId,
  validateQuantity,
  validatePaymentToken,
} from "../domain/validation.js";
import {
  assertEventPublished,
  assertSeatsAvailable,
  totalFor,
} from "../domain/bookingRules.js";
import { BookingState, assertTransition } from "../domain/bookingStateMachine.js";

// THE BOOKING SERVICE: booking, paying and cancelling.
//
// Same pattern as the event service: check the input, ask the rules, then
// load and save through the repository. The repository and the payment
// gateway are handed in; this file imports neither.
//
// HOW THIS SERVICE STAYS SAFE WHEN MANY REQUESTS ARRIVE AT ONCE (Build 5)
//
// In Build 4 this file LOOKED at the seat count, awaited, then WROTE it back.
// Fifty requests all looked before any wrote, so all fifty were promised the
// last seat. Now the two steps that must never be split are done by the
// repository as ONE atomic operation:
//
//   reserveSeats(tier, n)        "take n seats, but only if they still fit"
//   transitionBooking(ref, a, b) "change status a -> b, but only if it is still a"
//
// A request that loses either contest is told so (true or false) and stops.
//
// STILL OPEN: paying. Two simultaneous Pay requests can both reach the payment
// gateway before either marks the booking paid (see `npm run race`).

/**
 * @param {{ repo: object, paymentGateway: object, now?: () => Date, makeId?: () => string, makeReference?: () => string }} dependencies
 */
export function createBookingService({
  repo,
  paymentGateway,
  now = () => new Date(),
  makeId = newId,
  makeReference = newReference,
}) {
  // ----- helpers -------------------------------------------------------------

  async function loadBooking(reference) {
    const booking = await repo.getBookingByReference(normaliseReference(reference));
    if (!booking) {
      throw new DomainError(ErrorCodes.NOT_FOUND, "No booking with that reference");
    }
    return booking;
  }

  // A booking belongs to the person who made it.
  function assertOwner(booking, userId) {
    if (booking.userId !== userId) {
      throw new DomainError(ErrorCodes.FORBIDDEN, "This booking belongs to someone else");
    }
  }

  // ----- use cases -----------------------------------------------------------

  /** S06: book 1 to 10 tickets from one tier. The booking starts as pending. */
  async function bookTickets({ userId, input }) {
    const caller = requireUserId(userId);
    const body = requireObject(input, "booking");
    rejectUnknownKeys(body, ["tierId", "quantity"], "booking");
    const tierId = validateId(body.tierId, "tierId");
    const quantity = validateQuantity(body.quantity);

    const tier = await repo.getTier(tierId);
    if (!tier) throw new DomainError(ErrorCodes.NOT_FOUND, `No ticket tier with id ${tierId}`);
    const event = await repo.getEvent(tier.eventId);
    assertEventPublished(event);

    let reference = makeReference();
    while (await repo.getBookingByReference(reference)) {
      reference = makeReference();
    }

    // THE FIX FOR S08. Ask the repository to take the seats IF THEY STILL FIT,
    // as one atomic step. No separate "are there enough?" check comes first,
    // because between a check and a write another request can run.
    const reserved = await repo.reserveSeats(tier.id, quantity);
    if (!reserved) {
      // We lost. Read the tier again only to give the customer an honest message.
      const fresh = (await repo.getTier(tier.id)) ?? tier;
      assertSeatsAvailable(fresh, quantity); // throws SOLD_OUT with the exact numbers
      throw new DomainError(ErrorCodes.SOLD_OUT, `"${tier.name}" just sold out`);
    }

    const booking = {
      id: makeId(),
      reference,
      eventId: tier.eventId,
      tierId: tier.id,
      userId: caller,
      quantity,
      totalKobo: totalFor(tier, quantity),
      status: BookingState.PENDING,
      createdAt: now().toISOString(),
    };

    try {
      await repo.saveBooking(booking);
    } catch (error) {
      // The seats are ours but the booking could not be saved. Give them back,
      // so a failed save never leaves seats locked forever.
      await repo.releaseSeats(tier.id, quantity);
      throw error;
    }
    return booking;
  }

  /**
   * S07: pay for a booking with a mock payment token.
   *   success  -> the booking becomes paid
   *   declined -> PAYMENT_DECLINED, the booking stays pending, try again
   * Only the person who made the booking can pay for it.
   */
  async function payBooking({ userId, reference, input }) {
    const caller = requireUserId(userId);
    const body = requireObject(input, "payment");
    rejectUnknownKeys(body, ["paymentToken"], "payment");
    const token = validatePaymentToken(body.paymentToken);

    const booking = await loadBooking(reference);
    assertOwner(booking, caller);

    // Ask the state machine BEFORE touching the payment gateway. A cancelled
    // booking, or one that is already paid, is refused here, so the card is
    // never charged for a payment that cannot happen.
    assertTransition(booking.status, BookingState.PAID);

    // A free booking has nothing to charge.
    let chargeId = null;
    if (booking.totalKobo > 0) {
      const result = await paymentGateway.charge({ amountKobo: booking.totalKobo, token });
      if (result.status !== "succeeded") {
        // The booking is untouched, so the attendee can try again.
        throw new DomainError(
          ErrorCodes.PAYMENT_DECLINED,
          `The payment was declined (${result.reason}). The booking is still pending, so you can try again`,
        );
      }
      chargeId = result.chargeId;
    }

    booking.status = BookingState.PAID;
    booking.paidAt = now().toISOString();
    booking.chargeId = chargeId;
    await repo.saveBooking(booking);
    return booking;
  }

  // Is this booking allowed to be cancelled right now? Throws the right error if not.
  function assertCancellable(booking) {
    if (booking.status === BookingState.CANCELLED) {
      throw new DomainError(
        ErrorCodes.ALREADY_CANCELLED,
        `Booking ${booking.reference} is already cancelled`,
      );
    }
    // Final states (refunded, checked_in) are refused here.
    assertTransition(booking.status, BookingState.CANCELLED);

    if (booking.status !== BookingState.PENDING) {
      throw new DomainError(
        ErrorCodes.INVALID_STATE,
        "Only unpaid bookings can be cancelled for now. Cancelling a paid booking, with a refund, comes in Build 8",
      );
    }
  }

  /**
   * Cancel your own UNPAID booking and release its seats.
   * Paid bookings need a refund, which arrives in Build 8.
   */
  async function cancelBooking({ userId, reference }) {
    const caller = requireUserId(userId);
    const booking = await loadBooking(reference);
    assertOwner(booking, caller);
    assertCancellable(booking);

    // Claim the cancellation: pending -> cancelled, but ONLY IF it is still
    // pending. If two cancels arrive together, exactly one wins this, so the
    // seats are released exactly once.
    const won = await repo.transitionBooking(
      booking.reference,
      BookingState.PENDING,
      BookingState.CANCELLED,
    );
    if (!won) {
      // Someone changed the booking after we read it. Look again and report
      // what really happened (usually: it was already cancelled).
      const fresh = await loadBooking(reference);
      assertCancellable(fresh);
      throw new DomainError(ErrorCodes.INVALID_STATE, "The booking changed while cancelling. Please try again");
    }

    const released = await repo.releaseSeats(booking.tierId, booking.quantity);
    if (!released) {
      // The seat counter and the bookings disagree. That is a bug, never the
      // customer's fault, so it becomes a logged 500, not a polite message.
      throw new Error(`Seat counter out of sync for tier ${booking.tierId}`);
    }

    return { ...booking, status: BookingState.CANCELLED };
  }

  /** Look at your own booking. */
  async function getBooking({ userId, reference }) {
    const caller = requireUserId(userId);
    const booking = await loadBooking(reference);
    assertOwner(booking, caller);
    return booking;
  }

  return { bookTickets, payBooking, cancelBooking, getBooking };
}
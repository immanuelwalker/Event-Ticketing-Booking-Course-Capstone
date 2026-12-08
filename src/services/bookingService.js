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
// KNOWN GAP, ON PURPOSE (Build 5 fixes it): several of these functions LOOK
// at data, then `await`, then WRITE it back. Between the look and the write,
// another request can sneak in and act on the same data. See
// `npm run race` for proof. The brief says: no locks or transactions yet.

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
    assertSeatsAvailable(tier, quantity);

    let reference = makeReference();
    while (await repo.getBookingByReference(reference)) {
      reference = makeReference();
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

    tier.sold += quantity;
    await repo.saveTier(tier);
    await repo.saveBooking(booking);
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

  /**
   * Cancel your own UNPAID booking and release its seats.
   * Paid bookings need a refund, which arrives in Build 8.
   */
  async function cancelBooking({ userId, reference }) {
    const caller = requireUserId(userId);
    const booking = await loadBooking(reference);
    assertOwner(booking, caller);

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

    const tier = await repo.getTier(booking.tierId);
    booking.status = BookingState.CANCELLED;
    tier.sold -= booking.quantity; // release exactly the seats this booking held

    await repo.saveTier(tier);
    await repo.saveBooking(booking);
    return booking;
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
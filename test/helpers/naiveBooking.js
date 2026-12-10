import { DomainError, ErrorCodes } from "../../src/domain/errors.js";

// THE BUG, KEPT ON PURPOSE (for the demo and as a test control).
//
// This is how bookTickets worked in Build 4. It is shown here, outside src/,
// so we can run it side by side with the fixed version.
//
//     1. LOOK   at how many seats are left
//     2. WAIT   (any `await` is a moment when another request can run)
//     3. WRITE  the new seat count back
//
// Fifty requests all do step 1 before any of them reaches step 3, so all fifty
// see "1 seat left" and all fifty succeed.
export async function naiveBookTickets(repo, { tierId, quantity, userId, reference }) {
  const tier = await repo.getTier(tierId); // 1. LOOK
  if (tier.capacity - tier.sold < quantity) {
    throw new DomainError(ErrorCodes.SOLD_OUT, "sold out");
  }

  tier.sold += quantity; // 2. (the await below is the gap)
  await repo.saveTier(tier); // 3. WRITE: overwrites with a number that may be stale

  const booking = {
    id: `naive-${reference}`,
    reference,
    eventId: tier.eventId,
    tierId,
    userId,
    quantity,
    totalKobo: tier.priceKobo * quantity,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  await repo.saveBooking(booking);
  return booking;
}
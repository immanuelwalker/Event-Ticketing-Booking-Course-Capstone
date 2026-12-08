import { randomBytes } from "node:crypto";

// A MOCK PAYMENT GATEWAY
//
// It pretends to be a payment company such as Paystack or Stripe. No money
// moves, and no card number is ever involved.
//
// Real gateways never want your server to touch card numbers. The browser
// sends the card straight to the gateway and gets back a TOKEN, a harmless
// stand-in like "tok_success". Our server only ever sees the token. That is
// exactly how this mock works too:
//
//   tok_success  ->  the charge succeeds
//   tok_declined ->  the card is declined
//   anything else -> declined (unknown token)

export const TEST_TOKENS = Object.freeze({
  SUCCESS: "tok_success",
  DECLINED: "tok_declined",
});

/**
 * @param {{ latencyMs?: number }} options
 *   latencyMs  how long a charge "takes" (0 normally; the race demo makes it slow)
 */
export function createMockPaymentGateway({ latencyMs = 0 } = {}) {
  const charges = []; // every SUCCESSFUL charge, so tests can count them

  async function charge({ amountKobo, token } = {}) {
    // These are mistakes in OUR code, not bad user input, so they crash loudly.
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
      throw new TypeError("charge() needs amountKobo as a positive whole number");
    }
    if (typeof token !== "string") {
      throw new TypeError("charge() needs a payment token");
    }

    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));

    if (token === TEST_TOKENS.SUCCESS) {
      const chargeId = `ch_${randomBytes(8).toString("hex")}`;
      charges.push({ chargeId, amountKobo });
      return { status: "succeeded", chargeId };
    }
    if (token === TEST_TOKENS.DECLINED) {
      return { status: "declined", reason: "card_declined" };
    }
    return { status: "declined", reason: "unknown_token" };
  }

  return {
    charge,
    /** Successful charges so far (a copy). Used by tests to check "charged only once". */
    getCharges: () => structuredClone(charges),
  };
}
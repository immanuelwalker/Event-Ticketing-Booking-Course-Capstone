import { test } from "node:test";
import assert from "node:assert/strict";
import {
  withApi,
  createEvent,
  addTier,
  publish,
  publishedEvent,
  book,
} from "./helpers/apiHarness.js";
import { createMockPaymentGateway } from "../src/lib/mockPaymentGateway.js";

// A gateway that also records every charge() ATTEMPT (successful or not), so
// tests can prove the card was charged exactly N times, or not at all.
function spyGateway() {
  const real = createMockPaymentGateway();
  const attempts = [];
  return {
    attempts,
    charge: async (args) => {
      attempts.push(args);
      return real.charge(args);
    },
    getCharges: real.getCharges,
  };
}

async function seatsLeft(call, eventId) {
  const res = await call("GET", `/api/events/${eventId}`, { user: "org-1" });
  return res.json.tiers[0].seatsLeft;
}

// ---------------------------------------------------------------------------
// S06: book tickets
// ---------------------------------------------------------------------------

test("S06: booking 2 of 3 seats makes a pending booking priced in whole kobo, leaving 1 seat", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { priceKobo: 500_000, capacity: 3 } });
    const res = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity: 2 } });

    assert.equal(res.status, 201);
    assert.equal(res.json.status, "pending");
    assert.equal(res.json.quantity, 2);
    assert.equal(res.json.totalKobo, 1_000_000);
    assert.ok(Number.isInteger(res.json.totalKobo));
    assert.equal(res.json.userId, "ada");
    assert.equal(res.json.tierId, tier.id);
    assert.equal(res.json.eventId, event.id);
    assert.match(res.json.reference, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(res.headers.get("location"), `/api/bookings/${res.json.reference}`);
    assert.equal(await seatsLeft(call, event.id), 1);
  });
});

test("S06: asking for 2 when 1 seat is left gives 409 SOLD_OUT and nothing changes", async () => {
  await withApi({}, async ({ call, repo }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 3 } });
    await book(call, tier.id, 2);

    const res = await call("POST", "/api/bookings", { user: "bola", body: { tierId: tier.id, quantity: 2 } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "SOLD_OUT");

    assert.equal(await seatsLeft(call, event.id), 1);
    assert.equal((await repo.getTier(tier.id)).sold, 2);
  });
});

test("S06: a quantity of 0, negative, fractional or more than 10 gives 400 VALIDATION", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 100 } });
    for (const quantity of [0, -1, 1.5, 11, 100, "2", null, undefined, [2], true]) {
      const res = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity } });
      assert.equal(res.status, 400, `quantity ${JSON.stringify(quantity)}`);
      assert.equal(res.json.error.code, "VALIDATION");
    }
    assert.equal(await seatsLeft(call, event.id), 100);

    const ten = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity: 10 } });
    assert.equal(ten.status, 201); // exactly 10 is allowed
  });
});

test("S06: booking a tier that does not exist gives 404, and a missing tierId gives 400", async () => {
  await withApi({}, async ({ call }) => {
    const unknown = await call("POST", "/api/bookings", { user: "ada", body: { tierId: "no-such-tier", quantity: 1 } });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, "NOT_FOUND");

    for (const body of [{ quantity: 1 }, { tierId: "", quantity: 1 }, { tierId: 5, quantity: 1 }, { tierId: "x".repeat(101), quantity: 1 }]) {
      const res = await call("POST", "/api/bookings", { user: "ada", body });
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    }
  });
});

test("S06: booking a DRAFT event gives 409 INVALID_STATE and nothing changes", async () => {
  await withApi({}, async ({ call }) => {
    const event = await createEvent(call);
    const tier = await addTier(call, event.id, "org-1", { capacity: 5 });

    const res = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity: 1 } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "INVALID_STATE");
    assert.equal(await seatsLeft(call, event.id), 5);
  });
});

test("S06: an unpublished event stops taking bookings", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call);
    await call("POST", `/api/events/${event.id}/unpublish`, { user: "org-1" });
    const res = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity: 1 } });
    assert.equal(res.status, 409);
  });
});

test("S06: unknown fields in a booking are refused (you cannot set your own price or status)", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    for (const extra of [{ totalKobo: 1 }, { status: "paid" }, { userId: "someone-else" }]) {
      const res = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.id, quantity: 1, ...extra } });
      assert.equal(res.status, 400, JSON.stringify(extra));
    }
  });
});

test("S06: every booking gets its own reference code", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call, { tier: { capacity: 50 } });
    const refs = new Set();
    for (let i = 0; i < 30; i++) refs.add((await book(call, tier.id, 1)).reference);
    assert.equal(refs.size, 30);
  });
});

test("a booking is looked up by its reference, in any capitals", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);

    const res = await call("GET", `/api/bookings/${booking.reference.toLowerCase()}`, { user: "ada" });
    assert.equal(res.status, 200);
    assert.equal(res.json.reference, booking.reference);
    assert.equal((await call("GET", "/api/bookings/ZZZZ-ZZZZ", { user: "ada" })).status, 404);
  });
});

// ---------------------------------------------------------------------------
// S07: pay with a mock payment
// ---------------------------------------------------------------------------

test("S07: paying a pending booking with a valid mock card makes it paid and shows the reference", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call, { tier: { priceKobo: 500_000, capacity: 3 } });
    const booking = await book(call, tier.id, 2);

    const res = await call("POST", `/api/bookings/${booking.reference}/pay`, {
      user: "ada",
      body: { paymentToken: "tok_success" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.json.status, "paid");
    assert.equal(res.json.reference, booking.reference);
    assert.ok(res.json.paidAt);
    assert.ok(res.json.chargeId.startsWith("ch_"));

    // charged once, for exactly the booking total
    assert.equal(gateway.getCharges().length, 1);
    assert.equal(gateway.getCharges()[0].amountKobo, 1_000_000);

    const again = await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" });
    assert.equal(again.json.status, "paid");
  });
});

test("S07: a declined card gives 402 PAYMENT_DECLINED, the booking stays pending, and the attendee can try again", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const payUrl = `/api/bookings/${booking.reference}/pay`;

    const declined = await call("POST", payUrl, { user: "ada", body: { paymentToken: "tok_declined" } });
    assert.equal(declined.status, 402);
    assert.equal(declined.json.error.code, "PAYMENT_DECLINED");

    const still = await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" });
    assert.equal(still.json.status, "pending");
    assert.equal(still.json.paidAt, undefined);
    assert.equal(gateway.getCharges().length, 0, "nothing was charged");

    // try again with a card that works
    const retry = await call("POST", payUrl, { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.status, "paid");
    assert.equal(gateway.getCharges().length, 1);
  });
});

test("S07: declining several times in a row still leaves the booking pending", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    for (let i = 0; i < 3; i++) {
      const res = await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "ada", body: { paymentToken: "tok_declined" } });
      assert.equal(res.status, 402);
    }
    assert.equal((await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" })).json.status, "pending");
  });
});

test("S07: an unrecognised but well-formed token is declined, not accepted", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const res = await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "ada", body: { paymentToken: "tok_whatever" } });
    assert.equal(res.status, 402);
  });
});

test("S07: paying a cancelled booking gives 409 INVALID_TRANSITION and the card is not charged", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });

    const res = await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "INVALID_TRANSITION");
    assert.equal(gateway.attempts.length, 0, "the gateway must not even be asked");
  });
});

test("S07: paying a booking that is already paid is rejected and the card is charged only once", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const payUrl = `/api/bookings/${booking.reference}/pay`;

    assert.equal((await call("POST", payUrl, { user: "ada", body: { paymentToken: "tok_success" } })).status, 200);
    const second = await call("POST", payUrl, { user: "ada", body: { paymentToken: "tok_success" } });

    assert.equal(second.status, 409);
    assert.equal(second.json.error.code, "INVALID_TRANSITION");
    assert.equal(gateway.attempts.length, 1, "the gateway was asked once");
    assert.equal(gateway.getCharges().length, 1, "and charged once");
  });
});

test("S07: only the person who made the booking can pay for it (403), and nothing is charged", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1, "ada");

    const res = await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "mallory", body: { paymentToken: "tok_success" } });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "FORBIDDEN");
    assert.equal(gateway.attempts.length, 0);
    assert.equal((await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" })).json.status, "pending");
  });
});

test("S07: paying an unknown reference gives 404", async () => {
  await withApi({}, async ({ call }) => {
    const res = await call("POST", "/api/bookings/ZZZZ-ZZZZ/pay", { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(res.status, 404);
  });
});

test("S07: a missing or malformed payment token gives 400 VALIDATION and the gateway is never asked", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const payUrl = `/api/bookings/${booking.reference}/pay`;

    for (const body of [{}, { paymentToken: "" }, { paymentToken: 5 }, { paymentToken: null }, { paymentToken: "success" }, { paymentToken: "TOK_SUCCESS" }, { paymentToken: "tok_" + "a".repeat(50) }]) {
      const res = await call("POST", payUrl, { user: "ada", body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error.code, "VALIDATION");
    }
    const noBody = await call("POST", payUrl, { user: "ada" });
    assert.equal(noBody.status, 400);
    assert.equal(gateway.attempts.length, 0);
  });
});

test("SECURITY: a card number is refused, never reaches the payment code, and is not echoed back", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const payUrl = `/api/bookings/${booking.reference}/pay`;
    const cardNumber = "4242424242424242";

    const asToken = await call("POST", payUrl, { user: "ada", body: { paymentToken: cardNumber } });
    assert.equal(asToken.status, 400);
    assert.ok(!asToken.text.includes(cardNumber), "the card number must not be echoed back");

    const asField = await call("POST", payUrl, { user: "ada", body: { paymentToken: "tok_success", cardNumber, cvv: "123" } });
    assert.equal(asField.status, 400);
    assert.ok(!asField.text.includes(cardNumber));
    assert.ok(!asField.text.includes("123"));

    assert.equal(gateway.attempts.length, 0);
    assert.equal((await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" })).json.status, "pending");
  });
});

test("S07: a free booking is paid without charging anything", async () => {
  const gateway = spyGateway();
  await withApi({ paymentGateway: gateway }, async ({ call }) => {
    const { tier } = await publishedEvent(call, { tier: { name: "Free RSVP", priceKobo: 0, capacity: 10 } });
    const booking = await book(call, tier.id, 2);
    assert.equal(booking.totalKobo, 0);

    const res = await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "paid");
    assert.equal(res.json.chargeId, null);
    assert.equal(gateway.attempts.length, 0);
  });
});

test("S07: the reference works in any capitals when paying", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1);
    const res = await call("POST", `/api/bookings/${booking.reference.toLowerCase()}/pay`, { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(res.status, 200);
  });
});

// ---------------------------------------------------------------------------
// Cancelling an unpaid booking
// ---------------------------------------------------------------------------

test("CANCEL: an unpaid booking can be cancelled and its seats are released", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 5 } });
    const booking = await book(call, tier.id, 3);
    assert.equal(await seatsLeft(call, event.id), 2);

    const res = await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "cancelled");
    assert.equal(await seatsLeft(call, event.id), 5);
  });
});

test("CANCEL: cancelling twice gives 409 ALREADY_CANCELLED and does not release seats twice", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 5 } });
    const booking = await book(call, tier.id, 2);
    await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });

    const again = await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, "ALREADY_CANCELLED");
    assert.equal(await seatsLeft(call, event.id), 5, "not 7");
  });
});

test("CANCEL: a paid booking cannot be cancelled yet (409 INVALID_STATE) and keeps its seats", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 5 } });
    const booking = await book(call, tier.id, 2);
    await call("POST", `/api/bookings/${booking.reference}/pay`, { user: "ada", body: { paymentToken: "tok_success" } });

    const res = await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "INVALID_STATE");
    assert.equal(await seatsLeft(call, event.id), 3);
    assert.equal((await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" })).json.status, "paid");
  });
});

test("CANCEL: refunded and checked-in bookings are final, so cancelling gives 409 INVALID_TRANSITION", async () => {
  await withApi({}, async ({ call, repo }) => {
    const { tier } = await publishedEvent(call, { tier: { capacity: 10 } });
    for (const finalState of ["refunded", "checked_in"]) {
      const booking = await book(call, tier.id, 1);
      // No refund or check-in code exists yet (Builds 8 and 9), so put the booking there directly.
      const stored = await repo.getBookingByReference(booking.reference);
      await repo.saveBooking({ ...stored, status: finalState });

      const res = await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "ada" });
      assert.equal(res.status, 409, finalState);
      assert.equal(res.json.error.code, "INVALID_TRANSITION");
    }
  });
});

test("CANCEL: only the person who made the booking can cancel it (403)", async () => {
  await withApi({}, async ({ call }) => {
    const { event, tier } = await publishedEvent(call, { tier: { capacity: 5 } });
    const booking = await book(call, tier.id, 2, "ada");

    const res = await call("POST", `/api/bookings/${booking.reference}/cancel`, { user: "mallory" });
    assert.equal(res.status, 403);
    assert.equal(await seatsLeft(call, event.id), 3);
  });
});

test("CANCEL: an unknown reference gives 404", async () => {
  await withApi({}, async ({ call }) => {
    assert.equal((await call("POST", "/api/bookings/ZZZZ-ZZZZ/cancel", { user: "ada" })).status, 404);
  });
});

test("CANCEL: a cancelled booking frees seats that someone else can then book", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call, { tier: { capacity: 1 } });
    const ada = await book(call, tier.id, 1, "ada");
    const full = await call("POST", "/api/bookings", { user: "bola", body: { tierId: tier.id, quantity: 1 } });
    assert.equal(full.status, 409);

    await call("POST", `/api/bookings/${ada.reference}/cancel`, { user: "ada" });
    const bola = await call("POST", "/api/bookings", { user: "bola", body: { tierId: tier.id, quantity: 1 } });
    assert.equal(bola.status, 201);
  });
});

// ---------------------------------------------------------------------------
// Private bookings
// ---------------------------------------------------------------------------

test("PRIVACY: you can only look at your own booking (403 for anyone else)", async () => {
  await withApi({}, async ({ call }) => {
    const { tier } = await publishedEvent(call);
    const booking = await book(call, tier.id, 1, "ada");
    assert.equal((await call("GET", `/api/bookings/${booking.reference}`, { user: "ada" })).status, 200);
    const other = await call("GET", `/api/bookings/${booking.reference}`, { user: "mallory" });
    assert.equal(other.status, 403);
    assert.equal(other.json.error.code, "FORBIDDEN");
  });
});

// ---------------------------------------------------------------------------
// The whole story, in the order of docs/api-examples.md
// ---------------------------------------------------------------------------

test("FLOW: create -> add tier -> publish -> search -> book -> pay, end to end", async () => {
  await withApi({}, async ({ call }) => {
    const created = await call("POST", "/api/events", {
      user: "org-1",
      body: { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One, Wuse 2", date: "2026-11-14T10:00:00+01:00" },
    });
    assert.equal(created.status, 201);
    const eventId = created.json.id;

    const tier = await call("POST", `/api/events/${eventId}/tiers`, { user: "org-1", body: { name: "Student", priceKobo: 1_500_000, capacity: 3 } });
    assert.equal(tier.status, 201);

    assert.deepEqual((await call("GET", "/api/events?q=sql")).json.events, []); // still a draft

    assert.equal((await call("POST", `/api/events/${eventId}/publish`, { user: "org-1" })).status, 200);

    const found = await call("GET", "/api/events?q=sql&city=abuja&sort=price");
    assert.equal(found.json.events.length, 1);
    assert.equal(found.json.events[0].seatsLeft, 3);

    const booked = await call("POST", "/api/bookings", { user: "ada", body: { tierId: tier.json.id, quantity: 2 } });
    assert.equal(booked.status, 201);
    assert.equal(booked.json.totalKobo, 3_000_000);

    const paid = await call("POST", `/api/bookings/${booked.json.reference}/pay`, { user: "ada", body: { paymentToken: "tok_success" } });
    assert.equal(paid.status, 200);
    assert.equal(paid.json.status, "paid");

    const after = await call("GET", `/api/events/${eventId}`);
    assert.equal(after.json.tiers[0].seatsLeft, 1);
  });
});

// ---------------------------------------------------------------------------
// Errors are always the same shape, even when the server itself breaks
// ---------------------------------------------------------------------------

test("a broken repository gives a safe 500 and leaks nothing", async () => {
  const brokenRepo = new Proxy(
    {},
    {
      get: () => async () => {
        throw new Error("db password is hunter2 at C:\\secret\\db.js");
      },
    },
  );
  await withApi({ repo: brokenRepo }, async ({ call, logger }) => {
    const res = await call("POST", "/api/events", {
      user: "org-1",
      body: { title: "T", city: "C", venue: "V", date: "2026-12-10T18:00:00+01:00" },
    });
    assert.equal(res.status, 500);
    assert.equal(res.json.error.code, "INTERNAL_ERROR");
    for (const leak of ["hunter2", "secret", "db.js", "stack"]) {
      assert.ok(!res.text.includes(leak), `leaked "${leak}"`);
    }
    assert.equal(logger.errors.length, 1);
  });
});

test("the API routes answer the wrong method with 405 and unknown paths with 404", async () => {
  await withApi({}, async ({ call }) => {
    const wrongMethod = await call("DELETE", "/api/events");
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET, POST");

    assert.equal((await call("GET", "/api/bookings")).status, 405);
    assert.equal((await call("GET", "/api/nope")).status, 404);
    assert.equal((await call("GET", "/api/events/1/tiers/2/3")).status, 404);
  });
});
# Build 4: Working REST API (in memory)

*Week 7. Starts from the finished state of Build 3.*

**I deliver:** an API that works end to end with data held in memory: create events and tiers, publish, search, book, pay with a mock payment, and cancel an unpaid booking.

**I practise:** REST design, status codes, validation, `async`/`await`, separating routes from rules.

## Done when

- [x] Every call in `docs/api-examples.md` works with `curl`.
- [x] Errors always come back in the same shape.
- [x] `npm test` includes API-level tests.

## Stories in this build

S02 to S06 now pass through the API as well, with the criteria from [Build 2](build-2.md). S07 is new.

### S07: As an attendee, I want to pay for a booking (mock payment), so that the booking is confirmed

- **Given** a pending booking
  **When** the attendee pays with a valid mock card
  **Then** the booking becomes paid and the reference code is shown.
- **Given** a pending booking
  **When** the mock card is declined
  **Then** the request is rejected with `PAYMENT_DECLINED`, the booking stays pending, and the attendee can try again.
- **Given** a cancelled booking
  **When** someone tries to pay for it
  **Then** the request is rejected with `INVALID_TRANSITION`.
- **Given** a booking that is already paid
  **When** the attendee pays again
  **Then** the request is rejected and the card is charged only once.

## The API

Until Build 7 the caller identifies themselves with an `x-user-id` header.

| Call | Who | Story | Success | Main errors |
|---|---|---|---|---|
| `POST /api/events` | any caller (becomes the organizer) | S02 | 201 | 400, 401 |
| `POST /api/events/:id/tiers` | the event's organizer | S03 | 201 | 400, 401, 403, 404 |
| `POST /api/events/:id/publish` | the event's organizer | S04 | 200 | 401, 403, 404, 409 |
| `POST /api/events/:id/unpublish` | the event's organizer | S04 | 200 | 401, 403, 404 |
| `GET /api/events` | anyone | S05 | 200 | 400 |
| `GET /api/events/:id` | anyone (drafts: the organizer only) | | 200 | 404 |
| `POST /api/bookings` | any caller | S06 | 201 | 400, 401, 404, 409 |
| `POST /api/bookings/:reference/pay` | the person who booked | S07 | 200 | 400, 401, 402, 403, 404, 409 |
| `POST /api/bookings/:reference/cancel` | the person who booked | | 200 | 401, 403, 404, 409 |
| `GET /api/bookings/:reference` | the person who booked | | 200 | 401, 403, 404 |

One example for every call is in [api-examples.md](api-examples.md).

## Rules I decided on (where the brief was silent)

| Decision | Why |
|---|---|
| Added **unpublish**, `GET /api/events/:id` and `GET /api/bookings/:reference`, which the brief's route list does not name | S04 says "publish **and unpublish**" and must pass through the API. The two GETs are the only way to check seats left and a booking's state. |
| Only the organizer who created an event can add tiers, publish or unpublish it (**403 `FORBIDDEN`**) | The brief only gives the "booking paid by its owner" rule, but without this anyone could publish anyone's event. |
| A draft is visible only to its organizer. Everyone else gets **404** | The public must never see unpublished events. |
| A booking can only be viewed, paid or cancelled by the person who made it (**403**) | The brief says only that it can be *paid* by its owner. The same logic applies to the rest. |
| Payment uses a **token** (`tok_success`, `tok_declined`). The API never accepts a card number | Real gateways give the browser a token so a server never touches card numbers. A token that looks like a card number is refused with 400 and is **never repeated back**. |
| **Unknown fields are refused** in every request body | A client that sends `cardNumber` or `status: "paid"` by mistake (or on purpose) gets an error, not silent acceptance. |
| The state machine is asked **before** the card is charged | So a cancelled or already-paid booking is refused first, and the card is never charged for a payment that cannot happen. |
| A **free** booking (0 kobo) becomes paid without calling the gateway | There is nothing to charge. |
| `PAYMENT_DECLINED` is HTTP **402**, `UNAUTHENTICATED` is **401**, `FORBIDDEN` is **403** | These are the standard meanings of those statuses. |
| Only **unpaid** bookings can be cancelled. A paid one gives 409 `INVALID_STATE` | The brief says "unpaid bookings only for now". Refunds are Build 8. |
| `x-user-id` must be 1 to 64 letters, digits, `_` or `-` | A header from a stranger needs a limit like any other input. |
| Text, price and capacity now have **limits**: title 120, city 80, venue 120, tier name 60, person name 100 characters, no control characters, price at most 1,000,000,000 kobo, capacity at most 1,000,000 | The API takes input from strangers. The price ceiling also makes price x 10 tickets always an exact number. This closes Build 1 gaps 1 to 4 in the AI log. |
| In `GET /api/events`: blank values are ignored, a repeated name keeps the **last** value, unknown names are **refused** | Blank means "no filter", like an empty search box. A typo such as `maxPriceCents` should fail loudly. |
| Services are built by functions that **receive** the repository and gateway (`createEventService({ repo })`). They never import them | The brief requires it. It is also what lets Build 5 swap in SQLite without touching a service. |
| `src/compose.js` is the one file that plugs repository, gateway, services and routes together | Someone has to. This keeps every other file free of that knowledge. |
| Money fields are `...Kobo`, not `...Cents` | This project stores kobo. |

## Things I was unsure about

1. **403 or 404 for someone else's booking?** I used 403 because it is clear. A 404 would not even confirm the reference exists. References are random enough that guessing is not realistic, but Build 7 may want to change it.
2. **Can an organizer book their own event?** Nothing forbids it, so I allowed it.
3. **Can an event with paid bookings be unpublished?** I allowed it, because the brief says its bookings are kept.
4. **The future of `inventory.js`.** It is no longer used by the API, only by the demo scripts and early tests. It could be deleted later, but it is useful for the demos for now.

## Known gaps, on purpose (Build 5 fixes them)

The brief says: *do not add locks or transactions yet.* The services **look** at data, then `await`, then **write** it back. If two requests are in that gap at the same moment, both act on stale data. `npm run race` proves it:

- **Overselling.** With an instant repository the code is safe, but only by luck. When each repository call takes 5 ms (like a real database), 30 people booking a 5-seat tier **all** get a booking. The seat counter is corrupted as well, because each request read "0 sold" and wrote back "1 sold".
- **Double charge.** When the payment takes 20 ms, a double-click on Pay charges the card twice.

Other limits:

- `x-user-id` identifies a caller but proves nothing. Anyone can type any id (Build 7 adds login).
- Everything is lost when the server stops (Build 5 adds SQLite).
- No pagination on `GET /api/events`, no rate limiting, plain HTTP only.

## Files added or changed

| File | Change |
|---|---|
| `src/repositories/memory.js` | **New.** Async repository for events, tiers and bookings. Hands out copies. |
| `src/lib/mockPaymentGateway.js` | **New.** `charge()` that succeeds, or declines. It only ever sees a token. |
| `src/services/eventService.js`, `bookingService.js` | **New.** All the business logic for the API. |
| `src/http/routes/events.js`, `bookings.js`, `index.js` | **New.** Translate HTTP to the services and back. No rules. |
| `src/compose.js` | **New.** Plugs everything together. |
| `src/domain/validation.js` | **New.** Shared input rules with limits. |
| `src/domain/bookingRules.js` | **New.** Capacity, publish and summary rules, pulled out of `inventory.js`. |
| `src/domain/inventory.js` | Uses the shared rules. Behaviour unchanged. Missing arguments now give `VALIDATION`. |
| `src/domain/errors.js`, `src/http/httpErrors.js` | Added `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `PAYMENT_DECLINED` (402). |
| `src/domain/ids.js` | Added `normaliseReference`. |
| `src/http/body.js` | Strips a Windows byte-order mark before parsing JSON. |
| `src/server.js` | Starts the full app. |
| `docs/api-examples.md` | **New.** One `curl` example for every call. |
| `docs/architecture.md` | Updated: the layers now exist. |
| `scripts/api-demo.js`, `race-demo.js` | **New.** Watch the story run, and watch the race happen. |
| `scripts/probe-bad-inputs.js` | Updated for the new limits. |
| `test/api.events.test.js`, `api.search.test.js`, `api.bookings.test.js` | **New.** API-level tests over real HTTP. |
| `test/validation.test.js`, `repositoryAndGateway.test.js`, `architecture.test.js` | **New.** |
| `test/helpers/apiHarness.js` | **New.** Starts the real server and checks every error's shape. |

## Questions I must be able to answer

1. Why do the services **receive** the repository as an argument instead of importing it?
2. Why is the state machine asked **before** the payment gateway is called?
3. What is the difference between 400, 401, 403, 404 and 409?
4. Why does `npm run race` say "ok" with an instant repository and "oversold" with a slow one? What is the gap between the look and the write?
5. Why does the API only accept a payment **token**, never a card number?

[All milestones](milestones.md) · [Build 3](build-3.md) · [Build 5](build-5.md)
# Build 3: Architecture, state machine, server skeleton

*Week 6. Starts from the finished state of Build 2.*

**I deliver:** a layered design (routes, services, rules, data), a booking life cycle written as an explicit state machine, and a web server that answers `/health` and serves static files.

**I practise:** requirements, system architecture, state diagrams, HTTP basics.

## Done when

- [x] A diagram of my architecture and my booking states is in `docs/` (`docs/architecture.md`).
- [x] Invalid state changes (for example paying a cancelled booking) are refused by tests.
- [x] The server starts and `/health` responds.

## Stories in this build

No new stories. The booking state machine is what S07 (pay), S09 (cancel and refund) and S10 (expiry) are built on, so every state and every allowed move is written down here.

## The booking life cycle

| State | Meaning | Moves to |
|---|---|---|
| `pending` | booked, not yet paid | `paid`, `cancelled` |
| `paid` | payment received | `checked_in`, `refunded`, `cancelled` |
| `cancelled` | final | nothing |
| `refunded` | final | nothing |
| `checked_in` | final | nothing |

5 moves are allowed out of 25 possible. The tests check every one of the 25.

## Rules I decided on (where the brief was silent or unclear)

| Decision | Why |
|---|---|
| A move to the **same** state (for example `pending -> pending`) is refused | The brief lists only the five allowed moves, so anything else is illegal. |
| A state name that does not exist gives `VALIDATION`; a real but illegal move gives `INVALID_TRANSITION` | "You sent nonsense" is a different problem from "that is not allowed right now". |
| `cancelBooking` now asks the state machine, but a second cancel still gives `ALREADY_CANCELLED` | Existing behaviour and tests keep working. Cancelling a `refunded` or `checked_in` booking gives `INVALID_TRANSITION` and changes nothing. |
| `INVALID_TRANSITION` becomes HTTP **409** (as do `SOLD_OUT` and `INVALID_STATE`) | 409 means "valid request, but it clashes with the current state". `VALIDATION` is 400 and `NOT_FOUND` is 404. |
| Route handlers receive plain data and return `{ status, body }`. They never see `req` or `res` | Business rules cannot leak into the HTTP layer, and handlers are easy to test. |
| Server errors are `{"error":{"code","message"}}` for **everything**, including missing files | One shape for the client to handle. |
| An unexpected error returns a generic 500. The real details go to the server log only | A stack trace must never reach the client. |
| `HEAD` is supported, and a wrong method on a real path gives **405** with an `Allow` header | Standard HTTP behaviour. It costs almost nothing. |
| Bad JSON is `400 INVALID_JSON`. A body over 1,000,000 bytes is `413 PAYLOAD_TOO_LARGE` | Clear, distinct codes. |
| Hidden files (names starting with `.`) and names containing `:` are never served | Blocks `.env`, `..`, and Windows tricks like `file.txt:hidden`. |
| The server listens on `127.0.0.1` by default (`HOST` changes it) | Only this computer can reach it while developing. |
| A bad `PORT` stops the program with a clear message | Better than silently using the wrong port. |
| `public/index.html` is a plain placeholder | Something real to serve. Build 6 builds the frontend. |

## Things I was unsure about

1. **`paid -> cancelled` versus `paid -> refunded`.** The brief allows both. I read `refunded` as "money went back" and `cancelled` as "ended without a refund". Build 8 decides the real refund policy.
2. **`cancelled -> refunded` is not allowed.** So a paid booking that is cancelled with no refund can never be refunded later. If Build 8 needs "cancel now, refund later", this table must change. The tests will tell me exactly which lines.
3. **When are seats released?** I wrote down: held while `pending`, `paid` and `checked_in`; released on `cancelled` and `refunded`. Only the `cancelled` path is coded so far.

## Known limits (written down, not hidden)

- No login yet, so anyone can call anything (Build 7).
- Plain HTTP only. No HTTPS, rate limiting, CORS or request logging.
- Request bodies must be JSON.
- If a query name repeats (`?x=1&x=2`), the last value wins.
- `src/services/` and `src/repositories/` do not exist yet (Builds 4 and 5). `inventory.js` still mixes rules with in-memory data.

## Files added or changed

| File | Change |
|---|---|
| `docs/architecture.md` | **New.** Layer, data model and booking diagrams, plus one sentence per layer. |
| `src/domain/bookingStateMachine.js` | **New.** States and moves as frozen data, `canTransition`, `assertTransition`. |
| `src/domain/errors.js` | Added `INVALID_TRANSITION`. |
| `src/domain/inventory.js` | `cancelBooking` uses the state machine; status values use named constants. |
| `src/http/router.js` | **New.** Method plus path with `:params`. |
| `src/http/app.js` | **New.** The server, built on `node:http` only. |
| `src/http/httpErrors.js` | **New.** The one error shape and the DomainError-to-status table. |
| `src/http/body.js` | **New.** Reads and parses a JSON body safely. |
| `src/http/staticFiles.js` | **New.** Serves `public/` and cannot be tricked out of it. |
| `src/config.js` | **New.** `PORT` and `HOST` from the environment. |
| `src/server.js` | **New.** The start-up file. |
| `public/index.html` | **New.** Placeholder page. |
| `package.json` | Added `"start": "node src/server.js"`. |
| `test/bookingStateMachine.test.js`, `router.test.js`, `http.test.js`, `config.test.js`, `server.test.js` | **New.** |

## Questions I must be able to answer

1. Why is the life cycle written as **data** instead of if-statements, and what does a final state mean?
2. Why does the layer design say "nothing calls upwards", and why must route handlers never contain business rules?
3. What is path traversal, and why does the static file server check the path in **four** layers?
4. Why does the server return a generic 500 and log the real error, instead of sending the error to the client?
5. What is the difference between `VALIDATION` (400), `NOT_FOUND` (404) and `INVALID_TRANSITION` (409)?

[All milestones](milestones.md) · [Build 2](build-2.md) · [Build 4](build-4.md)
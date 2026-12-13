# Architecture

How DevsAssemble is organized, what each part may and may not do, how the data fits together, and the life cycle of a booking.

## 1. The layers

Requests travel **down** through the layers. Nothing ever calls **upwards**.

```mermaid
flowchart TD
    Client["Browser or other client"]
    Routes["Routes: translate HTTP to plain data and back"]
    Services["Services: one use case each, such as book tickets"]
    Rules["Rules: pure business rules and the booking state machine"]
    Repos["Repositories: load and save data"]
    Store[("Data store: a SQLite file")]

    Client --> Routes
    Routes --> Services
    Services --> Rules
    Services --> Repos
    Repos --> Store
```

What each layer may and may not do:

- **Routes** may read the request, call exactly one service, and turn its result or error into an HTTP response; they may not contain business rules, touch the data store, or call rules or repositories directly.
- **Services** may carry out one use case by asking the rules to decide and the repositories to load and save; they may not know anything about HTTP (no request, no response, no status codes).
- **Rules** may only decide, using the data they are given, and throw a `DomainError` when a rule is broken; they may not read or write data, talk to the network, or call services or routes.
- **Repositories** may read and write the data store and hand back plain objects; they may not contain business rules or know anything about HTTP.

### Where the code is today

| Layer | Folder | Status |
|---|---|---|
| Routes | `src/http/` and `src/http/routes/` | Built. The router, app, static files, the error shape, and the event and booking routes. |
| Services | `src/services/` | Built in Build 4: `eventService.js` and `bookingService.js`. |
| Rules | `src/domain/` | Built: dates, sorting, search, validation, booking rules and the booking state machine. |
| Repositories | `src/repositories/` | Built: `sqlite.js` (the real one, used by the server) and `memory.js` (fast, used by most tests). They share one contract, and a test runs the same checks on both. |
| Data store | `data/devsassemble.db` | Built in Build 5: a SQLite file. `src/db/schema.sql` is its rulebook, `src/db/connection.js` opens it. |
| Outside services | `src/lib/` | The mock payment gateway. It is handed to the services, never imported by them. |
| Website | `public/` | Built in Build 6: plain HTML, CSS and JavaScript. It gets all its data through ONE file, `public/js/api.js`, which is a mock today and calls the real API from Build 7. |
| Plugging it together | `src/compose.js` | The only file that knows which repository and which gateway are in use. |

`src/domain/inventory.js` is the old in-memory version from Builds 1 and 2. The demo scripts and early tests still use it. **The real application does not.** It shares the same rules (`validation.js`, `bookingRules.js`, the state machine) and only does its own storing, so a rule is still written once. It can be retired once nothing else uses it.

**The layer rules are checked by a test.** `test/architecture.test.js` reads the `import` lines of every file in `src/` and fails if a layer reaches where it should not. For example, a route importing a repository, or a rule importing the HTTP layer.

### How a request flows

1. The client sends `POST /api/bookings` with `{"tierId": "...", "quantity": 2}` and an `x-user-id` header.
2. **Routes:** the router finds the handler, and the app reads and parses the JSON body.
3. The route calls `bookingService.bookTickets` with plain data. It knows no rules.
4. The **service** checks the input with the shared validation rules, asks the **repository** for the tier and event, asks the **rules** whether the event is open for bookings, then asks the repository to **reserve the seats in one atomic step** (`UPDATE ... WHERE sold + ? <= capacity`). Whoever wins the seats saves the booking.
5. If a rule is broken, a `DomainError` is thrown. The app turns it into `{"error":{"code":"SOLD_OUT","message":"..."}}` with status 409. Nothing else (no stack trace) ever reaches the client.

### The website (Build 6)

```
index.html / event.html  ->  pages/home.js, event.js  ->  api.js  ->  (mock data today, the real API from Build 7)
                                  |
                       ui.js (builds elements safely), format.js, logic.js, countdown.js
```

The pages never call `fetch`. They ask `api.js`, which returns the same shapes as the real API, so connecting the real server changes one file. Rules enforced by tests: no `innerHTML` anywhere, prices are formatted in one place, no inline scripts or styles in the HTML, and every colour pair meets WCAG AA contrast.

### Who is asking (until Build 7)

There is no login yet. The caller names themselves in the `x-user-id` header. That identifies them, but it does **not** prove who they are, because anyone can type any id. It is enough to build and test the ownership rules (only the organizer can publish an event, only the person who booked can pay for it). Build 7 replaces it with real login and the rules stay the same.

## 2. The data model

```mermaid
erDiagram
    USER ||--o{ EVENT : organizes
    EVENT ||--|{ TICKET_TIER : has
    TICKET_TIER ||--o{ BOOKING : "is booked as"
    USER ||--o{ BOOKING : makes
    TICKET_TIER ||--o{ WAITLIST_ENTRY : "has waiting"
    USER ||--o{ WAITLIST_ENTRY : joins
    USER ||--o{ EVENT_STAFF : "is assigned as"
    EVENT ||--o{ EVENT_STAFF : "is staffed by"

    USER {
        string id PK
        string name
        string email UK
        string passwordHash
        string role "organizer, attendee or staff"
    }
    EVENT {
        string id PK
        string organizerId FK
        string title
        string city
        string venue
        string date "ISO string in UTC"
        string status "draft or published"
    }
    TICKET_TIER {
        string id PK
        string eventId FK
        string name
        int priceKobo "whole kobo, never decimals"
        int capacity
        int sold
    }
    BOOKING {
        string id PK
        string reference UK "for example K7M2-9QXP"
        string eventId FK
        string tierId FK
        string userId FK
        int quantity "1 to 10"
        int totalKobo
        string status "pending, paid, cancelled, refunded or checked_in"
        string createdAt
    }
    WAITLIST_ENTRY {
        string id PK
        string tierId FK
        string userId FK
        string joinedAt "order of joining decides who is offered a seat first"
    }
    EVENT_STAFF {
        string eventId PK, FK
        string userId PK, FK
    }
```

Notes:

- **Money** is always a whole number of kobo (`priceKobo`, `totalKobo`).
- **Seats left** is not stored. It is `capacity - sold`.
- **The real source of truth is `src/db/schema.sql`.** It also enforces the rules as constraints: `CHECK (sold >= 0 AND sold <= capacity)`, unique booking references, and foreign keys so a booking cannot point at a missing event or tier.
- **`organizer_id` and `user_id` are plain text for now.** They become foreign keys to `users` when login arrives (Build 7).
- **There is no users table yet.** In the API, a booking stores the `userId` taken from the `x-user-id` header, and an event stores its `organizerId` the same way. Real users and passwords arrive with login in Build 7. (The old `inventory.js` demo still uses an `attendeeName` text instead.)
- **`EVENT_STAFF`** records which staff member may scan tickets for which event (Build 9). It is the only link between staff and events.
- An event also has its own two-state life cycle, `draft` and `published`, which already exists (Build 2).

## 3. The booking life cycle

```mermaid
stateDiagram-v2
    [*] --> pending : tickets booked
    pending --> paid : payment succeeds
    pending --> cancelled : cancelled or expired
    paid --> checked_in : ticket scanned at the door
    paid --> refunded : refund issued
    paid --> cancelled : cancelled
    cancelled --> [*]
    refunded --> [*]
    checked_in --> [*]
```

The same life cycle as a table. This is exactly what `src/domain/bookingStateMachine.js` contains, and the tests check all 25 possible moves against it.

| From \ To | pending | paid | cancelled | refunded | checked_in |
|---|---|---|---|---|---|
| **pending** | no | yes | yes | no | no |
| **paid** | no | no | yes | yes | yes |
| **cancelled** | no | no | no | no | no |
| **refunded** | no | no | no | no | no |
| **checked_in** | no | no | no | no | no |

- **Final states:** `cancelled`, `refunded` and `checked_in`. Nothing leaves them.
- **Seats:** a booking holds its seats while `pending`, `paid` or `checked_in`. They are released when it becomes `cancelled` or `refunded`.
- **`cancelled` versus `refunded`:** `refunded` means the booking was paid and money went back. `cancelled` means it ended without a refund: unpaid, expired, or paid with nothing refundable. Build 8 decides the exact refund policy.
- **Which story builds which move:** `pending → paid` is S07 (Build 4, now built). Cancelling a `pending` booking is built (Build 4). `→ cancelled` from `pending` is S10 (expiry) and S09 (cancel). `paid → refunded` and `paid → cancelled` are S09 (Build 8). `paid → checked_in` is S14 (Build 9).
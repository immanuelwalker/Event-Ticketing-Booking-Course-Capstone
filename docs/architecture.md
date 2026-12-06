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
    Store[("Data store: memory today, SQLite from Build 5")]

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

The layers are the **target**. Each Build moves the code closer to it.

| Layer | Folder | Status |
|---|---|---|
| Routes | `src/http/` | Built in Build 3: router, app, static files, error shape. Only `/health` so far. |
| Services | `src/services/` | Not yet. Build 4 adds them, with the first real API routes. |
| Rules | `src/domain/` | Built: dates, sorting, search, the booking state machine. |
| Repositories | `src/repositories/` | Not yet. Today `inventory.js` mixes rules with its in-memory maps. Build 5 separates them when SQLite arrives. |
| Data store | memory | Replaced by SQLite in Build 5. |

### How a request flows (once Build 4 is done)

1. The client sends `POST /api/bookings`.
2. **Routes:** the router finds the handler, the app reads and parses the JSON body.
3. The handler calls the `bookTickets` **service** with plain data.
4. The service asks the **repository** for the tier, asks the **rules** whether the booking is allowed, then asks the repository to save it.
5. If a rule is broken, a `DomainError` is thrown. The app turns it into `{"error":{"code":"SOLD_OUT","message":"..."}}` with status 409. Nothing else (no stack trace) ever reaches the client.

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
- **Today** a booking stores `attendeeName` text. The `userId` link arrives with login in Build 7.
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
- **Which story builds which move:** `pending → paid` is S07 (Build 4). `→ cancelled` from `pending` is S10 (expiry) and S09 (cancel). `paid → refunded` and `paid → cancelled` are S09 (Build 8). `paid → checked_in` is S14 (Build 9).
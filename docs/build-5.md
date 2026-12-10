# Build 5: SQLite and the overselling fix

*Week 8. Starts from the finished state of Build 4.*

**I deliver:** data stored in SQLite, and the last-ticket problem reproduced and then fixed.

**I practise:** SQL, constraints, parameterised queries, atomic operations, concurrency.

## Done when

- [x] A script shows 50 people trying to buy the last ticket, and exactly one succeeds (`npm run oversell`).
- [x] A test proves it, and fails if the fix is removed (`test/oversell.test.js`).
- [x] Data survives a server restart (`test/persistence.test.js`).

## Story in this build

### S08: As an attendee, I want to be certain the last ticket is sold to only one person, so that nobody turns up to a full event

- **Given** exactly 1 seat left
  **When** 50 attendees try to book it at the same moment
  **Then** exactly 1 booking succeeds, 49 get `SOLD_OUT`, and seats sold never exceeds capacity.
- **Given** the database fix is removed
  **When** the overselling test runs
  **Then** the test fails.

## The problem, then the fix (the numbers)

Fifty people try to book the last seat at the same moment, on a real SQLite database (`npm run oversell`):

| | Succeeded | `SOLD_OUT` | Booking rows | Seat counter |
|---|---|---|---|---|
| **Before** (look, wait, write) | **50** | 0 | **50** | 1 of 1 |
| **After** (atomic reserve) | **1** | **49** | **1** | 1 of 1 |

Look at the "before" row. The seat counter says `1 of 1`, which looks perfectly healthy, yet 50 people were promised the one seat. The database rule `CHECK (sold <= capacity)` did not fire, because all 50 requests wrote the same harmless number, `sold = 1`. A constraint refuses *impossible* numbers. It cannot see that fifty people each took the same seat.

### What was wrong

`bookTickets` did three separate steps: **look** at the seats left, **wait** (any `await`), then **write** the new count. All 50 requests did their look before any of them wrote, so all 50 saw "1 seat left".

### The fix

The check and the change are now one SQL statement, which SQLite runs as one indivisible step:

```sql
UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity
```

The number of rows it changed tells us who won: **1 means we got the seats, 0 means there was no room.** If no row changed, the service throws `SOLD_OUT`. Two requests can no longer both slip in between the check and the change, because there is no "between".

### Why a lock variable and checking twice do not work

A lock variable (`let busy = false`) only exists inside one program, so it protects nothing if the server runs twice or restarts, and a forgotten line that releases it freezes every booking. Checking twice only makes the gap between the check and the write shorter, it never closes it, so a request can still slip in between the last check and the write.

## Rules I decided on (where the brief was silent)

| Decision | Why |
|---|---|
| Two more atomic steps beyond the one in the brief: `releaseSeats` and `transitionBooking` (change status only if it is still the expected one) | Cancelling had the same bug. Two simultaneous cancels of one booking released its seats twice, which makes the counter drift and reopens overselling. |
| **Both** repositories (memory and SQLite) have the same three atomic methods, and a contract test runs identical checks on each | The services must not be able to tell which is plugged in. |
| In the memory repository the delay goes *before* the check and change, never between them | Putting it between would recreate the bug in the memory version. |
| `bookTickets` no longer checks "are there enough?" before reserving. The reserve is the only guard. It reads the tier again afterwards, only to write an honest message | A separate check first is the pattern that failed. |
| If saving the booking fails after the seats were reserved, the seats are given back | Otherwise a crash could lock seats forever for a booking that does not exist. |
| If releasing seats ever fails (the counter would go below 0), that is a plain 500 and logged, not a customer message | It means the data is out of sync, which is a bug in our code. |
| `users` table exists, but `events.organizer_id` and `bookings.user_id` are plain text with **no foreign key** to it | Until login (Build 7) callers only send `x-user-id`. Build 7 connects them. |
| The schema repeats the validation limits as `CHECK`s (price up to 1,000,000,000 kobo, quantity 1 to 10, and so on) | The database is the last line of defence against a bug in the code above it. |
| The database file is `data/devsassemble.db`, changed with `DATABASE_PATH`. `data/` is in `.gitignore` | A database is data, not source code, and must never be committed. |
| The tests and demos use `:memory:` databases | Fast, and nothing is left behind. |
| `npm run seed` refuses to run if the database already has events | "Fills the database once", and it can never duplicate data. |
| `PRAGMA foreign_keys = ON` is run on every connection | SQLite ignores foreign keys unless you switch them on. |

## Things I was unsure about

1. **Should the memory repository stay?** It is faster for tests and the contract test keeps it honest, so I kept it. The server always uses SQLite.
2. **Placing the unsafe "naive" booking code** in `test/helpers/naiveBooking.js`, used by the demo and as a test control. The alternative was deleting it, but then nothing would prove the tests can detect the bug.
3. **Whether `saveTier` should still be able to write `sold`.** It can, which is a foot-gun (a stale write overwrites the counter). A rule-check test makes sure `bookTickets` never uses it.

## Known gaps (not part of Build 5)

- **Double charge is still open.** Paying looks, waits for the payment gateway, then writes. Two simultaneous Pay requests can both charge the card (`npm run race` shows it). The same idea fixes it: claim the booking atomically first, then charge.
- No migrations beyond `PRAGMA user_version = 1`. Changing the schema later needs a step that upgrades older files.
- Everything runs in one process. Several servers sharing one file would need more thought.
- `x-user-id` still proves nothing (Build 7).

## Files added or changed

| File | Change |
|---|---|
| `src/db/schema.sql` | **New.** Four tables with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK constraints, including `CHECK (sold >= 0 AND sold <= capacity)`. |
| `src/db/connection.js` | **New.** Opens the file, turns foreign keys on, applies the schema. |
| `src/repositories/sqlite.js` | **New.** Same methods as the memory repository, placeholders only, plus the three atomic operations. |
| `src/repositories/memory.js` | Added the same three atomic operations. |
| `src/services/bookingService.js` | `bookTickets` reserves atomically. `cancelBooking` claims the cancellation atomically. |
| `src/config.js`, `src/server.js` | `DATABASE_PATH`. The server uses SQLite and closes it on shutdown. |
| `scripts/seed.js` | **New.** Fills the database once. |
| `scripts/oversell-demo.js` | **New.** 50 people, one seat, before and after. |
| `scripts/race-demo.js` | Updated: overselling is fixed, the double charge is not. |
| `test/oversell.test.js` | **New.** S08, a control that the old way oversells, cancel races. |
| `test/repositoryContract.test.js` | **New.** The same checks run on memory and SQLite. |
| `test/db.test.js` | **New.** Constraints, SQL injection, data surviving a close and reopen. |
| `test/persistence.test.js` | **New.** The real server, stopped and started again. |
| `test/helpers/naiveBooking.js` | **New.** The Build 4 way, kept on purpose as a control. |
| `.gitignore`, `package.json` | `data/`, WAL files, and the `seed` and `oversell` scripts. |

## Running the tests

```bash
npm test                          # memory repository for the API tests (fast)
$env:TEST_REPO = "sqlite"; npm test   # Windows PowerShell: EVERY API test on SQLite
TEST_REPO=sqlite npm test         # Mac, Linux, Git Bash
```

## Questions I must be able to answer

1. Why did the old `bookTickets` oversell, and why did the seat counter still say `1 of 1`?
2. What does `UPDATE ... WHERE ... AND sold + ? <= capacity` do, and how do we know who won?
3. Why does the database `CHECK (sold <= capacity)` not fix overselling on its own?
4. Why does a lock variable, or checking twice, not work?
5. What is SQL injection, and what is a placeholder (`?`)?

[All milestones](milestones.md) · [Build 4](build-4.md) · [Build 6](build-6.md)
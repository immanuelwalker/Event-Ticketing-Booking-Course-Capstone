# Build 2: Event search, sorting, backlog, first tests

*Week 5. Starts from the finished state of Build 1.*

**I deliver:** search and filter of events by text, city, date range and price; sorting by date, price or availability using a merge sort I write myself; the backlog written as user stories; my first automated tests.

**I practise:** sorting algorithms, stability, Big O, Agile and Scrum, writing user stories with acceptance criteria.

## Done when

- [x] Search, filter and sort work and never change the original list.
- [x] Every user story I am building has acceptance criteria.
- [x] `npm test` runs and passes.

## Stories in this build

### S02: As an organizer, I want to create an event with title, city, venue and date, so that people can find it

- **Given** an organizer
  **When** they create an event with a title, city, venue and a valid date
  **Then** the event is saved as a draft with a new id, and it is not on the public list.
- **Given** a missing title or city, or a date that is not a real date
  **When** the organizer creates the event
  **Then** the request is rejected with `VALIDATION` and nothing is saved.

### S03: As an organizer, I want to add ticket tiers with a price and capacity, so that I can sell different kinds of ticket

- **Given** a draft event
  **When** the organizer adds a tier "General" at 500000 kobo with capacity 100
  **Then** the tier is saved with 0 sold and 100 seats left.
- **Given** any event
  **When** the price is not a whole number, or the capacity is less than 1
  **Then** the request is rejected with `VALIDATION`.
- **Given** an event id that does not exist
  **When** the organizer adds a tier
  **Then** the request is rejected with `NOT_FOUND`.

### S04: As an organizer, I want to publish and unpublish an event, so that I control when it goes public

- **Given** a draft event that has at least one tier
  **When** the organizer publishes it
  **Then** its status becomes `published` and it appears on the public list.
- **Given** a draft event with no tiers
  **When** the organizer publishes it
  **Then** the request is rejected with `INVALID_STATE`, the event stays a draft, and it is not on the public list.
- **Given** a published event
  **When** the organizer unpublishes it
  **Then** it goes back to draft, disappears from the public list, and its existing bookings are kept.

Also tested (extra): publishing or unpublishing an unknown event gives `NOT_FOUND`; publishing twice is harmless.

### S05: As an attendee, I want to search, filter and sort published events, so that I can find one I like

- **Given** events titled "Lagos Tech Meetup" and "Abuja Jazz Night"
  **When** the attendee searches for "JAZZ"
  **Then** only Abuja Jazz Night is returned.
- **Given** events in Lagos and Abuja
  **When** the attendee filters by city "lagos"
  **Then** only the Lagos events are returned, whatever the capital letters.
- **Given** events with different prices
  **When** the attendee sets a maximum price and sorts by price
  **Then** only events whose cheapest tier is within the maximum are returned, cheapest first, and events with no tiers are left out.
- **Given** two events on the same day
  **When** the attendee sorts by date
  **Then** the earlier one comes first, and the two events on the same day stay in title order.
- **Given** an event at 5 PM on 5 December
  **When** the attendee filters up to the date 2026-12-05
  **Then** that event is included.
- **Given** a bad date, a price that is not a whole number, or an unknown sort option
  **When** the attendee searches
  **Then** the request is rejected with `VALIDATION`.
- **Given** any list of events
  **When** it is searched, filtered or sorted
  **Then** the original list is unchanged.

### S06: As an attendee, I want to book a number of tickets from a tier, so that I get a place

- **Given** a published event with 3 seats left in General
  **When** an attendee books 2
  **Then** a pending booking is created for 2 seats, priced in whole kobo, and 1 seat is left.
- **Given** 1 seat left
  **When** an attendee books 2
  **Then** the booking is rejected with `SOLD_OUT` and nothing changes.
- **Given** any tier
  **When** the quantity is 0, negative, fractional or more than 10
  **Then** the request is rejected with `VALIDATION`.

### S16: As a team, I want to run automated tests on every push, so that we notice breakage early

- **Given** the project
  **When** someone runs `npm test`
  **Then** every test runs and the command fails if any test fails. *(Build 2)*
- **Given** a push to GitHub
  **When** the workflow runs
  **Then** `npm test` runs automatically, and a failing test shows as a failed check. *(Build 9)*

## Rules I decided on (where the brief was silent)

| Decision | Why |
|---|---|
| New bookings are `pending`, not `confirmed` | S06 says "pending booking". Payment (Build 4) will confirm it. |
| Only **published** events can be booked or waitlisted (`INVALID_STATE`) | S06 starts "Given a published event". Drafts must not take bookings. |
| Cancelling still works after an event is unpublished | People must be able to get their seats back. |
| Dates must be `YYYY-MM-DD` or a full time **with an offset** (`+01:00` or `Z`) | JavaScript's `new Date()` turns `2026-02-30` into 2 March and accepts `12/05/2026`. |
| A date-only `to` means the **whole day, in UTC** | Needed for the "5 PM on 5 December" criterion. A UTC day can differ from a Lagos day by one hour. See "Known limits". |
| An unknown search option (e.g. `maxPriceCents`) is `VALIDATION` | A typo should fail loudly, not silently return unfiltered results. |
| `from` after `to` is `VALIDATION` | It could never match anything. |
| A blank `q` or `city` means "no filter" | A search box left empty is normal. |
| Sorting by date compares the exact moment; ties go to title, then id | Predictable order. "Same day, different times" sorts by time. |
| Publishing twice is harmless; unpublishing keeps bookings | Safe to repeat. |
| Money fields are `...Kobo`, not `...Cents` | This project stores kobo. |

## Known limits (written down, not hidden)

- A date-only `to` uses UTC midnight boundaries. An event at 00:30 on 6 December in Lagos is 23:30 UTC on 5 December, so `to: "2026-12-05"` would include it. Fixing this properly needs a timezone setting for each event. Build later, if at all.
- The waitlist still has no quantity, and `cancelBooking` only names the next person (Build 8 adds offers).
- Everything is in memory and disappears when the program stops (Build 5 adds SQLite).

## Files added or changed

| File | Change |
|---|---|
| `src/domain/dates.js` | **New.** Strict date parser. |
| `src/domain/sorting.js` | **New.** Hand-written stable `mergeSort`. |
| `src/domain/eventSearch.js` | **New.** `filterEvents`, `sortEvents`, `searchEvents` (pure functions). |
| `src/domain/inventory.js` | `publishEvent`, `unpublishEvent`, `listEventSummaries`; events start as drafts; bookings start `pending`; booking needs a published event. |
| `src/domain/errors.js` | Added `INVALID_STATE`. |
| `test/sorting.test.js`, `eventSearch.test.js`, `events.test.js` | **New.** |
| `test/inventory.test.js` | Updated: events are published first, status is `pending`. |
| `scripts/demo.js`, `benchmark-lookup.js` | Updated: publish before booking. |

## Questions I must be able to answer

1. Why is merge sort O(n log n)? Where does the `log n` come from, and where does the `n` come from?
2. What does "stable" mean, and which single line in `merge` makes the sort stable?
3. What is a pure function? Why does it make `filterEvents` easy to test?
4. Why is `new Date("2026-02-30")` dangerous for business rules?
5. Why does the test freeze the list before filtering it?

[All milestones](milestones.md) · [Build 1](build-1.md) · [Build 3](build-3.md)
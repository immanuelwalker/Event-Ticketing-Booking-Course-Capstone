# Build 6: Frontend on mock data

*Week 9. Starts from the finished state of Build 5.*

**I deliver:** a website to browse, filter and sort events, view an event, choose tickets, check out with a countdown, and pay with a mock card. It runs on fake data for now.

**I practise:** the DOM, forms, ES modules in the browser, accessibility basics, keeping all data access in one file.

## Done when

- [ ] I can browse, filter, book and "pay" in the browser.
- [ ] A sold-out tier is clearly marked and cannot be booked.
- [ ] A declined card shows an error and lets me try again.

Try it: run `npm start` and open **http://127.0.0.1:3000/**. Use the checklist at the bottom to check each item in a real browser.

## Stories in this build

S05, S06 and S07 keep their criteria ([Build 2](build-2.md), [Build 4](build-4.md)). This build makes them pass **on the screen**. Three screen checks are added:

- **Given** a sold-out tier **When** the attendee views the event **Then** the tier is marked "Sold out" and cannot be booked.
- **Given** a declined mock card **When** the attendee pays **Then** an error is shown and the attendee can try again.
- **Given** a booking in checkout **Then** a countdown shows how long the seats are held.

## How it is built

```
public/
  index.html, event.html        the two pages (no inline scripts or styles)
  css/styles.css                colours as tokens, light and dark
  js/
    api.js                      THE ONLY file that knows where data comes from
    mockData.js                 the fake events (shaped like the real API)
    pages/home.js, event.js     the two screens; they never call fetch
    ui.js                       el(): builds elements safely, never innerHTML
    format.js                   formatNaira and the other "data to words" functions
    logic.js                    quantity rules, filters, error messages
    countdown.js                a countdown that reads the clock
    demoBanner.js               "Demo mode" banner and the reset button
```

**The seam.** The pages call five functions in `api.js`: `listEvents`, `getEvent`, `createBooking`, `pay` and `cancelBooking`. Each returns the **same shape as the real API** (see `docs/api-examples.md`), and a failure is an `ApiError` with the same `status` and `code`. In Build 7 the inside of those functions becomes `fetch()` calls, and the pages do not change.

**The safety net.** `test/frontend.parity.test.js` runs the mock and the real server through the same scenarios and compares them. It already contains a small "real client", which is most of what `api.js` becomes in Build 7.

## Rules I decided on (where the brief was silent)

| Decision | Why |
|---|---|
| Prices go through **one** function, `formatNaira(kobo)`: `250000` shows as `₦2,500`, and `0` shows as `Free` | The brief says "whole cents"; this project stores **kobo** (the same arithmetic). A test fails if any other file writes a ₦ or divides by 100. |
| Payment is a choice between two **test cards** (works, or declined). **No card number box** | The API refuses card numbers, and a mock card number field would teach the wrong habit. The page says "test mode". |
| I added a fifth function, `cancelBooking`, and a **"Release these seats"** button | The brief lists four functions, but a person who changes their mind must be able to give the seats back. The real API already has it. |
| Checkout handles **one booking at a time**: the tiers are replaced by the checkout | Simple, and it matches the brief ("a booking in checkout"). A basket with several tiers would be a bigger design. |
| The countdown is worked out from **the deadline and the clock**, not by subtracting 1 every second | Background tabs slow timers. A subtracting countdown could say "5 minutes" after 8 have passed. |
| The hold is **10 minutes**, measured from when the booking was made. If the server sends `expiresAt` (Build 8), the page uses that instead | The real server has no hold yet. The mock releases expired seats itself, as Build 8 will. |
| The countdown is **spoken only at 5 min, 2 min, 1 min, 30 s and 10 s** | A screen reader reading every second would be unbearable. The visible timer has `role="timer"`. |
| A search waits 300 ms after typing, and **a slow old answer can never overwrite a newer one** | Otherwise typing quickly could show results for an earlier word. |
| Filters live in the **address bar** (`?q=sql&city=Abuja&sort=price`) | A refresh, the back button and a shared link keep the search. |
| The price filter is typed in **whole naira** and sent in kobo. An invalid price shows an error and sends nothing | Nobody thinks in kobo. |
| Times are shown in **Lagos time** | The project stores UTC and not an event's own timezone. See "Known limits". |
| Text from the data is **always text**: no `innerHTML` anywhere, `el()` refuses it, and `el()` also refuses `style`, `javascript:` links and string handlers | Otherwise an event called `<img src=x onerror=...>` would run code in every visitor's browser (XSS). A test scans every file. |
| The HTML has **no inline scripts, styles or event handlers** | It lets Build 9 switch on a strict Content-Security-Policy without breaking anything. |
| The buttons that pay and reserve are **disabled while working**, and the code ignores a second click | The server can still double-charge on a double click (known gap from Build 4), so the page must not cause one. |
| The fake data is **saved in `sessionStorage`**, with a "Reset demo data" button | Without it, booking and then returning to the list would show the old seat counts, and the demo would look broken. |
| Two demo shortcuts: `?hold=15` shortens the hold to 15 seconds, and `?latency=0` removes the fake delay | So you can watch the countdown expire without waiting 10 minutes. They live only in the mock and disappear in Build 7. |
| Every colour is a **named token**, and a test checks the contrast of every pair in light and dark mode | Contrast is invisible to the person who wrote the colours. The numbers are in the test. |

## Things I was unsure about

1. **One booking at a time, or a basket?** I chose one. The brief's wording supports it, but you may want a basket later.
2. **The countdown uses the device's clock.** If a phone's clock is wrong, the page's countdown is wrong, though the server still decides (a payment after the real expiry is refused, and the page then says so). Build 8 should send `expiresAt`.
3. **Times in Lagos time** for everyone. An event in another timezone would show wrongly.
4. **The extras beyond the brief:** `cancelBooking`, the demo banner and reset, saved demo data, and the two URL shortcuts. I think each earns its place, but they are mine, not the course's.
5. **The browser-style tests need `jsdom`**, which is an outside package. They are optional: they skip themselves if it is missing (see below).

## Known limits

- **I could not look at the pages.** There is no browser where I built this. I ran the real page code against a simulated browser (jsdom) and checked colour contrast with numbers, but I have **not seen the layout**. Please do the checklist below and tell me what looks wrong.
- No images, no pagination, no real login. Everything resets when the tab closes (sessionStorage), or when you press Reset.
- Plain HTML pages. There is no Content-Security-Policy header yet (Build 9).
- The mock only copies the real rules the screens need. It is not a second server.

## Optional: run the browser-style tests

```bash
npm install --no-save jsdom     # keeps it OUT of package.json
npm test                        # 583 tests; the 40 browser-style ones now run instead of skipping
```

Without jsdom they are reported as **skipped**. Nothing fails.

## Files added or changed

| File | Change |
|---|---|
| `public/index.html`, `event.html` | **New.** The two pages. (`index.html` replaces the Build 3 placeholder.) |
| `public/css/styles.css` | **New.** |
| `public/js/api.js`, `mockData.js` | **New.** The data seam, and the fake data. |
| `public/js/ui.js`, `format.js`, `logic.js`, `countdown.js`, `demoBanner.js` | **New.** |
| `public/js/pages/home.js`, `event.js` | **New.** |
| `test/frontend.logic.test.js`, `frontend.mockApi.test.js`, `frontend.parity.test.js`, `frontend.rules.test.js`, `frontend.contrast.test.js` | **New.** |
| `test/browser/pages.test.js` | **New.** Optional, needs jsdom. |
| `docs/architecture.md`, `build-6.md`, `ai-log.md` | Updated. |

## Checklist: do this in a real browser

Start the server with `npm start`, open http://127.0.0.1:3000/ and tick each line.

**Browse (S05)**
- [ ] 8 events appear as cards. Rust Systems Night says **Sold out**.
- [ ] Type `sql` in the search box. After a moment only the SQL workshop shows.
- [ ] Choose a city. Choose **Cheapest first**. The order changes.
- [ ] Type `abc` as the maximum price. An error appears.
- [ ] Press the browser's back button and refresh. The filters are still there.

**Sold out**
- [ ] Open *Intro to SQL Workshop*. The **Student** tier says Sold out, has no quantity box, and its button is greyed out and does nothing.

**Book (S06)**
- [ ] In *Standard* (3 left), type `4`. A message says only 3 seats are left. Type `0`, then `abc`. Each gets its own message.
- [ ] Type `2`. The total shows ₦50,000. Press **Reserve tickets**.

**Checkout and payment (S07)**
- [ ] The checkout shows the order and a countdown that counts down from 10:00.
- [ ] Choose the **declined** test card and press Pay. An error appears, the countdown keeps running, and you can try again.
- [ ] Choose the working card and press Pay. You see "You are booked!" and a code like `K7M2-9QXP`.
- [ ] Press **Back to all events**. The SQL workshop now shows fewer seats.

**The hold**
- [ ] Open `http://127.0.0.1:3000/event.html?id=evt-sql&hold=15`, reserve tickets, and wait. After 15 seconds the form locks and says the hold expired. **Choose tickets again** puts the seats back.

**Keyboard and screen reader**
- [ ] Use only the Tab key: you can reach every control, and you can always see where the focus is.
- [ ] The first Tab on a page offers **Skip to main content**.
- [ ] Switch your computer to dark mode. The site follows it and stays readable.
- [ ] Make the browser window narrow (phone width). Nothing is cut off or overlaps.

## Questions I must be able to answer

1. Why does the site never use `innerHTML`, and what could happen if it did?
2. Why do the pages call `api.js` and never `fetch` directly? What changes in Build 7, and what does not?
3. Why is the countdown worked out from a deadline instead of subtracting 1 each second?
4. What goes wrong if a slow old search answer arrives after a newer one, and how does the page prevent it?
5. Why does a test compare the mock with the real API, and what would fail without it?

[All milestones](milestones.md) · [Build 5](build-5.md) · [Build 7](build-7.md)
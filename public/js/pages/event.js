import * as defaultApi from "../api.js";
import { el, clear, announce, focusElement, setBusy } from "../ui.js";
import { formatNaira, formatDate, formatCountdown, spokenCountdown, seatsLabel } from "../format.js";
import { quantityLimit, validateQuantity, holdDeadlineMs, friendlyError } from "../logic.js";
import { startCountdown } from "../countdown.js";
import { mountDemoBanner } from "../demoBanner.js";

// THE EVENT PAGE (S06 and S07): view one event, choose tickets, check out, pay.
//
// One screen at a time, each drawn by one function:
//   renderEvent         the event and its tiers
//   renderCheckout      the held seats, the countdown, and the payment form
//   renderConfirmation  "You are booked", with the booking code
//   problemView         something is wrong
//
// Like the home page, it never calls fetch. `api`, `win` and `clock` are
// parameters, so a test can hand in its own (and control time).

const badgeClass = (seatsLeft) => (seatsLeft <= 0 ? "badge-soldout" : seatsLeft <= 5 ? "badge-low" : "badge-ok");

// The payment methods are TEST CARDS. Nobody types a card number into this
// page, and the API refuses one if it is sent. See docs/api-examples.md.
const TEST_CARDS = Object.freeze([
  { token: "tok_success", label: "Test card that works" },
  { token: "tok_declined", label: "Test card that is declined (to see the error)" },
]);

// Spoken warnings as the hold runs down. Only these moments are announced,
// because a screen reader reading every second would be unbearable.
const WARNING_SECONDS = Object.freeze([300, 120, 60, 30, 10]);

const backLink = () => el("p", {}, [el("a", { href: "index.html" }, ["\u2190 All events"])]);

function summaryList(rows) {
  return el("dl", { class: "summary" }, rows.flatMap(([term, value]) => [el("dt", {}, [term]), el("dd", {}, [value])]));
}

export function mountEvent(root, { api = defaultApi, win = window, clock } = {}) {
  const doc = root.ownerDocument;
  const time = clock ?? {
    now: () => Date.now(),
    setInterval: (fn, ms) => win.setInterval(fn, ms),
    clearInterval: (id) => win.clearInterval(id),
  };

  const eventId = new URLSearchParams(win.location.search).get("id");
  let countdown = null;
  let screen = 0; // numbers each screen load, so an answer for a screen we have left is ignored

  function show(nodes, headingToFocus) {
    countdown?.stop();
    countdown = null;
    clear(root);
    root.append(...nodes);
    focusElement(headingToFocus);
  }

  function problemView(title, message, actions = []) {
    const heading = el("h1", {}, [title]);
    show([backLink(), heading, el("p", { class: "alert", role: "alert" }, [message]), ...actions], heading);
  }

  // ---------------------------------------------------------------------------
  // Screen 1: the event and its tiers
  // ---------------------------------------------------------------------------

  async function loadEvent({ notice = "", noticeIsProblem = false } = {}) {
    if (!eventId) {
      problemView("Event not found", "No event was chosen. Go back to the list and pick one.");
      return;
    }
    const mine = ++screen;
    show([el("p", { role: "status" }, ["Loading event\u2026"])], null);

    try {
      const event = await api.getEvent(eventId);
      if (mine !== screen) return;
      renderEvent(event, notice, noticeIsProblem);
    } catch (error) {
      if (mine !== screen) return;
      if (error?.code === "NOT_FOUND") {
        problemView("Event not found", friendlyError(error));
      } else {
        problemView("We could not load this event", friendlyError(error), [
          el("button", { type: "button", class: "button", onclick: () => loadEvent() }, ["Try again"]),
        ]);
      }
    }
  }

  function renderEvent(event, notice, noticeIsProblem) {
    doc.title = `${event.title} \u00B7 DevsAssemble`;
    const heading = el("h1", {}, [event.title]);

    const nodes = [
      backLink(),
      heading,
      el("p", { class: "meta" }, [formatDate(event.date)]),
      el("p", { class: "meta" }, [`${event.venue}, ${event.city}`]),
    ];
    if (notice) {
      nodes.push(el("p", noticeIsProblem ? { class: "alert", role: "alert" } : { class: "notice", role: "status" }, [notice]));
    }
    nodes.push(
      el("section", { "aria-labelledby": "tickets-heading" }, [
        el("h2", { id: "tickets-heading" }, ["Tickets"]),
        event.tiers.length === 0
          ? el("p", {}, ["No tickets are on sale yet."])
          : el("ul", { class: "tiers" }, event.tiers.map((tier, index) => tierItem(event, tier, index))),
      ]),
    );
    show(nodes, heading);
  }

  function tierItem(event, tier, index) {
    const soldOut = tier.seatsLeft <= 0;
    const top = [
      el("h3", {}, [tier.name]),
      el("p", { class: "price" }, [formatNaira(tier.priceKobo)]),
      el("p", { class: `badge ${badgeClass(tier.seatsLeft)}` }, [seatsLabel(tier.seatsLeft)]),
    ];

    // A sold-out tier cannot be booked: no quantity box, and a disabled button that says why.
    if (soldOut) {
      return el("li", { class: "tier sold-out" }, [
        ...top,
        el("p", { class: "hint" }, ["This tier is sold out and cannot be booked."]),
        el("button", { type: "button", class: "button", disabled: true }, ["Sold out"]),
      ]);
    }

    const limit = quantityLimit(tier.seatsLeft);
    const inputId = `quantity-${index}`;
    const input = el("input", {
      id: inputId, name: "quantity", type: "number", inputmode: "numeric", min: 1, max: limit, step: 1,
      value: "1", "aria-describedby": `quantity-help-${index} quantity-error-${index}`,
    });
    const error = el("p", { id: `quantity-error-${index}`, class: "error-text", role: "alert", hidden: true });
    const total = el("output", { for: inputId, class: "total" }, [formatNaira(tier.priceKobo)]);
    const button = el("button", { type: "submit", class: "button" }, ["Reserve tickets"]);

    const showError = (message) => {
      error.textContent = message;
      error.hidden = false;
      input.setAttribute("aria-invalid", "true");
    };
    const hideError = () => {
      error.hidden = true;
      input.removeAttribute("aria-invalid");
    };

    // The total follows what is typed, and a mistake is explained straight away.
    input.addEventListener("input", () => {
      const result = validateQuantity(input.value, tier.seatsLeft);
      total.textContent = result.ok ? formatNaira(tier.priceKobo * result.value) : "\u2014";
      if (result.ok) hideError();
      else showError(result.message);
    });

    const onSubmit = async (submitEvent) => {
      submitEvent.preventDefault();
      if (button.disabled) return; // already working: a double click must not book twice
      const result = validateQuantity(input.value, tier.seatsLeft);
      if (!result.ok) {
        showError(result.message);
        input.focus();
        return;
      }
      hideError();

      setBusy(button, true, "Reserving\u2026");
      try {
        const booking = await api.createBooking({ tierId: tier.id, quantity: result.value });
        renderCheckout(event, tier, booking);
      } catch (problem) {
        setBusy(button, false);
        if (problem?.code === "SOLD_OUT") {
          // Someone else got there first. Show the new numbers, with an explanation.
          await loadEvent({ notice: friendlyError(problem), noticeIsProblem: true });
        } else {
          showError(friendlyError(problem));
        }
      }
    };

    return el("li", { class: "tier" }, [
      ...top,
      el("form", { novalidate: true, onsubmit: onSubmit }, [
        el("div", { class: "field" }, [
          el("label", { for: inputId }, [`Number of tickets for ${tier.name}`]),
          input,
          el("p", { id: `quantity-help-${index}`, class: "hint" }, [`Up to ${limit} ${limit === 1 ? "ticket" : "tickets"}.`]),
        ]),
        error,
        el("p", {}, ["Total: ", total]),
        button,
      ]),
    ]);
  }

  // ---------------------------------------------------------------------------
  // Screen 2: checkout, with the countdown
  // ---------------------------------------------------------------------------

  function renderCheckout(event, tier, booking) {
    doc.title = `Checkout \u00B7 ${event.title}`;
    const free = booking.totalKobo === 0;
    const heading = el("h1", {}, ["Checkout"]);

    const timer = el("span", { class: "timer", role: "timer" });
    const holdStatus = el("p", { class: "visually-hidden", role: "status", "aria-live": "polite" });
    const payError = el("p", { class: "alert", role: "alert", hidden: true });
    const expiredBox = el("div", { class: "alert", role: "alert", hidden: true });

    const radios = TEST_CARDS.map((card, index) =>
      el("div", { class: "radio" }, [
        el("input", { type: "radio", name: "payment", id: `payment-${index}`, value: card.token, checked: index === 0 }),
        el("label", { for: `payment-${index}` }, [card.label]),
      ]),
    );
    const payButton = el("button", { type: "submit", class: "button" }, [free ? "Confirm free booking" : `Pay ${formatNaira(booking.totalKobo)}`]);
    const releaseButton = el("button", { type: "button", class: "button-secondary", onclick: () => release() }, ["Release these seats"]);

    let paying = false;
    let expired = false;
    const announced = new Set();

    const showPayError = (message) => {
      payError.textContent = message;
      payError.hidden = false;
    };

    function markExpired(message) {
      expired = true;
      countdown?.stop();
      payButton.disabled = true;
      releaseButton.disabled = true;
      for (const input of root.querySelectorAll("input[name=payment]")) input.disabled = true;
      payError.hidden = true;
      clear(expiredBox);
      expiredBox.hidden = false;
      expiredBox.append(
        el("p", {}, [message]),
        el("button", { type: "button", class: "button", onclick: () => loadEvent({ notice: "Choose your tickets again." }) }, ["Choose tickets again"]),
      );
    }

    async function onPay(submitEvent) {
      submitEvent.preventDefault();
      if (paying || expired) return; // one payment at a time, so the card is never charged twice
      paying = true;
      payError.hidden = true;
      setBusy(payButton, true, "Paying\u2026");
      releaseButton.disabled = true;

      const token = free ? TEST_CARDS[0].token : (root.querySelector("input[name=payment]:checked")?.value ?? TEST_CARDS[0].token);
      try {
        const paid = await api.pay({ reference: booking.reference, paymentToken: token });
        countdown?.stop();
        renderConfirmation(event, tier, paid);
      } catch (problem) {
        paying = false;
        setBusy(payButton, false);
        releaseButton.disabled = false;
        if (problem?.code === "INVALID_TRANSITION") {
          markExpired(friendlyError(problem)); // cancelled or expired: it cannot be paid any more
        } else {
          showPayError(friendlyError(problem)); // for example a declined card: stay here and try again
        }
      }
    }

    async function release() {
      if (paying || expired) return;
      setBusy(releaseButton, true, "Releasing\u2026");
      try {
        await api.cancelBooking({ reference: booking.reference });
        await loadEvent({ notice: "Your seats were released." });
      } catch (problem) {
        if (problem?.code === "ALREADY_CANCELLED") {
          await loadEvent({ notice: friendlyError(problem), noticeIsProblem: true });
        } else {
          setBusy(releaseButton, false);
          showPayError(friendlyError(problem));
        }
      }
    }

    const form = el("form", { novalidate: true, onsubmit: onPay }, [
      free
        ? el("p", {}, ["This booking is free. There is nothing to pay."])
        : el("fieldset", {}, [
            el("legend", {}, ["Payment method (test mode)"]),
            ...radios,
            el("p", { class: "hint" }, ["No real card is used and no money moves."]),
          ]),
      payError,
      el("div", { class: "actions" }, [payButton, releaseButton]),
    ]);

    show(
      [
        el("p", {}, [el("a", { href: `event.html?id=${encodeURIComponent(event.id)}` }, ["\u2190 Back to the event"])]),
        heading,
        el("section", { "aria-labelledby": "summary-heading" }, [
          el("h2", { id: "summary-heading" }, ["Your booking"]),
          summaryList([
            ["Event", event.title],
            ["When", formatDate(event.date)],
            ["Where", `${event.venue}, ${event.city}`],
            ["Ticket", tier.name],
            ["Tickets", String(booking.quantity)],
            ["Total", formatNaira(booking.totalKobo)],
          ]),
        ]),
        el("p", { class: "hold" }, ["Your seats are held for ", timer, ". After that they are released."]),
        holdStatus,
        expiredBox,
        form,
      ],
      heading,
    );

    const holdSeconds = typeof api.getHoldSeconds === "function" ? api.getHoldSeconds() : 600;
    countdown = startCountdown({
      deadlineMs: holdDeadlineMs(booking, holdSeconds),
      now: time.now,
      schedule: time.setInterval,
      cancel: time.clearInterval,
      onTick: (left) => {
        timer.textContent = formatCountdown(left);
        // Speak each warning once, even if a slow tick skipped past its exact second.
        for (const mark of WARNING_SECONDS) {
          if (left > 0 && left <= mark && !announced.has(mark)) {
            for (const earlier of WARNING_SECONDS) if (earlier >= mark) announced.add(earlier);
            announce(holdStatus, `Your seats are held for ${spokenCountdown(left)}.`);
            break;
          }
        }
      },
      onExpire: () => markExpired("Your hold has expired and the seats were released."),
    });
  }

  // ---------------------------------------------------------------------------
  // Screen 3: booked
  // ---------------------------------------------------------------------------

  function renderConfirmation(event, tier, booking) {
    doc.title = `Booked \u00B7 ${event.title}`;
    const heading = el("h1", {}, ["You are booked!"]);
    show(
      [
        heading,
        el("p", { role: "status" }, ["Payment received. Your booking is confirmed."]),
        el("p", {}, ["Your booking code: ", el("strong", { class: "reference", id: "booking-reference" }, [booking.reference])]),
        el("p", { class: "hint" }, ["Keep this code. You will show it at the door."]),
        summaryList([
          ["Event", event.title],
          ["When", formatDate(event.date)],
          ["Where", `${event.venue}, ${event.city}`],
          ["Ticket", tier.name],
          ["Tickets", String(booking.quantity)],
          ["Paid", formatNaira(booking.totalKobo)],
        ]),
        el("p", {}, [el("a", { class: "button", href: "index.html" }, ["Back to all events"])]),
      ],
      heading,
    );
  }

  mountDemoBanner(doc.getElementById("demo-banner"), {
    onReset: async () => {
      await api.resetMockData?.();
      loadEvent();
    },
  });

  const ready = loadEvent();
  return { ready, loadEvent };
}

// In the browser, start the page by itself.
if (typeof document !== "undefined") {
  const app = document.getElementById("app");
  if (app?.dataset.page === "event") mountEvent(app);
}
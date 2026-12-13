import * as defaultApi from "../api.js";
import { el, clear, announce, focusElement } from "../ui.js";
import { formatNaira, formatDate, seatsLabel } from "../format.js";
import {
  DEFAULT_FILTERS,
  SORT_OPTIONS,
  filtersFromSearch,
  searchFromFilters,
  criteriaFromFilters,
  friendlyError,
} from "../logic.js";
import { mountDemoBanner } from "../demoBanner.js";

// THE HOME PAGE (S05): browse, search, filter and sort events.
//
// The page never calls fetch. It asks `api` (api.js) for data. `api` and
// `win` are parameters so a test can hand in its own.

const badgeClass = (seatsLeft) => (seatsLeft <= 0 ? "badge-soldout" : seatsLeft <= 5 ? "badge-low" : "badge-ok");

function field(id, labelText, control, hint) {
  return el("div", { class: "field" }, [el("label", { for: id }, [labelText]), control, hint]);
}

export function mountHome(root, { api = defaultApi, win = window, debounceMs = 300 } = {}) {
  const doc = root.ownerDocument;
  doc.title = "Find a tech event · DevsAssemble";

  let filters = filtersFromSearch(win.location.search);
  let requestId = 0; // numbers each search, so a slow OLD answer cannot overwrite a newer one
  let debounceTimer = null;

  // ----- the controls -----
  const q = el("input", { id: "filter-q", name: "q", type: "search", maxlength: 100, autocomplete: "off", value: filters.q });
  const city = el("select", { id: "filter-city", name: "city" }, [el("option", { value: "" }, ["All cities"])]);
  const maxPrice = el("input", {
    id: "filter-price", name: "maxPrice", type: "text", inputmode: "numeric", autocomplete: "off",
    "aria-describedby": "filter-price-help filter-price-error", value: filters.maxPriceNaira,
  });
  const sort = el("select", { id: "filter-sort", name: "sort" }, SORT_OPTIONS.map((o) => el("option", { value: o.value }, [o.label])));
  sort.value = filters.sort;
  const priceError = el("p", { id: "filter-price-error", class: "error-text", role: "alert", hidden: true });

  const readControls = () => {
    filters = { q: q.value, city: city.value, maxPriceNaira: maxPrice.value, sort: sort.value };
  };
  const writeControls = () => {
    q.value = filters.q;
    city.value = filters.city;
    maxPrice.value = filters.maxPriceNaira;
    sort.value = filters.sort;
  };

  const form = el(
    "form",
    {
      class: "filters", role: "search", "aria-label": "Search events", novalidate: true,
      onsubmit: (event) => {
        event.preventDefault();
        win.clearTimeout(debounceTimer);
        readControls();
        runSearch();
      },
    },
    [
      field("filter-q", "Search events", q),
      field("filter-city", "City", city),
      field("filter-price", "Maximum price (naira)", maxPrice, el("p", { id: "filter-price-help", class: "hint" }, ["Leave empty for any price."])),
      field("filter-sort", "Sort by", sort),
      el("div", { class: "actions" }, [
        el("button", { type: "submit", class: "button" }, ["Search"]),
        el("button", { type: "button", class: "button-secondary", onclick: () => clearFilters() }, ["Clear filters"]),
      ]),
      priceError,
    ],
  );

  // ----- where the results go -----
  const status = el("p", { class: "result-count", role: "status", "aria-live": "polite" });
  const problem = el("div", { class: "alert", role: "alert", hidden: true });
  const results = el("ul", { class: "cards", "aria-label": "Events" });

  root.replaceChildren(
    el("h1", { id: "page-title" }, ["Find a tech event"]),
    el("p", { class: "lead" }, ["Meetups, workshops and conferences across Nigeria."]),
    form,
    status,
    problem,
    results,
  );

  // ----- drawing -----
  function card(event, index) {
    const soldOut = event.seatsLeft <= 0;
    const price =
      event.cheapestPriceKobo === null ? "Tickets not on sale yet"
      : event.cheapestPriceKobo === 0 ? "Free"
      : `From ${formatNaira(event.cheapestPriceKobo)}`;

    return el("li", {}, [
      el("article", { class: soldOut ? "card sold-out" : "card", "aria-labelledby": `event-title-${index}` }, [
        el("h2", { id: `event-title-${index}`, class: "card-title" }, [
          el("a", { href: `event.html?id=${encodeURIComponent(event.id)}` }, [event.title]),
        ]),
        el("p", { class: "meta" }, [formatDate(event.date)]),
        el("p", { class: "meta" }, [`${event.venue}, ${event.city}`]),
        el("p", { class: "price" }, [price]),
        el("p", { class: `badge ${badgeClass(event.seatsLeft)}` }, [seatsLabel(event.seatsLeft)]),
      ]),
    ]);
  }

  function renderResults(events) {
    clear(results);
    problem.hidden = true;
    results.removeAttribute("aria-busy");

    if (events.length === 0) {
      announce(status, "No events match your search.");
      results.append(
        el("li", { class: "empty" }, [
          el("p", {}, ["No events match your search. Try a different word or a higher price."]),
          el("button", { type: "button", class: "button-secondary", onclick: () => clearFilters() }, ["Clear filters"]),
        ]),
      );
      return;
    }
    announce(status, `${events.length} event${events.length === 1 ? "" : "s"} found`);
    events.forEach((event, index) => results.append(card(event, index)));
  }

  function renderError(error) {
    clear(results);
    results.removeAttribute("aria-busy");
    announce(status, "Events could not be loaded.");
    problem.hidden = false;
    clear(problem);
    problem.append(
      el("p", {}, [friendlyError(error)]),
      el("button", { type: "button", class: "button", onclick: () => runSearch() }, ["Try again"]),
    );
  }

  // ----- doing -----
  function updateAddress() {
    try {
      win.history.replaceState(null, "", `${win.location.pathname}${searchFromFilters(filters)}`);
    } catch {
      /* some browsers refuse; the page still works */
    }
  }

  async function runSearch() {
    const { criteria, sort: sortBy, error } = criteriaFromFilters(filters);
    if (error) {
      priceError.textContent = error;
      priceError.hidden = false;
      maxPrice.setAttribute("aria-invalid", "true");
      return; // do not ask the API about a price that makes no sense
    }
    priceError.hidden = true;
    maxPrice.removeAttribute("aria-invalid");
    updateAddress();

    const mine = ++requestId;
    announce(status, "Loading events…");
    results.setAttribute("aria-busy", "true");
    try {
      const { events } = await api.listEvents({ ...criteria, sort: sortBy });
      if (mine !== requestId) return; // a newer search has started, so this answer is out of date
      renderResults(events);
    } catch (error) {
      if (mine !== requestId) return;
      renderError(error);
    }
  }

  // The city list comes from the full list of events, so it does not shrink as you filter.
  async function loadCities() {
    try {
      const { events } = await api.listEvents({});
      const names = [...new Set(events.map((e) => e.city))].sort((a, b) => a.localeCompare(b));
      for (const name of names) city.append(el("option", { value: name }, [name]));

      if (filters.city) {
        const match = names.find((n) => n.toLowerCase() === filters.city.toLowerCase());
        if (match) filters.city = match;
        else city.append(el("option", { value: filters.city }, [filters.city])); // keep a city from a shared link
      }
      city.value = filters.city;
    } catch {
      /* the search below shows the error */
    }
  }

  function clearFilters() {
    win.clearTimeout(debounceTimer);
    filters = { ...DEFAULT_FILTERS };
    writeControls();
    runSearch();
    focusElement(q);
  }

  // Typing waits a moment, so we do not ask the server on every key.
  const soon = () => {
    win.clearTimeout(debounceTimer);
    debounceTimer = win.setTimeout(() => {
      readControls();
      runSearch();
    }, debounceMs);
  };
  q.addEventListener("input", soon);
  maxPrice.addEventListener("input", soon);
  for (const control of [city, sort]) {
    control.addEventListener("change", () => {
      win.clearTimeout(debounceTimer);
      readControls();
      runSearch();
    });
  }

  mountDemoBanner(doc.getElementById("demo-banner"), {
    onReset: async () => {
      await api.resetMockData?.();
      runSearch();
    },
  });

  const ready = Promise.all([loadCities(), runSearch()]);
  return { ready, runSearch };
}

// In the browser, start the page by itself.
if (typeof document !== "undefined") {
  const app = document.getElementById("app");
  if (app?.dataset.page === "home") mountHome(app);
}
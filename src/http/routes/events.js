// EVENT ROUTES
//
// A route does only translation: read what the client sent, call ONE service
// function, and describe the result as { status, body }. It contains no
// business rules. Problems are reported by the service THROWING; the app turns
// every throw into the standard error shape.
//
// Who is asking? Until real login (Build 7) the caller sends their id in the
// x-user-id header. Routes pass it along untouched; the service checks it.

const caller = (headers) => headers["x-user-id"];

// Turn the query string of GET /api/events into search criteria.
//   ?city=lagos&maxPriceKobo=2000000&onlyAvailable=true&sort=price
// Everything in a query string is TEXT, so numbers and booleans are converted
// here. A value that does not convert is passed on as text, and the search
// rules reject it with a VALIDATION error. Blank values are ignored, like an
// empty search box. Unknown names are passed on too, so a typo fails loudly.
function parseSearchQuery(query) {
  const criteria = {};
  let sortBy;

  for (const [name, raw] of Object.entries(query)) {
    if (raw === "") continue;

    if (name === "sort") {
      sortBy = raw;
    } else if (name === "maxPriceKobo") {
      criteria[name] = /^\d+$/.test(raw) ? Number(raw) : raw;
    } else if (name === "onlyAvailable") {
      criteria[name] = raw === "true" ? true : raw === "false" ? false : raw;
    } else {
      criteria[name] = raw;
    }
  }

  return { criteria, sortBy };
}

export function registerEventRoutes(router, { eventService }) {
  // S02: create an event (a draft)
  router.post("/api/events", async ({ headers, body }) => {
    const event = await eventService.createEvent({ userId: caller(headers), input: body });
    return { status: 201, body: event, headers: { Location: `/api/events/${event.id}` } };
  });

  // S05: search the public list
  router.get("/api/events", async ({ query }) => {
    const { criteria, sortBy } = parseSearchQuery(query);
    const events = await eventService.searchEvents({ criteria, sortBy });
    return { status: 200, body: { events } };
  });

  // Look at one event, with its tiers
  router.get("/api/events/:id", async ({ headers, params }) => {
    const event = await eventService.getEvent({ userId: caller(headers), eventId: params.id });
    return { status: 200, body: event };
  });

  // S03: add a ticket tier
  router.post("/api/events/:id/tiers", async ({ headers, params, body }) => {
    const tier = await eventService.addTier({
      userId: caller(headers),
      eventId: params.id,
      input: body,
    });
    return { status: 201, body: tier };
  });

  // S04: publish and unpublish
  router.post("/api/events/:id/publish", async ({ headers, params }) => {
    const event = await eventService.publishEvent({ userId: caller(headers), eventId: params.id });
    return { status: 200, body: event };
  });

  router.post("/api/events/:id/unpublish", async ({ headers, params }) => {
    const event = await eventService.unpublishEvent({ userId: caller(headers), eventId: params.id });
    return { status: 200, body: event };
  });
}
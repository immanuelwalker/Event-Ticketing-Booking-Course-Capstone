import assert from "node:assert/strict";
import { createFullApp } from "../../src/compose.js";
import { openDatabase } from "../../src/db/connection.js";
import { createSqliteRepository } from "../../src/repositories/sqlite.js";

// A TEST HARNESS: starts the REAL server (routes, services, repository) on a
// free port and gives tests a `call()` function to talk to it over HTTP.

function spyLogger() {
  const errors = [];
  return { errors, error: (e) => errors.push(e), log() {}, warn() {} };
}

// Every error must have exactly this shape, and nothing more.
export function assertErrorShape(json, expectedCode) {
  assert.deepEqual(Object.keys(json), ["error"], "an error body must contain only 'error'");
  assert.deepEqual(Object.keys(json.error).sort(), ["code", "message"]);
  assert.equal(typeof json.error.message, "string");
  if (expectedCode) assert.equal(json.error.code, expectedCode);
}

/** Start the app, run the test, always shut down. */
export async function withApi(options, run) {
  const logger = options.logger ?? spyLogger();
  // By default the tests use the fast memory repository. To run the WHOLE API
  // suite on SQLite instead, set TEST_REPO=sqlite (see docs/build-5.md).
  const repo =
    options.repo ?? (process.env.TEST_REPO === "sqlite" ? createSqliteRepository({ db: openDatabase() }) : undefined);
  const app = createFullApp({ ...options, repo, logger });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // call("POST", "/api/events", { user: "org-1", body: {...} })
  //   -> { status, headers, json, text }
  async function call(method, path, { user, body, rawBody, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (user !== undefined) requestHeaders["x-user-id"] = user;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      requestHeaders["Content-Type"] = "application/json";
    }

    const res = await fetch(`${baseUrl}${path}`, { method, headers: requestHeaders, body: payload });
    const text = await res.text();
    let json;
    try {
      json = text === "" ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }

    // THE RULE FOR EVERY FAILURE IN EVERY TEST: same shape, always JSON.
    if (res.status >= 400) {
      assert.match(res.headers.get("content-type") ?? "", /^application\/json/, `${method} ${path} error was not JSON`);
      assert.ok(json, `${method} ${path} error body was not valid JSON: ${text}`);
      assertErrorShape(json);
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  try {
    await run({ ...app, baseUrl, port, call, logger });
  } finally {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  }
}

// ---- small builders so tests read like the story they check -----------------

export const GOOD_EVENT = Object.freeze({
  title: "Lagos JavaScript Meetup",
  city: "Lagos",
  venue: "Yaba Hub",
  date: "2026-12-10T18:00:00+01:00",
});

export async function createEvent(call, user = "org-1", overrides = {}) {
  const res = await call("POST", "/api/events", { user, body: { ...GOOD_EVENT, ...overrides } });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

export async function addTier(call, eventId, user = "org-1", overrides = {}) {
  const res = await call("POST", `/api/events/${eventId}/tiers`, {
    user,
    body: { name: "General", priceKobo: 500_000, capacity: 3, ...overrides },
  });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

export async function publish(call, eventId, user = "org-1") {
  const res = await call("POST", `/api/events/${eventId}/publish`, { user });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

/** A published event with one tier. Returns { event, tier }. */
export async function publishedEvent(call, { user = "org-1", tier = {}, event = {} } = {}) {
  const created = await createEvent(call, user, event);
  const newTier = await addTier(call, created.id, user, tier);
  await publish(call, created.id, user);
  return { event: created, tier: newTier };
}

export async function book(call, tierId, quantity, user = "ada") {
  const res = await call("POST", "/api/bookings", { user, body: { tierId, quantity } });
  assert.equal(res.status, 201, res.text);
  return res.json;
}
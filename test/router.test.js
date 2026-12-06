import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../src/http/router.js";

const noop = () => ({ status: 200, body: {} });

test("an exact path matches its method", () => {
  const router = createRouter();
  router.get("/health", noop);
  const found = router.match("GET", "/health");
  assert.equal(found.type, "match");
  assert.equal(found.handler, noop);
  assert.deepEqual(found.params, {});
});

test("the root path / works", () => {
  const router = createRouter();
  router.get("/", noop);
  assert.equal(router.match("GET", "/").type, "match");
});

test("a :param captures one piece of the path", () => {
  const router = createRouter();
  router.get("/api/events/:id", noop);
  assert.deepEqual(router.match("GET", "/api/events/42").params, { id: "42" });
});

test("several :params are captured by name", () => {
  const router = createRouter();
  router.get("/api/events/:eventId/tiers/:tierId", noop);
  assert.deepEqual(router.match("GET", "/api/events/7/tiers/general").params, {
    eventId: "7",
    tierId: "general",
  });
});

test("a :param matches only ONE piece, never more or fewer", () => {
  const router = createRouter();
  router.get("/api/events/:id", noop);
  assert.equal(router.match("GET", "/api/events/1/2").type, "not_found");
  assert.equal(router.match("GET", "/api/events").type, "not_found");
  assert.equal(router.match("GET", "/api/events/").type, "not_found");
});

test("a :param value is decoded (%20 becomes a space)", () => {
  const router = createRouter();
  router.get("/api/cities/:name", noop);
  assert.equal(router.match("GET", "/api/cities/Port%20Harcourt").params.name, "Port Harcourt");
});

test("EDGE CASE: an encoded slash stays inside one piece", () => {
  const router = createRouter();
  router.get("/api/files/:name", noop);
  const found = router.match("GET", "/api/files/a%2Fb");
  assert.equal(found.type, "match");
  assert.equal(found.params.name, "a/b");
});

test("EDGE CASE: broken % encoding gives bad_path, not a crash", () => {
  const router = createRouter();
  router.get("/api/events/:id", noop);
  assert.equal(router.match("GET", "/api/events/%E0%A4%A").type, "bad_path");
});

test("a trailing slash is treated like none", () => {
  const router = createRouter();
  router.get("/api/events", noop);
  assert.equal(router.match("GET", "/api/events/").type, "match");
});

test("EDGE CASE: double slashes and empty pieces do not match", () => {
  const router = createRouter();
  router.get("/api/events/:id", noop);
  assert.equal(router.match("GET", "/api//events/1").type, "not_found");
  assert.equal(router.match("GET", "//api/events/1").type, "not_found");
});

test("literal sections are case-sensitive", () => {
  const router = createRouter();
  router.get("/api/events", noop);
  assert.equal(router.match("GET", "/API/events").type, "not_found");
});

test("an unknown path is not_found", () => {
  const router = createRouter();
  router.get("/health", noop);
  assert.equal(router.match("GET", "/nope").type, "not_found");
});

test("a known path with the wrong method lists the allowed methods", () => {
  const router = createRouter();
  router.get("/api/events", noop);
  router.post("/api/events", noop);
  assert.deepEqual(router.match("DELETE", "/api/events"), {
    type: "method_not_allowed",
    allowed: ["GET", "POST"],
  });
});

test("the same path with different methods goes to different handlers", () => {
  const router = createRouter();
  const read = () => ({ status: 200, body: "read" });
  const write = () => ({ status: 201, body: "write" });
  router.get("/api/events", read);
  router.post("/api/events", write);
  assert.equal(router.match("GET", "/api/events").handler, read);
  assert.equal(router.match("POST", "/api/events").handler, write);
});

test("when two routes could match, the first registered wins", () => {
  const router = createRouter();
  const special = () => ({ status: 200, body: "special" });
  const general = () => ({ status: 200, body: "general" });
  router.get("/api/events/mine", special);
  router.get("/api/events/:id", general);
  assert.equal(router.match("GET", "/api/events/mine").handler, special);
  assert.equal(router.match("GET", "/api/events/42").handler, general);
});

test("every method helper registers the right method", () => {
  const router = createRouter();
  router.get("/a", noop);
  router.post("/b", noop);
  router.put("/c", noop);
  router.patch("/d", noop);
  router.delete("/e", noop);
  for (const [method, path] of [["GET", "/a"], ["POST", "/b"], ["PUT", "/c"], ["PATCH", "/d"], ["DELETE", "/e"]]) {
    assert.equal(router.match(method, path).type, "match", `${method} ${path}`);
  }
});

test("EDGE CASE: a param named like an inherited property is safe", () => {
  const router = createRouter();
  router.get("/api/things/:id", noop);
  const { params } = router.match("GET", "/api/things/constructor");
  assert.equal(params.id, "constructor");
});

test("match refuses paths that do not start with /", () => {
  const router = createRouter();
  router.get("/health", noop);
  for (const bad of ["health", "", "*", "http://evil.com/health", null, undefined]) {
    assert.equal(router.match("GET", bad).type, "not_found");
  }
});

test("mistakes in route definitions fail loudly when the app starts", () => {
  const router = createRouter();
  assert.throws(() => router.get("no-slash", noop), TypeError);
  assert.throws(() => router.get("/a//b", noop), TypeError);
  assert.throws(() => router.get("/a/:", noop), TypeError);
  assert.throws(() => router.get("/a/:1bad", noop), TypeError);
  assert.throws(() => router.get("/a/:id/:id", noop), TypeError);
  assert.throws(() => router.get("/a", "not a function"), TypeError);
  assert.throws(() => router.add("TRACE", "/a", noop), TypeError);
});

test("a duplicate route is refused, even with a different parameter name", () => {
  const router = createRouter();
  router.get("/api/events/:id", noop);
  assert.throws(() => router.get("/api/events/:name", noop), /Duplicate/);
  router.post("/api/events/:id", noop); // a different method is fine
});
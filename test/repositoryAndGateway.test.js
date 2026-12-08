import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepository } from "../src/repositories/memory.js";
import { createMockPaymentGateway, TEST_TOKENS } from "../src/lib/mockPaymentGateway.js";

// ---------------------------------------------------------------------------
// The memory repository
// ---------------------------------------------------------------------------

const event = (id, status = "draft") => ({ id, title: id, status });

test("REPO: save, get, and list events in creation order", async () => {
  const repo = createMemoryRepository();
  await repo.saveEvent(event("a"));
  await repo.saveEvent(event("b", "published"));
  await repo.saveEvent(event("c"));

  assert.equal((await repo.getEvent("a")).id, "a");
  assert.deepEqual((await repo.listEvents()).map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual((await repo.listEvents({ publishedOnly: true })).map((e) => e.id), ["b"]);
});

test("REPO: something that does not exist is null, not an error and not undefined", async () => {
  const repo = createMemoryRepository();
  assert.equal(await repo.getEvent("nope"), null);
  assert.equal(await repo.getTier("nope"), null);
  assert.equal(await repo.getBookingByReference("nope"), null);
  assert.deepEqual(await repo.listEvents(), []);
  assert.deepEqual(await repo.listTiers("nope"), []);
});

test("REPO: saving the same id again replaces it (an upsert)", async () => {
  const repo = createMemoryRepository();
  await repo.saveEvent(event("a", "draft"));
  await repo.saveEvent(event("a", "published"));
  assert.equal((await repo.listEvents()).length, 1);
  assert.equal((await repo.getEvent("a")).status, "published");
});

test("REPO: EDGE CASE: it hands out copies, so changing one changes nothing stored", async () => {
  const repo = createMemoryRepository();
  await repo.saveEvent({ id: "a", status: "draft", nested: { list: [1] } });

  const loaded = await repo.getEvent("a");
  loaded.status = "hacked";
  loaded.nested.list.push(2);
  (await repo.listEvents())[0].status = "hacked";

  const fresh = await repo.getEvent("a");
  assert.equal(fresh.status, "draft");
  assert.deepEqual(fresh.nested.list, [1]);
});

test("REPO: EDGE CASE: it stores a copy, so changing the original afterwards changes nothing", async () => {
  const repo = createMemoryRepository();
  const original = { id: "a", status: "draft" };
  await repo.saveEvent(original);
  original.status = "hacked";
  assert.equal((await repo.getEvent("a")).status, "draft");
});

test("REPO: tiers are listed per event, in the order they were added", async () => {
  const repo = createMemoryRepository();
  await repo.saveTier({ id: "t1", eventId: "e1", name: "A" });
  await repo.saveTier({ id: "t2", eventId: "e2", name: "B" });
  await repo.saveTier({ id: "t3", eventId: "e1", name: "C" });
  assert.deepEqual((await repo.listTiers("e1")).map((t) => t.id), ["t1", "t3"]);
  assert.deepEqual((await repo.listTiers("e2")).map((t) => t.id), ["t2"]);
});

test("REPO: bookings are found by reference", async () => {
  const repo = createMemoryRepository();
  await repo.saveBooking({ reference: "K7M2-9QXP", status: "pending" });
  assert.equal((await repo.getBookingByReference("K7M2-9QXP")).status, "pending");
  assert.equal(await repo.getBookingByReference("k7m2-9qxp"), null, "the repository is exact; the service normalises");
});

test("REPO: every method returns a promise (it is async, like a real database)", async () => {
  const repo = createMemoryRepository();
  for (const call of [
    repo.saveEvent(event("a")), repo.getEvent("a"), repo.listEvents(),
    repo.saveTier({ id: "t", eventId: "a" }), repo.getTier("t"), repo.listTiers("a"),
    repo.saveBooking({ reference: "R" }), repo.getBookingByReference("R"),
  ]) {
    assert.ok(call instanceof Promise);
    await call;
  }
});

test("REPO: with latencyMs it really waits", async () => {
  const repo = createMemoryRepository({ latencyMs: 30 });
  const start = Date.now();
  await repo.getEvent("a");
  assert.ok(Date.now() - start >= 25, "a call should take about 30 ms");
});

// ---------------------------------------------------------------------------
// The mock payment gateway
// ---------------------------------------------------------------------------

test("GATEWAY: tok_success succeeds and is recorded once", async () => {
  const gateway = createMockPaymentGateway();
  const result = await gateway.charge({ amountKobo: 500_000, token: TEST_TOKENS.SUCCESS });
  assert.equal(result.status, "succeeded");
  assert.match(result.chargeId, /^ch_[0-9a-f]{16}$/);
  assert.deepEqual(gateway.getCharges(), [{ chargeId: result.chargeId, amountKobo: 500_000 }]);
});

test("GATEWAY: tok_declined is declined and records nothing", async () => {
  const gateway = createMockPaymentGateway();
  const result = await gateway.charge({ amountKobo: 500_000, token: TEST_TOKENS.DECLINED });
  assert.deepEqual(result, { status: "declined", reason: "card_declined" });
  assert.deepEqual(gateway.getCharges(), []);
});

test("GATEWAY: an unknown token is declined, never accepted", async () => {
  const gateway = createMockPaymentGateway();
  const result = await gateway.charge({ amountKobo: 100, token: "tok_other" });
  assert.equal(result.status, "declined");
  assert.deepEqual(gateway.getCharges(), []);
});

test("GATEWAY: each successful charge gets its own id", async () => {
  const gateway = createMockPaymentGateway();
  const a = await gateway.charge({ amountKobo: 1, token: "tok_success" });
  const b = await gateway.charge({ amountKobo: 1, token: "tok_success" });
  assert.notEqual(a.chargeId, b.chargeId);
  assert.equal(gateway.getCharges().length, 2);
});

test("GATEWAY: calls with bad arguments are programming mistakes and throw loudly", async () => {
  const gateway = createMockPaymentGateway();
  for (const bad of [
    undefined, {}, { token: "tok_success" },
    { amountKobo: 0, token: "tok_success" }, { amountKobo: -5, token: "tok_success" },
    { amountKobo: 10.5, token: "tok_success" }, { amountKobo: "100", token: "tok_success" },
    { amountKobo: 100 }, { amountKobo: 100, token: 5 },
  ]) {
    await assert.rejects(gateway.charge(bad), TypeError, JSON.stringify(bad));
  }
});

test("GATEWAY: it only ever stores the charge id and amount, never the token or anything card-like", async () => {
  const gateway = createMockPaymentGateway();
  await gateway.charge({ amountKobo: 100, token: "tok_success", cardNumber: "4242424242424242" });
  const text = JSON.stringify(gateway.getCharges());
  assert.ok(!text.includes("4242"));
  assert.ok(!text.includes("tok_success"));
});

test("GATEWAY: getCharges returns a copy", async () => {
  const gateway = createMockPaymentGateway();
  await gateway.charge({ amountKobo: 100, token: "tok_success" });
  gateway.getCharges().push({ fake: true });
  assert.equal(gateway.getCharges().length, 1);
});

test("GATEWAY: with latencyMs it really waits", async () => {
  const gateway = createMockPaymentGateway({ latencyMs: 30 });
  const start = Date.now();
  await gateway.charge({ amountKobo: 100, token: "tok_success" });
  assert.ok(Date.now() - start >= 25);
});
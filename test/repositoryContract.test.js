import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";
import { createMemoryRepository } from "../src/repositories/memory.js";

// THE REPOSITORY CONTRACT
//
// The services work with ANY repository, so every repository must behave the
// same way. These tests run identical checks against each one. If SQLite and
// memory ever disagree, a service would behave differently depending on which
// is plugged in, and a test here fails.

const REPOSITORIES = [
  ["memory", () => createMemoryRepository()],
  ["memory with 3 ms latency", () => createMemoryRepository({ latencyMs: 3 })],
  ["sqlite", () => createSqliteRepository({ db: openDatabase() })],
];

const EVENT = { id: "e1", organizerId: "org-1", title: "Meetup", city: "Lagos", venue: "Hub", date: "2027-02-12T17:00:00.000Z", status: "draft" };
const TIER = { id: "t1", eventId: "e1", name: "General", priceKobo: 500_000, capacity: 5, sold: 0 };
const BOOKING = { id: "b1", reference: "K7M2-9QXP", eventId: "e1", tierId: "t1", userId: "ada", quantity: 2, totalKobo: 1_000_000, status: "pending", createdAt: "2027-01-01T10:00:00.000Z" };

async function seeded(make) {
  const repo = make();
  await repo.saveEvent(EVENT);
  await repo.saveTier(TIER);
  return repo;
}

for (const [name, make] of REPOSITORIES) {
  const t = (title, fn) => test(`CONTRACT (${name}): ${title}`, fn);

  t("something that does not exist is null (never undefined, never an error)", async () => {
    const repo = make();
    assert.equal(await repo.getEvent("nope"), null);
    assert.equal(await repo.getTier("nope"), null);
    assert.equal(await repo.getBookingByReference("nope"), null);
    assert.deepEqual(await repo.listEvents(), []);
    assert.deepEqual(await repo.listTiers("nope"), []);
  });

  t("an event round-trips exactly", async () => {
    const repo = make();
    await repo.saveEvent(EVENT);
    assert.deepEqual(await repo.getEvent("e1"), EVENT);
  });

  t("saving an event again updates it (an upsert) without changing its place in the list", async () => {
    const repo = make();
    await repo.saveEvent({ ...EVENT, id: "a" });
    await repo.saveEvent({ ...EVENT, id: "b" });
    await repo.saveEvent({ ...EVENT, id: "a", status: "published", title: "Changed" });
    const list = await repo.listEvents();
    assert.deepEqual(list.map((e) => e.id), ["a", "b"], "creation order is kept");
    assert.equal(list[0].status, "published");
    assert.equal(list[0].title, "Changed");
  });

  t("listEvents can return published events only", async () => {
    const repo = make();
    await repo.saveEvent({ ...EVENT, id: "a", status: "draft" });
    await repo.saveEvent({ ...EVENT, id: "b", status: "published" });
    assert.deepEqual((await repo.listEvents({ publishedOnly: true })).map((e) => e.id), ["b"]);
    assert.equal((await repo.listEvents()).length, 2);
  });

  t("tiers round-trip and are listed per event in the order they were added", async () => {
    const repo = await seeded(make);
    await repo.saveEvent({ ...EVENT, id: "e2" });
    await repo.saveTier({ ...TIER, id: "t2", eventId: "e2" });
    await repo.saveTier({ ...TIER, id: "t3", name: "VIP" });
    assert.deepEqual(await repo.getTier("t1"), TIER);
    assert.deepEqual((await repo.listTiers("e1")).map((x) => x.id), ["t1", "t3"]);
    assert.deepEqual((await repo.listTiers("e2")).map((x) => x.id), ["t2"]);
  });

  t("the objects handed out are copies: changing one changes nothing stored", async () => {
    const repo = await seeded(make);
    const loaded = await repo.getTier("t1");
    loaded.sold = 99;
    (await repo.listTiers("e1"))[0].name = "hacked";
    const fresh = await repo.getTier("t1");
    assert.equal(fresh.sold, 0);
    assert.equal(fresh.name, "General");
  });

  // ----- reserveSeats -----

  t("reserveSeats takes seats that fit and says true", async () => {
    const repo = await seeded(make);
    assert.equal(await repo.reserveSeats("t1", 2), true);
    assert.equal((await repo.getTier("t1")).sold, 2);
    assert.equal(await repo.reserveSeats("t1", 3), true, "exactly the last seats");
    assert.equal((await repo.getTier("t1")).sold, 5);
  });

  t("reserveSeats refuses seats that do not fit, says false, and changes nothing", async () => {
    const repo = await seeded(make);
    await repo.reserveSeats("t1", 4);
    assert.equal(await repo.reserveSeats("t1", 2), false);
    assert.equal((await repo.getTier("t1")).sold, 4, "a refused reservation takes no seats at all");
    assert.equal(await repo.reserveSeats("t1", 1), true, "the one seat that does fit is still available");
  });

  t("reserveSeats on an unknown tier is false", async () => {
    assert.equal(await make().reserveSeats("nope", 1), false);
  });

  t("reserveSeats: 50 simultaneous requests for 7 seats win exactly 7", async () => {
    const repo = await seeded(make);
    await repo.saveTier({ ...TIER, capacity: 7 });
    const results = await Promise.all(Array.from({ length: 50 }, () => repo.reserveSeats("t1", 1)));
    assert.equal(results.filter(Boolean).length, 7);
    assert.equal((await repo.getTier("t1")).sold, 7);
  });

  t("reserveSeats and releaseSeats refuse a quantity that is not a positive whole number", async () => {
    const repo = await seeded(make);
    for (const bad of [0, -1, 1.5, "2", null, undefined, NaN]) {
      await assert.rejects(repo.reserveSeats("t1", bad), TypeError, `reserve ${String(bad)}`);
      await assert.rejects(repo.releaseSeats("t1", bad), TypeError, `release ${String(bad)}`);
    }
  });

  // ----- releaseSeats -----

  t("releaseSeats gives seats back", async () => {
    const repo = await seeded(make);
    await repo.reserveSeats("t1", 3);
    assert.equal(await repo.releaseSeats("t1", 2), true);
    assert.equal((await repo.getTier("t1")).sold, 1);
  });

  t("releaseSeats refuses to go below zero, says false, and changes nothing", async () => {
    const repo = await seeded(make);
    await repo.reserveSeats("t1", 1);
    assert.equal(await repo.releaseSeats("t1", 2), false);
    assert.equal((await repo.getTier("t1")).sold, 1);
    assert.equal(await make().releaseSeats("nope", 1), false);
  });

  // ----- bookings -----

  t("a booking round-trips, with no paidAt or chargeId while it is pending", async () => {
    const repo = await seeded(make);
    await repo.saveBooking(BOOKING);
    assert.deepEqual(await repo.getBookingByReference("K7M2-9QXP"), BOOKING);
  });

  t("a paid booking keeps paidAt and chargeId, and a free one keeps chargeId as null", async () => {
    const repo = await seeded(make);
    const paid = { ...BOOKING, status: "paid", paidAt: "2027-01-01T11:00:00.000Z", chargeId: "ch_abc" };
    await repo.saveBooking(paid);
    assert.deepEqual(await repo.getBookingByReference("K7M2-9QXP"), paid);

    const free = { ...BOOKING, id: "b2", reference: "AAAA-BBBB", totalKobo: 0, status: "paid", paidAt: "2027-01-01T11:00:00.000Z", chargeId: null };
    await repo.saveBooking(free);
    assert.deepEqual(await repo.getBookingByReference("AAAA-BBBB"), free);
  });

  t("saving a booking again updates its status (an upsert)", async () => {
    const repo = await seeded(make);
    await repo.saveBooking(BOOKING);
    await repo.saveBooking({ ...BOOKING, status: "refunded" });
    assert.equal((await repo.getBookingByReference("K7M2-9QXP")).status, "refunded");
  });

  t("the repository finds a reference exactly (the service does the tidying)", async () => {
    const repo = await seeded(make);
    await repo.saveBooking(BOOKING);
    assert.equal(await repo.getBookingByReference("k7m2-9qxp"), null);
  });

  // ----- transitionBooking -----

  t("transitionBooking changes the status only if it still matches", async () => {
    const repo = await seeded(make);
    await repo.saveBooking(BOOKING);
    assert.equal(await repo.transitionBooking("K7M2-9QXP", "paid", "refunded"), false, "wrong starting status");
    assert.equal((await repo.getBookingByReference("K7M2-9QXP")).status, "pending", "nothing changed");
    assert.equal(await repo.transitionBooking("K7M2-9QXP", "pending", "cancelled"), true);
    assert.equal((await repo.getBookingByReference("K7M2-9QXP")).status, "cancelled");
    assert.equal(await repo.transitionBooking("K7M2-9QXP", "pending", "cancelled"), false, "already moved on");
    assert.equal(await repo.transitionBooking("nope", "pending", "cancelled"), false);
  });

  t("transitionBooking: of 20 simultaneous identical moves, exactly one wins", async () => {
    const repo = await seeded(make);
    await repo.saveBooking(BOOKING);
    const results = await Promise.all(Array.from({ length: 20 }, () => repo.transitionBooking("K7M2-9QXP", "pending", "cancelled")));
    assert.equal(results.filter(Boolean).length, 1);
  });

  t("every method returns a promise", async () => {
    const repo = await seeded(make);
    for (const call of [repo.getEvent("e1"), repo.listEvents(), repo.getTier("t1"), repo.listTiers("e1"), repo.reserveSeats("t1", 1), repo.releaseSeats("t1", 1), repo.getBookingByReference("x"), repo.transitionBooking("x", "a", "b")]) {
      assert.ok(call instanceof Promise);
      await call;
    }
  });
}
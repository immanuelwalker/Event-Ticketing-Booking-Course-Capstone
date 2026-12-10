import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// "Data survives a server restart", proven with the REAL program: start
// src/server.js, make data over HTTP, stop it, start it again on the SAME
// database file, and look for the data.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "src", "server.js");

function startServer(databasePath) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", DATABASE_PATH: databasePath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  const exited = new Promise((resolve) => child.on("exit", resolve));

  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start. stdout: ${stdout} stderr: ${stderr}`)), 10000);
    child.stdout.on("data", () => {
      const found = stdout.match(/listening on (http:\/\/\S+)/);
      if (found) { clearTimeout(timer); resolve(found[1]); }
    });
    child.on("exit", () => { clearTimeout(timer); reject(new Error(`server exited early. stderr: ${stderr}`)); });
  });

  return { url, exited, stop: async () => { if (child.exitCode === null) child.kill("SIGTERM"); await exited; }, output: () => ({ stdout, stderr }) };
}

async function api(base, method, route, user, body) {
  const res = await fetch(base + route, {
    method,
    headers: { ...(user ? { "x-user-id": user } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

test("DATA SURVIVES A RESTART: an event, its seats and a paid booking are still there after the server is stopped and started again", { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devsassemble-restart-"));
  const databasePath = path.join(dir, "data", "app.db"); // the data/ folder does not exist yet
  let reference;
  let eventId;
  let tierId;

  try {
    // ---- first run: make some data ----
    const first = startServer(databasePath);
    try {
      const base = await first.url;
      const event = await api(base, "POST", "/api/events", "org-1", { title: "Intro to SQL Workshop", city: "Abuja", venue: "Hub One", date: "2027-02-20T10:00:00+01:00" });
      assert.equal(event.status, 201);
      eventId = event.json.id;
      const tier = await api(base, "POST", `/api/events/${eventId}/tiers`, "org-1", { name: "Student", priceKobo: 1_500_000, capacity: 3 });
      tierId = tier.json.id;
      await api(base, "POST", `/api/events/${eventId}/publish`, "org-1");
      const booking = await api(base, "POST", "/api/bookings", "ada", { tierId, quantity: 2 });
      assert.equal(booking.status, 201);
      reference = booking.json.reference;
      const paid = await api(base, "POST", `/api/bookings/${reference}/pay`, "ada", { paymentToken: "tok_success" });
      assert.equal(paid.json.status, "paid");
    } finally {
      await first.stop();
    }
    assert.ok(fs.existsSync(databasePath), "the database file was created");

    // ---- second run: a brand new process, the same file ----
    const second = startServer(databasePath);
    try {
      const base = await second.url;

      const list = await api(base, "GET", "/api/events?q=sql");
      assert.equal(list.json.events.length, 1, "the published event survived");
      assert.equal(list.json.events[0].seatsLeft, 1, "and so did the seat count (3 - 2 = 1)");

      const event = await api(base, "GET", `/api/events/${eventId}`);
      assert.equal(event.json.tiers[0].sold, 2);

      const booking = await api(base, "GET", `/api/bookings/${reference}`, "ada");
      assert.equal(booking.json.status, "paid", "the paid booking survived");
      assert.ok(booking.json.paidAt && booking.json.chargeId, "with its payment details");

      // and the survivor still obeys the rules
      const tooMany = await api(base, "POST", "/api/bookings", "bola", { tierId, quantity: 2 });
      assert.equal(tooMany.status, 409);
      assert.equal(tooMany.json.error.code, "SOLD_OUT");
      const lastSeat = await api(base, "POST", "/api/bookings", "bola", { tierId, quantity: 1 });
      assert.equal(lastSeat.status, 201);
    } finally {
      await second.stop();
    }

    // ---- third run: the booking made in the second run survived too ----
    const third = startServer(databasePath);
    try {
      const base = await third.url;
      const event = await api(base, "GET", `/api/events/${eventId}`);
      assert.equal(event.json.tiers[0].sold, 3);
      assert.equal(event.json.tiers[0].seatsLeft, 0);
    } finally {
      await third.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the server prints where its data is stored", { timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devsassemble-restart-"));
  const databasePath = path.join(dir, "app.db");
  const server = startServer(databasePath);
  try {
    await server.url;
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(server.output().stdout.includes(databasePath));
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("RULE CHECK: every test that launches the real server gives it its own DATABASE_PATH", () => {
  // If a test starts src/server.js without DATABASE_PATH, the server writes to
  // the real data/devsassemble.db, so running `npm test` would fill your
  // development database with test data.
  const testDir = path.join(ROOT, "test");
  const launchers = [];
  for (const file of fs.readdirSync(testDir).filter((f) => f.endsWith(".test.js"))) {
    const raw = fs.readFileSync(path.join(testDir, file), "utf8");
    // Comments do not count: only real code can satisfy this rule.
    const source = raw.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
    if (/spawn\(/.test(source) && /server\.js|SERVER/.test(source)) launchers.push([file, source]);
  }
  assert.ok(launchers.length >= 2, "expected to find the tests that launch the server");
  for (const [file, source] of launchers) {
    assert.match(source, /env:\s*\{[^}]*DATABASE_PATH/, `${file} starts the real server but never sets DATABASE_PATH in its env`);
  }
});
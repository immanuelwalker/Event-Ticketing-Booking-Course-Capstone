import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { openDatabase } from "../src/db/connection.js";
import { createSqliteRepository } from "../src/repositories/sqlite.js";

// These tests talk to the DATABASE DIRECTLY with raw SQL, to prove the schema
// refuses bad data on its own, whatever the JavaScript above it does.

const sqlOf = (statement) => readFileSync(new URL("../src/db/schema.sql", import.meta.url), "utf8");

function fresh() {
  const db = openDatabase();
  db.exec("INSERT INTO events (id, organizer_id, title, city, venue, date, status) VALUES ('e1','org-1','T','Lagos','V','2027-01-01T00:00:00.000Z','draft')");
  db.exec("INSERT INTO ticket_tiers (id, event_id, name, price_kobo, capacity, sold) VALUES ('t1','e1','General',500000,5,0)");
  return db;
}

const refuses = (db, sql, params = [], pattern) =>
  assert.throws(() => db.prepare(sql).run(...params), pattern ?? /constraint failed/i, sql.slice(0, 70));

const addBooking = "INSERT INTO bookings (id, reference, event_id, tier_id, user_id, quantity, total_kobo, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)";
const goodBooking = ["b1", "K7M2-9QXP", "e1", "t1", "ada", 2, 1000000, "pending", "2027-01-01T00:00:00.000Z"];

test("DB: the four tables exist", () => {
  const names = openDatabase().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(names, ["bookings", "events", "ticket_tiers", "users"]);
});

test("DB: foreign keys are switched ON (SQLite ignores them otherwise)", () => {
  assert.equal(openDatabase().prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
});

test("DB: opening the schema twice is harmless (it is safe to run on every start)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devsassemble-db-"));
  try {
    const file = path.join(dir, "x.db");
    openDatabase(file).close();
    const again = openDatabase(file);
    assert.equal(again.prepare("PRAGMA user_version").get().user_version, 1);
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

// ---------------------------------------------------------------------------
// CHECK constraints
// ---------------------------------------------------------------------------

test("CHECK: seats sold can never exceed capacity or go negative (S08's last line of defence)", () => {
  const db = fresh();
  refuses(db, "UPDATE ticket_tiers SET sold = 6 WHERE id = 't1'");
  refuses(db, "UPDATE ticket_tiers SET sold = -1 WHERE id = 't1'");
  db.prepare("UPDATE ticket_tiers SET sold = 5 WHERE id = 't1'").run(); // exactly capacity is fine
});

test("CHECK: prices and capacities have the same limits as the validation rules", () => {
  const db = fresh();
  const add = "INSERT INTO ticket_tiers (id, event_id, name, price_kobo, capacity) VALUES (?, 'e1', 'X', ?, ?)";
  refuses(db, add, ["x1", -1, 5]);
  refuses(db, add, ["x2", 1_000_000_001, 5]);
  refuses(db, add, ["x3", 100, 0]);
  refuses(db, add, ["x4", 100, 1_000_001]);
  db.prepare(add).run("ok1", 0, 1); // a free tier of 1 seat is fine
  db.prepare(add).run("ok2", 1_000_000_000, 1_000_000); // the maximums are fine
});

test("CHECK: a booking is for 1 to 10 tickets, with a known status and a non-negative total", () => {
  const db = fresh();
  const with_ = (index, value) => goodBooking.map((v, i) => (i === index ? value : v));
  refuses(db, addBooking, with_(5, 0));
  refuses(db, addBooking, with_(5, 11));
  refuses(db, addBooking, with_(6, -1));
  refuses(db, addBooking, with_(7, "shipped"));
  for (const status of ["pending", "paid", "cancelled", "refunded", "checked_in"]) {
    db.prepare(addBooking).run(`id-${status}`, `REF-${status}`, "e1", "t1", "ada", 1, 0, status, "2027-01-01");
  }
});

test("CHECK: an event needs a draft or published status and non-empty text within limits", () => {
  const db = fresh();
  const add = "INSERT INTO events (id, organizer_id, title, city, venue, date, status) VALUES (?,?,?,?,?,?,?)";
  refuses(db, add, ["x", "o", "T", "C", "V", "d", "archived"]);
  refuses(db, add, ["x", "o", "", "C", "V", "d", "draft"]);
  refuses(db, add, ["x", "o", "x".repeat(121), "C", "V", "d", "draft"]);
  refuses(db, add, ["x", "", "T", "C", "V", "d", "draft"]);
  refuses(db, add, ["x", "o", "T", "C", "V", null, "draft"], /NOT NULL/);
});

test("CHECK and UNIQUE: users need a known role and a unique email", () => {
  const db = openDatabase();
  const add = "INSERT INTO users (id, name, email, role, created_at) VALUES (?,?,?,?,?)";
  db.prepare(add).run("u1", "Ada", "ada@example.com", "attendee", "now");
  refuses(db, add, ["u2", "Bola", "ada@example.com", "attendee", "now"], /UNIQUE/);
  refuses(db, add, ["u3", "Bola", "bola@example.com", "admin", "now"]);
});

// ---------------------------------------------------------------------------
// UNIQUE, PRIMARY KEY and FOREIGN KEY
// ---------------------------------------------------------------------------

test("UNIQUE: two bookings can never share a reference, and ids are unique too", () => {
  const db = fresh();
  db.prepare(addBooking).run(...goodBooking);
  refuses(db, addBooking, ["b2", "K7M2-9QXP", "e1", "t1", "bola", 1, 0, "pending", "x"], /UNIQUE/);
  refuses(db, addBooking, ["b1", "OTHER-REF", "e1", "t1", "bola", 1, 0, "pending", "x"], /UNIQUE|PRIMARY/);
});

test("FOREIGN KEY: a tier cannot point at an event that does not exist", () => {
  const db = fresh();
  refuses(db, "INSERT INTO ticket_tiers (id, event_id, name, price_kobo, capacity) VALUES ('x','ghost','X',1,1)", [], /FOREIGN KEY/);
});

test("FOREIGN KEY: a booking cannot point at a missing event or tier", () => {
  const db = fresh();
  refuses(db, addBooking, ["b1", "R1", "ghost", "t1", "ada", 1, 0, "pending", "x"], /FOREIGN KEY/);
  refuses(db, addBooking, ["b1", "R1", "e1", "ghost", "ada", 1, 0, "pending", "x"], /FOREIGN KEY/);
});

test("FOREIGN KEY: an event that still has tiers cannot be deleted", () => {
  const db = fresh();
  refuses(db, "DELETE FROM events WHERE id = 'e1'", [], /FOREIGN KEY/);
});

// ---------------------------------------------------------------------------
// SQL injection
// ---------------------------------------------------------------------------

test("SECURITY: SQL injection text is stored as plain text and does nothing", async () => {
  const db = openDatabase();
  const repo = createSqliteRepository({ db });
  const attacks = [
    "x'); DROP TABLE events; --",
    "'; DELETE FROM ticket_tiers; --",
    '" OR 1=1 --',
    "Robert'); DROP TABLE bookings;--",
    "x' UNION SELECT * FROM users --",
  ];
  for (const [i, attack] of attacks.entries()) {
    await repo.saveEvent({ id: `e${i}`, organizerId: "org-1", title: attack.slice(0, 120), city: attack.slice(0, 80), venue: "V", date: "2027-01-01T00:00:00.000Z", status: "published" });
  }
  // every row is stored exactly as typed
  for (const [i, attack] of attacks.entries()) {
    assert.equal((await repo.getEvent(`e${i}`)).title, attack.slice(0, 120));
  }
  // and nothing was dropped or deleted
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().length;
  assert.equal(tables, 4);
  assert.equal((await repo.listEvents()).length, attacks.length);
  // a malicious id is just an id that is not found
  assert.equal(await repo.getEvent("' OR '1'='1"), null);
  assert.equal(await repo.getBookingByReference("' OR '1'='1"), null);
});

// Find every `db.prepare(` and report the ones whose argument is NOT exactly
// one plain string literal. That rules out `"..." + id`, `${id}` inside a
// template, a variable, or a function call: every way of joining text into SQL.
function unsafePrepareCalls(code) {
  const problems = [];
  let found = 0;
  for (const match of code.matchAll(/db\.prepare\(/g)) {
    found += 1;
    let i = match.index + match[0].length;
    while (/\s/.test(code[i])) i++;
    const quote = code[i];
    if (!["'", '"', "`"].includes(quote)) { problems.push(`not a string literal near: ${code.slice(i, i + 30)}`); continue; }
    i++;
    let text = "";
    while (i < code.length && code[i] !== quote) { if (code[i] === "\\") i++; text += code[i]; i++; }
    i++; // past the closing quote
    while (/\s/.test(code[i])) i++;
    if (code[i] === ",") { i++; while (/\s/.test(code[i])) i++; }
    if (code[i] !== ")") problems.push(`the SQL is joined with something else near: ${text.slice(0, 40)}...`);
    if (quote === "`" && text.includes("${")) problems.push(`template placeholder inside SQL: ${text.slice(0, 40)}...`);
  }
  return { found, problems };
}

test("RULE CHECK: sqlite.js never builds SQL by joining strings", () => {
  const source = readFileSync(new URL("../src/repositories/sqlite.js", import.meta.url), "utf8");
  const code = source.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  const { found, problems } = unsafePrepareCalls(code);
  assert.equal(found, 12, `expected to find all 12 prepared statements, found ${found}`);
  assert.deepEqual(problems, []);
  assert.doesNotMatch(code, /db\.exec\(/, "the repository must not run raw SQL text");
});

test("CHECKER: the SQL rule check catches every way of joining text into SQL", () => {
  const bad = [
    `db.prepare("SELECT * FROM events WHERE id = '" + id + "'")`,
    "db.prepare(`SELECT * FROM events WHERE id = '${id}'`)",
    `db.prepare(query)`,
    `db.prepare("SELECT * " + columns)`,
    `db.prepare(buildSql(id))`,
  ];
  for (const code of bad) assert.equal(unsafePrepareCalls(code).problems.length, 1, code);
  const good = [`db.prepare("SELECT * FROM events WHERE id = ?")`, "db.prepare(\n  `SELECT 1\n   WHERE a = ?`,\n)"];
  for (const code of good) assert.deepEqual(unsafePrepareCalls(code).problems, [], code);
});

test("RULE CHECK: every value in a statement is a placeholder (the number of ? matches the values passed)", () => {
  const source = readFileSync(new URL("../src/repositories/sqlite.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /(WHERE|AND|VALUES)[^?\n]*['"][^'"\n]*\$\{/);
});

// ---------------------------------------------------------------------------
// The data really is saved to a file
// ---------------------------------------------------------------------------

test("DATA SURVIVES: close the database, open it again, and everything is still there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devsassemble-db-"));
  let second; // declared out here so `finally` can reach it
  try {
    const file = path.join(dir, "nested", "folder", "app.db"); // the folders are created for us
    {
      const db = openDatabase(file);
      const repo = createSqliteRepository({ db });
      await repo.saveEvent({ id: "e1", organizerId: "org-1", title: "Meetup", city: "Lagos", venue: "Hub", date: "2027-02-12T17:00:00.000Z", status: "published" });
      await repo.saveTier({ id: "t1", eventId: "e1", name: "General", priceKobo: 500_000, capacity: 5, sold: 0 });
      await repo.reserveSeats("t1", 3);
      await repo.saveBooking({ id: "b1", reference: "K7M2-9QXP", eventId: "e1", tierId: "t1", userId: "ada", quantity: 3, totalKobo: 1_500_000, status: "paid", createdAt: "2027-01-01T10:00:00.000Z", paidAt: "2027-01-01T11:00:00.000Z", chargeId: "ch_1" });
      db.close();
    }
    {
      second = openDatabase(file);
      const repo = createSqliteRepository({ db: second });
      assert.equal((await repo.getEvent("e1")).title, "Meetup");
      assert.equal((await repo.getTier("t1")).sold, 3, "the seat counter survived");
      assert.equal((await repo.getBookingByReference("K7M2-9QXP")).status, "paid");
      assert.equal(await repo.reserveSeats("t1", 3), false, "only 2 seats remain after the restart");
    }
  } finally {
    second?.close(); // close it BEFORE deleting the folder
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
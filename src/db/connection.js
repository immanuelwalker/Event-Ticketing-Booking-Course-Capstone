import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";

// OPENING THE DATABASE
//
// node:sqlite is built into Node, so there is nothing to install. Its calls
// are SYNCHRONOUS: db.prepare(sql).run(...) finishes before the next line runs.
// (Node may print "ExperimentalWarning: SQLite is an experimental feature".
// That is normal and harmless.)

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

// Bump this when the schema changes, and add a step to upgrade older files.
const SCHEMA_VERSION = 1;

/**
 * @param {string} location  a file path, or ":memory:" for a throwaway database
 *                           that disappears when the program ends (used by tests)
 */
export function openDatabase(location = ":memory:") {
  if (location !== ":memory:") {
    // Make sure the folder (for example data/) exists.
    mkdirSync(path.dirname(path.resolve(location)), { recursive: true });
  }

  const db = new DatabaseSync(location);

  // SQLite does NOT enforce FOREIGN KEY rules unless you switch them on, once
  // per connection. Forgetting this line is a classic bug: the rules exist in
  // the schema but silently do nothing.
  db.exec("PRAGMA foreign_keys = ON");

  // If another connection holds the file, wait up to 5 seconds instead of failing.
  db.exec("PRAGMA busy_timeout = 5000");

  if (location !== ":memory:") {
    // WAL mode: readers do not block the writer. A sensible default for a web app.
    db.exec("PRAGMA journal_mode = WAL");
  }

  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}
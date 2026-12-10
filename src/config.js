import path from "node:path";
import { fileURLToPath } from "node:url";

// CONFIGURATION: the settings that can change between computers.
//
// They come from ENVIRONMENT VARIABLES, so the same code runs on your laptop
// and on a real server without editing any file. Nothing secret lives here.

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULT_PORT = 3000;
// 127.0.0.1 means "only this computer can connect". That is the safe default
// while developing. A real deployment would set HOST=0.0.0.0.
const DEFAULT_HOST = "127.0.0.1";

function parsePort(value) {
  if (value === undefined) return DEFAULT_PORT;
  // Digits only: this rejects "abc", "-1", "30.5" and "". Port 0 is allowed
  // because it means "pick any free port" (the tests use it).
  if (!/^\d+$/.test(value) || Number(value) > 65535) {
    throw new Error(`PORT must be a whole number from 0 to 65535, but it is "${value}"`);
  }
  return Number(value);
}

// The database is one file. ":memory:" would mean a throwaway database that
// vanishes when the program stops (the tests use that).
const DEFAULT_DATABASE_PATH = path.join(PROJECT_ROOT, "data", "devsassemble.db");

/** @param {Record<string, string | undefined>} env  usually process.env */
export function loadConfig(env = process.env) {
  return {
    port: parsePort(env.PORT),
    host: env.HOST?.trim() || DEFAULT_HOST,
    publicDir: path.join(PROJECT_ROOT, "public"),
    databasePath: env.DATABASE_PATH?.trim() || DEFAULT_DATABASE_PATH,
  };
}
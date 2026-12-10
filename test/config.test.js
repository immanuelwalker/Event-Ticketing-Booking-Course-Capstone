import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadConfig } from "../src/config.js";

test("the port defaults to 3000", () => {
  assert.equal(loadConfig({}).port, 3000);
});

test("PORT comes from the environment", () => {
  assert.equal(loadConfig({ PORT: "4000" }).port, 4000);
  assert.equal(loadConfig({ PORT: "0" }).port, 0); // 0 = any free port
  assert.equal(loadConfig({ PORT: "65535" }).port, 65535);
});

test("EDGE CASE: a bad PORT stops the program with a clear message", () => {
  for (const bad of ["abc", "-1", "3000.5", "", " 3000", "65536", "1e3", "0x50", "3000abc"]) {
    assert.throws(() => loadConfig({ PORT: bad }), /PORT must be/, `PORT=${JSON.stringify(bad)}`);
  }
});

test("the host defaults to this computer only (127.0.0.1)", () => {
  assert.equal(loadConfig({}).host, "127.0.0.1");
  assert.equal(loadConfig({ HOST: "  " }).host, "127.0.0.1");
});

test("HOST can be changed", () => {
  assert.equal(loadConfig({ HOST: "0.0.0.0" }).host, "0.0.0.0");
});

test("publicDir points at the project's public folder", () => {
  const { publicDir } = loadConfig({});
  assert.equal(path.basename(publicDir), "public");
  assert.ok(path.isAbsolute(publicDir));
});

test("loadConfig does not change the environment it is given", () => {
  const env = Object.freeze({ PORT: "4000" });
  assert.doesNotThrow(() => loadConfig(env));
});

test("the database path defaults to data/devsassemble.db in the project", () => {
  const { databasePath } = loadConfig({});
  assert.ok(path.isAbsolute(databasePath));
  assert.equal(path.basename(databasePath), "devsassemble.db");
  assert.equal(path.basename(path.dirname(databasePath)), "data");
});

test("DATABASE_PATH changes where the data is stored, and :memory: is allowed", () => {
  assert.equal(loadConfig({ DATABASE_PATH: "/tmp/x.db" }).databasePath, "/tmp/x.db");
  assert.equal(loadConfig({ DATABASE_PATH: ":memory:" }).databasePath, ":memory:");
  assert.equal(path.basename(loadConfig({ DATABASE_PATH: "   " }).databasePath), "devsassemble.db", "blank means the default");
});
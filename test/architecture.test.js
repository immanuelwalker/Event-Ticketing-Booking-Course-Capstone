import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// THE ARCHITECTURE, ENFORCED BY A TEST
//
// docs/architecture.md says "nothing calls upwards" and lists what each layer
// may and may not do. Rules written only in a document get broken without
// anyone noticing. So this test reads the IMPORT lines of every file in src/
// and fails if a layer reaches somewhere it should not.
//
//   domain        may import: domain only
//   repositories  may import: nothing from src/ (it only stores data)
//   lib           may import: nothing from src/
//   services      may import: domain only (the repository and gateway are
//                 handed in as arguments, never imported)
//   http          may import: http, plus domain/errors.js (to translate errors)
//   http/routes   may import: other routes only (they call the services they
//                 are given, and know no rules and no data)
//   config.js     may import: nothing from src/
//   server.js, compose.js  the composition root: it plugs everything together,
//                 so it may import anything in src/
//
// Nothing may import an outside package. Only node: built-ins are allowed.

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function listJsFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(full));
    else if (entry.name.endsWith(".js")) files.push(full);
  }
  return files;
}

// Every module a file imports, as written: "./ids.js", "node:crypto", ...
function importSpecifiers(source) {
  const withoutComments = source
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const found = [];
  const pattern = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of withoutComments.matchAll(pattern)) found.push(match[1] ?? match[2]);
  return found;
}

const toPosix = (p) => p.split(path.sep).join("/");
const layerOf = (rel) => (rel.includes("/") ? rel.split("/")[0] : rel);

// May the file `from` import the file `to`? (both relative to src/, with "/")
function isAllowed(from, to) {
  if (from === "server.js" || from === "compose.js") return true; // composition root

  switch (layerOf(from)) {
    case "domain":
      return layerOf(to) === "domain";
    case "services":
      return layerOf(to) === "domain";
    case "http":
      if (from.startsWith("http/routes/")) return to.startsWith("http/routes/");
      return layerOf(to) === "http" || to === "domain/errors.js";
    default:
      // repositories, lib, config.js, and anything new: may import nothing from src/
      return false;
  }
}

/**
 * Check a set of files. `files` is { "domain/x.js": "source text", ... }.
 * Returns a list of problems (empty means all is well).
 */
function findViolations(files) {
  const problems = [];
  for (const [from, source] of Object.entries(files)) {
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith("node:")) continue;

      if (!specifier.startsWith(".")) {
        problems.push(`${from} imports the outside package "${specifier}"`);
        continue;
      }
      const to = toPosix(path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)));
      if (!isAllowed(from, to)) problems.push(`${from} must not import ${to}`);
    }

    if (from !== "config.js" && /process\.env/.test(source)) {
      problems.push(`${from} reads process.env; settings may only be read in config.js`);
    }
  }
  return problems;
}

function readRealSource() {
  const files = {};
  for (const full of listJsFiles(SRC)) {
    files[toPosix(path.relative(SRC, full))] = fs.readFileSync(full, "utf8");
  }
  return files;
}

// ---------------------------------------------------------------------------
// The real code obeys the rules
// ---------------------------------------------------------------------------

test("ARCHITECTURE: every file in src/ obeys the layer rules", () => {
  const files = readRealSource();
  assert.ok(Object.keys(files).length > 20, "the checker should have found the source files");
  assert.deepEqual(findViolations(files), []);
});

test("ARCHITECTURE: the layer folders all exist and hold code", () => {
  const files = Object.keys(readRealSource());
  for (const folder of ["domain/", "repositories/", "services/", "http/", "http/routes/", "lib/"]) {
    assert.ok(files.some((f) => f.startsWith(folder)), `${folder} should contain files`);
  }
});

test("ARCHITECTURE: the services are never handed a repository by import", () => {
  const files = readRealSource();
  for (const [name, source] of Object.entries(files)) {
    if (!name.startsWith("services/")) continue;
    assert.doesNotMatch(source, /repositories\//, `${name} must receive the repository as an argument`);
    assert.doesNotMatch(source, /\/lib\//, `${name} must receive the payment gateway as an argument`);
  }
});

// ---------------------------------------------------------------------------
// The checker itself can fail (otherwise a green result would mean nothing)
// ---------------------------------------------------------------------------

test("CHECKER: a route importing a repository is caught", () => {
  const problems = findViolations({
    "http/routes/events.js": 'import { createMemoryRepository } from "../../repositories/memory.js";',
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /http\/routes\/events\.js must not import repositories\/memory\.js/);
});

test("CHECKER: a route importing a rule or a service is caught", () => {
  assert.equal(findViolations({ "http/routes/x.js": 'import { assertTransition } from "../../domain/bookingStateMachine.js";' }).length, 1);
  assert.equal(findViolations({ "http/routes/x.js": 'import { createEventService } from "../../services/eventService.js";' }).length, 1);
});

test("CHECKER: a rule importing the HTTP layer or a repository is caught (nothing calls upwards)", () => {
  assert.equal(findViolations({ "domain/x.js": 'import { createApp } from "../http/app.js";' }).length, 1);
  assert.equal(findViolations({ "domain/x.js": 'import { createMemoryRepository } from "../repositories/memory.js";' }).length, 1);
  assert.equal(findViolations({ "domain/x.js": 'import { createEventService } from "../services/eventService.js";' }).length, 1);
});

test("CHECKER: a service importing a repository, the gateway or HTTP code is caught", () => {
  assert.equal(findViolations({ "services/s.js": 'import { createMemoryRepository } from "../repositories/memory.js";' }).length, 1);
  assert.equal(findViolations({ "services/s.js": 'import { createMockPaymentGateway } from "../lib/mockPaymentGateway.js";' }).length, 1);
  assert.equal(findViolations({ "services/s.js": 'import { HttpError } from "../http/httpErrors.js";' }).length, 1);
});

test("CHECKER: a repository importing a rule or a service is caught", () => {
  assert.equal(findViolations({ "repositories/r.js": 'import { assertTransition } from "../domain/bookingStateMachine.js";' }).length, 1);
  assert.equal(findViolations({ "repositories/r.js": 'import { createEventService } from "../services/eventService.js";' }).length, 1);
});

test("CHECKER: outside packages are caught, but node: built-ins are fine", () => {
  assert.equal(findViolations({ "domain/x.js": 'import express from "express";' }).length, 1);
  assert.equal(findViolations({ "domain/x.js": 'import { randomUUID } from "node:crypto";' }).length, 0);
});

test("CHECKER: reading process.env outside config.js is caught", () => {
  assert.equal(findViolations({ "services/s.js": "const key = process.env.SECRET;" }).length, 1);
  assert.equal(findViolations({ "config.js": "const port = process.env.PORT;" }).length, 0);
});

test("CHECKER: allowed imports pass, and so do dynamic imports and re-exports that obey the rules", () => {
  const ok = findViolations({
    "domain/a.js": 'import { x } from "./b.js"; export { y } from "./c.js"; const m = await import("./d.js");',
    "services/s.js": 'import { rule } from "../domain/validation.js";',
    "http/app.js": 'import { r } from "./router.js"; import { DomainError } from "../domain/errors.js";',
    "http/routes/index.js": 'import { e } from "./events.js";',
    "compose.js": 'import { a } from "./repositories/memory.js"; import { b } from "./services/eventService.js";',
  });
  assert.deepEqual(ok, []);

  assert.equal(findViolations({ "domain/a.js": 'const m = await import("../http/app.js");' }).length, 1, "dynamic imports are checked too");
  assert.equal(findViolations({ "domain/a.js": 'export { x } from "../http/app.js";' }).length, 1, "re-exports are checked too");
});

test("CHECKER: the HTTP layer may use domain/errors.js but no other rule file", () => {
  assert.equal(findViolations({ "http/httpErrors.js": 'import { DomainError } from "../domain/errors.js";' }).length, 0);
  assert.equal(findViolations({ "http/app.js": 'import { requireText } from "../domain/validation.js";' }).length, 1);
});

test("CHECKER: commented-out imports are ignored", () => {
  assert.deepEqual(findViolations({ "domain/x.js": '// import { createApp } from "../http/app.js";' }), []);
});
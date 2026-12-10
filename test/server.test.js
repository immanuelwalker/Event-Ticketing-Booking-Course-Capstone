import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

// These tests start the REAL program (src/server.js) as a separate process,
// exactly like `npm start` does, and talk to it over the network. Everything
// else in the test suite builds the app inside the test, so this is the one
// place that proves the real start-up file works.

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_FILE = path.join(PROJECT_ROOT, "src", "server.js");

function startServer(env) {
  const child = spawn(process.execPath, [SERVER_FILE], {
    cwd: PROJECT_ROOT,
    // Tests must NEVER touch the real database file, so they get a throwaway
    // in-memory one unless a test passes its own DATABASE_PATH.
    env: { ...process.env, DATABASE_PATH: ":memory:", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));

  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));

  // Resolves with the address the server printed once it is listening.
  const listening = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start. stdout: ${stdout} stderr: ${stderr}`)), 8000);
    const check = () => {
      const found = stdout.match(/listening on (http:\/\/\S+)/);
      if (found) {
        clearTimeout(timer);
        resolve(found[1]);
      }
    };
    child.stdout.on("data", check);
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error(`server exited early. stderr: ${stderr}`));
    });
  });

  return { child, listening, exited, output: () => ({ stdout, stderr }) };
}

async function stop(server) {
  if (server.child.exitCode === null) server.child.kill("SIGTERM");
  await server.exited;
}

test("the real server starts, answers /health and serves the home page", { timeout: 20000 }, async () => {
  const server = startServer({ PORT: "0" });
  try {
    const url = await server.listening;

    const health = await fetch(`${url}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });

    const home = await fetch(`${url}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /^text\/html/);
    assert.match(await home.text(), /DevsAssemble/);

    const missing = await fetch(`${url}/api/nope`);
    assert.equal(missing.status, 404);
  } finally {
    await stop(server);
  }
});

test("PORT chooses the port the server listens on", { timeout: 20000 }, async () => {
  // Ask the operating system for a free port, release it, then ask the server to use it.
  const freePort = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

  const server = startServer({ PORT: String(freePort) });
  try {
    const url = await server.listening;
    assert.equal(url, `http://127.0.0.1:${freePort}`);
    assert.equal((await fetch(`${url}/health`)).status, 200);
  } finally {
    await stop(server);
  }
});

test("EDGE CASE: a bad PORT stops the server with a clear message and exit code 1", { timeout: 20000 }, async () => {
  const server = startServer({ PORT: "not-a-port" });
  server.listening.catch(() => {}); // it is supposed to fail, so ignore that
  const code = await server.exited;
  assert.equal(code, 1);
  assert.match(server.output().stderr, /PORT must be/);
  assert.ok(!server.output().stderr.includes("    at "), "no stack trace should be printed");
});

test("EDGE CASE: a port that is already in use gives a clear message and exit code 1", { timeout: 20000 }, async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const { port } = blocker.address();

  const server = startServer({ PORT: String(port) });
  server.listening.catch(() => {});
  try {
    const code = await server.exited;
    assert.equal(code, 1);
    assert.match(server.output().stderr, /already in use/);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});
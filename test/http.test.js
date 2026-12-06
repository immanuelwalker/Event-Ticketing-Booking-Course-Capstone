import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/http/app.js";
import { DomainError, ErrorCodes } from "../src/domain/errors.js";
import { STATUS_BY_DOMAIN_CODE } from "../src/http/httpErrors.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A logger that remembers what it was told, so tests stay quiet and can also
// check that real error details were logged on the SERVER.
function spyLogger() {
  const errors = [];
  return { errors, error: (e) => errors.push(e), log() {}, warn() {} };
}

// Start the app on a random free port, run the test, always shut down.
async function withApp(options, run) {
  const logger = options.logger ?? spyLogger();
  const app = createApp({ ...options, logger });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run({ ...app, baseUrl, port, logger });
  } finally {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  }
}

// fetch() tidies odd paths like "/../x" before sending. To test attacks we
// need to send the path EXACTLY as written, so we use node:http directly.
function rawRequest(port, { method = "GET", path: requestPath, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: requestPath, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

// Every error must have exactly this shape and nothing more.
function assertErrorShape(json, expectedCode) {
  assert.deepEqual(Object.keys(json), ["error"]);
  assert.deepEqual(Object.keys(json.error).sort(), ["code", "message"]);
  assert.equal(typeof json.error.message, "string");
  if (expectedCode) assert.equal(json.error.code, expectedCode);
}

// A temporary website: public/ plus a SECRET file sitting just outside it.
function makeSite() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devsassemble-"));
  const publicDir = path.join(root, "public");
  fs.mkdirSync(path.join(publicDir, "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "secret.txt"), "TOP SECRET OUTSIDE PUBLIC");
  fs.writeFileSync(path.join(publicDir, "index.html"), "<h1>Home</h1>");
  fs.writeFileSync(path.join(publicDir, "style.css"), "body{}");
  fs.writeFileSync(path.join(publicDir, "app.js"), "console.log(1)");
  fs.writeFileSync(path.join(publicDir, "data.json"), '{"a":1}');
  fs.writeFileSync(path.join(publicDir, "logo.svg"), "<svg/>");
  fs.writeFileSync(path.join(publicDir, "blob.xyz"), "?");
  fs.writeFileSync(path.join(publicDir, ".env"), "DOTFILE SECRET");
  fs.writeFileSync(path.join(publicDir, "sub", "index.html"), "<h1>Sub</h1>");
  fs.writeFileSync(path.join(publicDir, "sub", "page.html"), "<p>Page</p>");
  return {
    root,
    publicDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------
// /health
// ---------------------------------------------------------------------------

test("GET /health returns {status: ok}", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^application\/json/);
    assert.deepEqual(await res.json(), { status: "ok" });
  });
});

test("responses carry the nosniff header", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  });
});

test("HEAD /health sends the headers but no body", async () => {
  await withApp({}, async ({ port }) => {
    const res = await rawRequest(port, { method: "HEAD", path: "/health" });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-length"], String('{"status":"ok"}'.length));
    assert.equal(res.text, "");
  });
});

// ---------------------------------------------------------------------------
// Error shape: 404, 405, bad path
// ---------------------------------------------------------------------------

test("an unknown /api path returns a JSON 404 in the standard shape", async () => {
  await withApp({}, async ({ baseUrl }) => {
    for (const p of ["/api/nope", "/api", "/api/", "/api/events/1/2/3"]) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 404, p);
      assert.match(res.headers.get("content-type"), /^application\/json/);
      assertErrorShape(await res.json(), "NOT_FOUND");
    }
  });
});

test("a missing page (not /api) is also a JSON 404 in the same shape", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/no-such-page`);
    assert.equal(res.status, 404);
    assertErrorShape(await res.json(), "NOT_FOUND");
  });
});

test("the wrong method on a real path returns 405 and an Allow header", async () => {
  await withApp({}, async ({ baseUrl }) => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const res = await fetch(`${baseUrl}/health`, { method });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get("allow"), "GET");
      assertErrorShape(await res.json(), "METHOD_NOT_ALLOWED");
    }
  });
});

test("EDGE CASE: a path with broken % encoding is a JSON 400, not a crash", async () => {
  await withApp({}, async ({ port }) => {
    const res = await rawRequest(port, { path: "/api/echo/%E0%A4%A" });
    assert.equal(res.status, 400);
    assertErrorShape(JSON.parse(res.text), "INVALID_PATH");
  });
});

test("EDGE CASE: a request target that is not a path is a JSON 400", async () => {
  await withApp({}, async ({ port }) => {
    for (const target of ["*", "http://evil.example/health"]) {
      const res = await rawRequest(port, { method: "OPTIONS", path: target });
      assert.equal(res.status, 400, target);
      assertErrorShape(JSON.parse(res.text), "BAD_REQUEST");
    }
  });
});

// ---------------------------------------------------------------------------
// Handlers: params, query, JSON bodies
// ---------------------------------------------------------------------------

function addEchoRoutes(router) {
  router.get("/api/echo/:id", ({ params, query }) => ({ status: 200, body: { id: params.id, query } }));
  router.post("/api/echo", ({ body }) => ({ status: 201, body: { received: body ?? null } }));
}

test("handlers receive :params and the query string", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    const res = await fetch(`${baseUrl}/api/echo/42?city=lagos&q=hello%20world`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: "42", query: { city: "lagos", q: "hello world" } });
  });
});

test("a valid JSON body reaches the handler", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    const res = await fetch(`${baseUrl}/api/echo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Lagos Meetup", seats: 3 }),
    });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { received: { title: "Lagos Meetup", seats: 3 } });
  });
});

test("an empty POST body is allowed and reaches the handler as nothing", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    const res = await fetch(`${baseUrl}/api/echo`, { method: "POST" });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { received: null });
  });
});

test("bad JSON returns a JSON 400 in the standard shape", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    for (const bad of ["{not json", "{'a': 1}", '{"a": 1,}', "undefined", "<xml/>"]) {
      const res = await fetch(`${baseUrl}/api/echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bad,
      });
      assert.equal(res.status, 400, bad);
      assertErrorShape(await res.json(), "INVALID_JSON");
    }
  });
});

test("EDGE CASE: a body that is too large returns a JSON 413", async () => {
  await withApp({ maxBodyBytes: 100 }, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    const res = await fetch(`${baseUrl}/api/echo`, {
      method: "POST",
      body: JSON.stringify({ text: "x".repeat(2000) }),
    });
    assert.equal(res.status, 413);
    assertErrorShape(await res.json(), "PAYLOAD_TOO_LARGE");
  });
});

test("a body exactly at the limit is accepted", async () => {
  const body = JSON.stringify({ a: 1 });
  await withApp({ maxBodyBytes: Buffer.byteLength(body) }, async ({ router, baseUrl }) => {
    addEchoRoutes(router);
    const res = await fetch(`${baseUrl}/api/echo`, { method: "POST", body });
    assert.equal(res.status, 201);
  });
});

test("bad JSON on an unknown path is a 404, not a body error", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/api/nope`, { method: "POST", body: "{bad" });
    assert.equal(res.status, 404);
  });
});

// ---------------------------------------------------------------------------
// Errors thrown by handlers
// ---------------------------------------------------------------------------

test("a DomainError thrown by a handler becomes the right status and the standard shape", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    router.get("/api/fail/:code", ({ params }) => {
      throw new DomainError(params.code, `Rule broken: ${params.code}`);
    });
    const expected = {
      VALIDATION: 400,
      NOT_FOUND: 404,
      SOLD_OUT: 409,
      NOT_SOLD_OUT: 409,
      INVALID_STATE: 409,
      INVALID_TRANSITION: 409,
      ALREADY_CANCELLED: 409,
      ALREADY_WAITLISTED: 409,
    };
    for (const [code, status] of Object.entries(expected)) {
      const res = await fetch(`${baseUrl}/api/fail/${code}`);
      assert.equal(res.status, status, code);
      const json = await res.json();
      assertErrorShape(json, code);
      assert.equal(json.error.message, `Rule broken: ${code}`);
    }
  });
});

test("RULE CHECK: every error code in the domain has an HTTP status", () => {
  // If someone adds a new ErrorCode and forgets this table, this test fails.
  for (const code of Object.values(ErrorCodes)) {
    assert.ok(Object.hasOwn(STATUS_BY_DOMAIN_CODE, code), `${code} has no HTTP status`);
  }
});

test("SECURITY: an unexpected error never leaks details to the client", async () => {
  await withApp({}, async ({ router, baseUrl, logger }) => {
    router.get("/api/boom", () => {
      throw new Error("db password is hunter2 at C:\\secret\\config.js");
    });
    const res = await fetch(`${baseUrl}/api/boom`);
    const text = await res.text();

    assert.equal(res.status, 500);
    assertErrorShape(JSON.parse(text), "INTERNAL_ERROR");
    for (const leak of ["hunter2", "secret", "config.js", "stack", "Error:", " at "]) {
      assert.ok(!text.includes(leak), `response leaked "${leak}": ${text}`);
    }
    // The details are kept where only WE can see them: the server log.
    assert.equal(logger.errors.length, 1);
    assert.match(logger.errors[0].message, /hunter2/);
  });
});

test("SECURITY: an async handler that rejects is also a safe 500", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    router.get("/api/async-boom", async () => {
      await Promise.resolve();
      throw new TypeError("Cannot read properties of undefined (reading 'x')");
    });
    const res = await fetch(`${baseUrl}/api/async-boom`);
    const text = await res.text();
    assert.equal(res.status, 500);
    assert.ok(!text.includes("properties of undefined"));
  });
});

test("a handler that returns the wrong shape is a safe 500", async () => {
  await withApp({}, async ({ router, baseUrl, logger }) => {
    router.get("/api/bad-shape", () => "just a string");
    router.get("/api/nothing", () => undefined);
    for (const p of ["/api/bad-shape", "/api/nothing"]) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 500, p);
      assertErrorShape(await res.json(), "INTERNAL_ERROR");
    }
    assert.equal(logger.errors.length, 2);
  });
});

test("the server keeps working after a handler crashes", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    router.get("/api/boom", () => { throw new Error("x"); });
    await fetch(`${baseUrl}/api/boom`);
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
  });
});

test("a handler can set its own status and headers", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    router.post("/api/things", () => ({ status: 201, body: { ok: true }, headers: { Location: "/api/things/1" } }));
    const res = await fetch(`${baseUrl}/api/things`, { method: "POST" });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("location"), "/api/things/1");
  });
});

test("a handler can answer 204 with no body", async () => {
  await withApp({}, async ({ router, baseUrl }) => {
    router.delete("/api/things/:id", () => ({ status: 204 }));
    const res = await fetch(`${baseUrl}/api/things/1`, { method: "DELETE" });
    assert.equal(res.status, 204);
    assert.equal(await res.text(), "");
  });
});

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

test("static: / serves index.html, and files get the right content type", async () => {
  const site = makeSite();
  try {
    await withApp({ publicDir: site.publicDir }, async ({ baseUrl }) => {
      const home = await fetch(`${baseUrl}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get("content-type"), /^text\/html/);
      assert.equal(await home.text(), "<h1>Home</h1>");

      const types = {
        "/style.css": /^text\/css/,
        "/app.js": /^text\/javascript/,
        "/data.json": /^application\/json/,
        "/logo.svg": /^image\/svg\+xml/,
        "/blob.xyz": /^application\/octet-stream/,
      };
      for (const [p, pattern] of Object.entries(types)) {
        const res = await fetch(`${baseUrl}${p}`);
        assert.equal(res.status, 200, p);
        assert.match(res.headers.get("content-type"), pattern, p);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      }
    });
  } finally {
    site.cleanup();
  }
});

test("static: a folder serves its index.html, with or without a trailing slash", async () => {
  const site = makeSite();
  try {
    await withApp({ publicDir: site.publicDir }, async ({ baseUrl }) => {
      for (const p of ["/sub", "/sub/", "/sub/index.html"]) {
        const res = await fetch(`${baseUrl}${p}`);
        assert.equal(res.status, 200, p);
        assert.equal(await res.text(), "<h1>Sub</h1>");
      }
    });
  } finally {
    site.cleanup();
  }
});

test("static: HEAD sends headers only, and POST is refused", async () => {
  const site = makeSite();
  try {
    await withApp({ publicDir: site.publicDir }, async ({ port }) => {
      const head = await rawRequest(port, { method: "HEAD", path: "/style.css" });
      assert.equal(head.status, 200);
      assert.equal(head.headers["content-length"], "6");
      assert.equal(head.text, "");

      const post = await rawRequest(port, { method: "POST", path: "/style.css", body: "x" });
      assert.equal(post.status, 404);
    });
  } finally {
    site.cleanup();
  }
});

test("static: a missing file is a JSON 404, and /api paths never serve files", async () => {
  const site = makeSite();
  fs.mkdirSync(path.join(site.publicDir, "api"));
  fs.writeFileSync(path.join(site.publicDir, "api", "file.txt"), "should not be served");
  try {
    await withApp({ publicDir: site.publicDir }, async ({ baseUrl }) => {
      const missing = await fetch(`${baseUrl}/missing.html`);
      assert.equal(missing.status, 404);
      assertErrorShape(await missing.json(), "NOT_FOUND");

      const api = await fetch(`${baseUrl}/api/file.txt`);
      assert.equal(api.status, 404);
    });
  } finally {
    site.cleanup();
  }
});

test("static: with no publicDir, no files are served", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/index.html`);
    assert.equal(res.status, 404);
  });
});

test("SECURITY: path traversal cannot escape the public folder", async () => {
  const site = makeSite();
  try {
    await withApp({ publicDir: site.publicDir }, async ({ port }) => {
      const attacks = [
        "/../secret.txt",
        "/../../secret.txt",
        "/sub/../../secret.txt",
        "/%2e%2e/secret.txt",
        "/%2E%2E/secret.txt",
        "/..%2fsecret.txt",
        "/%2e%2e%2fsecret.txt",
        "/..%5csecret.txt",
        "/%2e%2e%5csecret.txt",
        "/..\\secret.txt",
        "/sub/%2e%2e/%2e%2e/secret.txt",
        "/%252e%252e/secret.txt", // double-encoded
        "//secret.txt",
        "/./../secret.txt",
        "/....//secret.txt",
        "/%c0%ae%c0%ae/secret.txt", // overlong "..", invalid UTF-8
        "/index.html%00.png",
        "/%00",
        "/C:/Windows/win.ini",
        "/c%3a/windows/win.ini",
        "/index.html:hidden",
      ];
      for (const attack of attacks) {
        const res = await rawRequest(port, { path: attack });
        assert.ok([400, 404].includes(res.status), `${attack} gave ${res.status}`);
        assert.ok(!res.text.includes("TOP SECRET"), `${attack} LEAKED the secret file`);
      }
    });
  } finally {
    site.cleanup();
  }
});

test("SECURITY: hidden files (dotfiles) are never served", async () => {
  const site = makeSite();
  try {
    await withApp({ publicDir: site.publicDir }, async ({ port }) => {
      for (const p of ["/.env", "/%2eenv", "/sub/.env", "/.git/config"]) {
        const res = await rawRequest(port, { path: p });
        assert.equal(res.status, 404, p);
        assert.ok(!res.text.includes("DOTFILE SECRET"), p);
      }
    });
  } finally {
    site.cleanup();
  }
});

test("SECURITY: a symbolic link pointing outside public/ is not followed", async (t) => {
  const site = makeSite();
  try {
    try {
      fs.symlinkSync(path.join(site.root, "secret.txt"), path.join(site.publicDir, "link.txt"));
    } catch {
      t.skip("this computer does not allow creating symbolic links (common on Windows)");
      return;
    }
    await withApp({ publicDir: site.publicDir }, async ({ port }) => {
      const res = await rawRequest(port, { path: "/link.txt" });
      assert.equal(res.status, 404);
      assert.ok(!res.text.includes("TOP SECRET"));
    });
  } finally {
    site.cleanup();
  }
});

test("SECURITY: a file whose name merely STARTS with '..' inside public/ is still safe to refuse", async () => {
  // Names starting with a dot are refused outright: simple and safe.
  const site = makeSite();
  fs.writeFileSync(path.join(site.publicDir, "..notes.txt"), "dot dot notes");
  try {
    await withApp({ publicDir: site.publicDir }, async ({ port }) => {
      const res = await rawRequest(port, { path: "/..notes.txt" });
      assert.equal(res.status, 404);
    });
  } finally {
    site.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------

test("many requests at once all succeed", async () => {
  await withApp({}, async ({ baseUrl }) => {
    const responses = await Promise.all(
      Array.from({ length: 100 }, () => fetch(`${baseUrl}/health`)),
    );
    assert.ok(responses.every((r) => r.status === 200));
  });
});

test("the server is not reachable after it is closed", async () => {
  let url;
  await withApp({}, async ({ baseUrl }) => {
    url = baseUrl;
  });
  await assert.rejects(fetch(`${url}/health`));
});
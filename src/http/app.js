import http from "node:http";
import { createRouter } from "./router.js";
import { readJsonBody } from "./body.js";
import { HttpError, errorBody, errorToResponse } from "./httpErrors.js";
import { serveStatic } from "./staticFiles.js";

// THE HTTP APP
//
// This file's whole job is translation:
//   an HTTP request  ->  plain data for a route handler
//   the handler's answer  ->  an HTTP response
//
// A ROUTE HANDLER is a function that receives a plain object and returns a
// plain object. It never touches the request or response:
//
//   router.get("/api/events/:id", async ({ params, query, body }) => {
//     return { status: 200, body: { id: params.id } };
//   });
//
// It reports problems by THROWING (usually a DomainError). This file turns
// every throw into the same JSON error shape. Because handlers never see
// HTTP, business rules cannot leak into them.

const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const DEFAULT_MAX_BODY_BYTES = 1_000_000;

/**
 * Build the app. It does not start listening. Whoever calls this decides
 * the port (server.js uses PORT, the tests use a random free one).
 *
 * @returns {{ server: http.Server, router: object }}
 */
export function createApp({
  publicDir = null,
  logger = console,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
} = {}) {
  const router = createRouter();

  router.get("/health", () => ({ status: 200, body: { status: "ok" } }));

  async function handle(req, res) {
    const method = req.method ?? "GET";
    const isHead = method === "HEAD"; // HEAD = "send the headers, but no body"
    const target = req.url ?? "";

    // A normal request target is a path like "/health". Anything else
    // (a full URL, "*") is not something this server accepts.
    if (!target.startsWith("/")) {
      req.resume();
      throw new HttpError(400, "BAD_REQUEST", "The request target is not valid.");
    }
    const { pathname, queryString } = splitTarget(target);

    // HEAD is answered by the matching GET route, minus the body.
    const found = router.match(isHead ? "GET" : method, pathname);

    if (found.type === "match") {
      let body;
      if (BODY_METHODS.has(method)) {
        body = await readJsonBody(req, maxBodyBytes);
      } else {
        req.resume(); // we do not want a body, so discard any that arrives
      }

      const result = await found.handler({
        method,
        path: pathname,
        params: found.params,
        query: parseQuery(queryString),
        body,
        headers: req.headers,
      });

      if (!isValidResult(result)) {
        // A mistake in OUR code, not the client's. It becomes a generic 500.
        throw new Error("A route handler must return { status, body }");
      }
      sendJson(res, result.status ?? 200, result.body, isHead, result.headers);
      return;
    }

    req.resume();

    if (found.type === "method_not_allowed") {
      sendJson(
        res,
        405,
        errorBody("METHOD_NOT_ALLOWED", `This path does not accept ${method}.`),
        isHead,
        { Allow: found.allowed.join(", ") },
      );
      return;
    }

    if (found.type === "bad_path") {
      throw new HttpError(400, "INVALID_PATH", "The path contains invalid encoding.");
    }

    // not_found. Files only come from public/ for GET and HEAD, never for /api.
    if (!isApiPath(pathname) && publicDir && (method === "GET" || isHead)) {
      const served = await serveStatic({ res, publicDir, pathname, isHead });
      if (served) return;
    }

    throw new HttpError(404, "NOT_FOUND", "Nothing was found at this address.");
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy(); // too late to send an error, so drop the connection
        return;
      }
      const { status, body } = errorToResponse(error, logger);
      // After a 413 the client may still be sending data. Close afterwards.
      const headers = status === 413 ? { Connection: "close" } : {};
      sendJson(res, status, body, req.method === "HEAD", headers);
    });
  });

  return { server, router };
}

// ---------------------------------------------------------------------------

function isApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

// "/api/events?city=lagos#top" -> pathname "/api/events", queryString "city=lagos"
// We split by hand. new URL() treats "//host/path" as a different website,
// which is a classic source of bugs.
function splitTarget(target) {
  const hash = target.indexOf("#");
  const withoutHash = hash === -1 ? target : target.slice(0, hash);
  const question = withoutHash.indexOf("?");
  return question === -1
    ? { pathname: withoutHash, queryString: "" }
    : {
        pathname: withoutHash.slice(0, question),
        queryString: withoutHash.slice(question + 1),
      };
}

// "city=lagos&q=jazz" -> { city: "lagos", q: "jazz" }. If a name repeats,
// the last value wins.
function parseQuery(queryString) {
  return Object.fromEntries(new URLSearchParams(queryString));
}

function isValidResult(result) {
  if (result === null || typeof result !== "object") return false;
  const status = result.status ?? 200;
  return Number.isInteger(status) && status >= 200 && status <= 599;
}

function sendJson(res, status, data, isHead = false, extraHeaders = {}) {
  const payload = data === undefined ? "" : JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(isHead ? undefined : payload);
}
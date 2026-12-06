// A TINY ROUTER
//
// A router answers one question: "for this method and this path, which
// function should run?"
//
//   router.get("/api/events/:id", handler)
//
// The ":id" part is a PARAMETER. It matches any one piece of the path, and its
// value is handed to the handler: GET /api/events/42 gives params = { id: "42" }.
//
// This file knows nothing about HTTP requests or responses. It only matches
// text, so it is easy to test and has no way to cause network problems.

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// "/api/events/:id" becomes [{ literal: "api" }, { literal: "events" }, { param: "id" }]
function parsePattern(pattern) {
  if (typeof pattern !== "string" || !pattern.startsWith("/")) {
    throw new TypeError(`Route pattern must be text starting with "/": ${String(pattern)}`);
  }
  if (pattern === "/") return [];

  const trimmed = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  const names = new Set();

  return trimmed
    .slice(1)
    .split("/")
    .map((part) => {
      if (part === "") {
        throw new TypeError(`Route pattern has an empty section: ${pattern}`);
      }
      if (!part.startsWith(":")) return { literal: part };

      const name = part.slice(1);
      if (!PARAM_NAME.test(name)) {
        throw new TypeError(`Bad parameter name "${part}" in ${pattern}`);
      }
      if (names.has(name)) {
        throw new TypeError(`Parameter ":${name}" is used twice in ${pattern}`);
      }
      names.add(name);
      return { param: name };
    });
}

// "/api/events/42/" becomes ["api", "events", "42"], with each piece decoded
// ("%20" becomes a space). Returns null if the path has broken encoding such
// as "%E0%A4%A".
//
// We split on "/" BEFORE decoding, so an encoded slash ("%2F") stays inside
// one piece and can never create an extra path section.
function splitPath(pathname) {
  if (pathname === "/") return [];
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;

  try {
    return trimmed.slice(1).split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
}

export function createRouter() {
  const routes = [];
  const seen = new Set();

  function add(method, pattern, handler) {
    if (!METHODS.has(method)) {
      throw new TypeError(`Unsupported method "${method}"`);
    }
    if (typeof handler !== "function") {
      throw new TypeError(`Handler for ${method} ${pattern} must be a function`);
    }

    const segments = parsePattern(pattern);

    // Two routes with the same shape would make the second one unreachable.
    // "/a/:id" and "/a/:name" are the same shape. Catch that mistake early.
    const shape = `${method} /${segments.map((s) => (s.param ? ":" : s.literal)).join("/")}`;
    if (seen.has(shape)) {
      throw new TypeError(`Duplicate route: ${method} ${pattern}`);
    }
    seen.add(shape);

    routes.push({ method, segments, handler });
  }

  /**
   * Find the route for a request. Always returns one of:
   *   { type: "match", handler, params }
   *   { type: "method_not_allowed", allowed: ["GET", ...] }  path exists, method does not
   *   { type: "not_found" }
   *   { type: "bad_path" }                                   broken %-encoding
   *
   * When two routes could match, the one registered first wins.
   */
  function match(method, pathname) {
    if (typeof pathname !== "string" || !pathname.startsWith("/")) {
      return { type: "not_found" };
    }

    const parts = splitPath(pathname);
    if (parts === null) return { type: "bad_path" };

    const allowed = new Set();

    for (const route of routes) {
      if (route.segments.length !== parts.length) continue;

      const params = {};
      let fits = true;
      for (let i = 0; i < parts.length; i++) {
        const segment = route.segments[i];
        if (segment.param) {
          if (parts[i] === "") {
            fits = false;
            break;
          }
          params[segment.param] = parts[i];
        } else if (segment.literal !== parts[i]) {
          fits = false;
          break;
        }
      }
      if (!fits) continue;

      if (route.method === method) {
        return { type: "match", handler: route.handler, params };
      }
      allowed.add(route.method);
    }

    if (allowed.size > 0) {
      return { type: "method_not_allowed", allowed: [...allowed].sort() };
    }
    return { type: "not_found" };
  }

  return {
    add,
    match,
    get: (pattern, handler) => add("GET", pattern, handler),
    post: (pattern, handler) => add("POST", pattern, handler),
    put: (pattern, handler) => add("PUT", pattern, handler),
    patch: (pattern, handler) => add("PATCH", pattern, handler),
    delete: (pattern, handler) => add("DELETE", pattern, handler),
  };
}
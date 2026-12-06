import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

// SERVING FILES FROM public/ SAFELY
//
// The danger: a request for "/../package.json" or "/..%2f..%2fsecret.txt" tries
// to climb OUT of public/ and read files that were never meant to be public
// (source code, .env files, other people's documents). This is called PATH
// TRAVERSAL, and it is one of the most common web security bugs.
//
// We defend in layers, so one mistake does not open the door:
//   1. Refuse suspicious text: null bytes, backslashes, colons.
//   2. Refuse any path section that starts with "." (this blocks ".." and
//      also hidden files such as ".env").
//   3. Check the final path is still inside public/.
//   4. Resolve symbolic links to the REAL file, and check THAT is inside
//      public/ too. A link inside public/ pointing outside must not work.

const CONTENT_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
});

// Is `target` the same as, or inside, `root`?
function isInside(root, target) {
  const relative = path.relative(root, target);
  const climbsOut =
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative); // a different drive on Windows
  return !climbsOut;
}

/**
 * Find the real file for a URL path, or return null if there is none or it
 * is not allowed. Never throws.
 */
export async function findStaticFile(publicDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null; // broken %-encoding
  }

  // Layer 1: suspicious characters.
  if (decoded.includes("\0") || decoded.includes("\\")) return null;

  // Layer 2: "..", ".", hidden files, and ":" (Windows drive letters and
  // alternate data streams such as "file.txt:hidden").
  const sections = decoded.split("/").filter((part) => part !== "");
  for (const section of sections) {
    if (section.startsWith(".") || section.includes(":")) return null;
  }

  try {
    const root = await fsp.realpath(publicDir);

    // Layer 3: the plain path must stay inside public/.
    const candidate = path.join(root, ...sections);
    if (!isInside(root, candidate)) return null;

    // Layer 4: follow symbolic links, then check the REAL location.
    let real = await fsp.realpath(candidate);
    if (!isInside(root, real)) return null;

    let stats = await fsp.stat(real);
    if (stats.isDirectory()) {
      // A folder shows its index.html, if it has one.
      real = await fsp.realpath(path.join(real, "index.html"));
      if (!isInside(root, real)) return null;
      stats = await fsp.stat(real);
    }

    if (!stats.isFile()) return null;
    return { filePath: real, size: stats.size, ext: path.extname(real).toLowerCase() };
  } catch {
    return null; // does not exist, no permission, and so on
  }
}

/**
 * Send a static file. Returns true if it answered, false if there was no
 * such file (the caller then sends the 404).
 */
export async function serveStatic({ res, publicDir, pathname, isHead }) {
  const file = await findStaticFile(publicDir, pathname);
  if (!file) return false;

  res.writeHead(200, {
    "Content-Type": CONTENT_TYPES[file.ext] ?? "application/octet-stream",
    "Content-Length": file.size,
    "X-Content-Type-Options": "nosniff", // the browser must trust our Content-Type
    "Cache-Control": "no-cache",
  });

  if (isHead) {
    res.end();
    return true;
  }

  try {
    await pipeline(fs.createReadStream(file.filePath), res);
  } catch {
    res.destroy(); // the file vanished or the client left mid-download
  }
  return true;
}
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFullApp } from "../src/compose.js";

// RULES FOR THE WEBSITE, ENFORCED BY TESTS
//
// Rules written only in a document get broken without anyone noticing. These
// read the real files in public/ and fail if a rule is broken.

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const silent = { error() {}, log() {}, warn() {} };

function listFiles(dir, extension) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(full, extension);
    return entry.name.endsWith(extension) ? [full] : [];
  });
}
const rel = (file) => path.relative(PUBLIC, file).split(path.sep).join("/");
const read = (file) => fs.readFileSync(file, "utf8");

// Code only: whole-line comments removed (they may talk about the dangers).
const codeOf = (source) => source.split("\n").filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*") && !line.trim().startsWith("/*")).join("\n");

const jsFiles = listFiles(path.join(PUBLIC, "js"), ".js");

// ---------------------------------------------------------------------------
// 1. Nothing that can run injected code
// ---------------------------------------------------------------------------

const DANGEROUS = [
  [/\.\s*(innerHTML|outerHTML)\b/, "innerHTML / outerHTML"],
  [/\binsertAdjacentHTML\b/, "insertAdjacentHTML"],
  [/\bdocument\s*\.\s*write(ln)?\b/, "document.write"],
  [/\[\s*["'](innerHTML|outerHTML)["']\s*\]/, "bracket access to innerHTML"],
  [/\beval\s*\(/, "eval"],
  [/\bnew\s+Function\b/, "new Function"],
  [/\bsetTimeout\s*\(\s*["'`]/, "setTimeout with a string"],
  [/\bsetInterval\s*\(\s*["'`]/, "setInterval with a string"],
  [/javascript:/i, "a javascript: link"],
  [/\.\s*srcdoc\b/, "srcdoc"],
];

function findDangers(source) {
  const code = codeOf(source);
  return DANGEROUS.filter(([pattern]) => pattern.test(code)).map(([, name]) => name);
}

test("SAFETY: no file in public/js can insert HTML or run text as code", () => {
  assert.ok(jsFiles.length >= 9, `the checker should find all 9 JavaScript files, found ${jsFiles.length}`);
  for (const file of jsFiles) assert.deepEqual(findDangers(read(file)), [], rel(file));
});

test("CHECKER: the safety rule catches every dangerous pattern", () => {
  const bad = [
    "node.innerHTML = title;", "node.outerHTML = x;", "node.insertAdjacentHTML('beforeend', x)", "document.write(x)",
    "node['innerHTML'] = x", "eval(code)", "new Function('return 1')", "setTimeout('run()', 10)", "setInterval(`run()`, 10)",
    'link.href = "javascript:alert(1)"', "frame.srcdoc = x",
  ];
  for (const code of bad) assert.equal(findDangers(code).length, 1, code);
  assert.deepEqual(findDangers("// the word innerHTML in a comment is fine\nnode.textContent = x;"), []);
});

// This one needs a simulated browser. Without jsdom it is reported as SKIPPED,
// never as passed (the source-scanning rules above still protect you).
const { JSDOM } = await import("jsdom").catch(() => ({}));
const skipDom = JSDOM ? false : "jsdom is not installed (optional): npm install --no-save jsdom";

test("SAFETY: el() refuses the ways of putting HTML or styles into an element", { skip: skipDom }, async () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  globalThis.document = dom.window.document;
  try {
    const { el } = await import("../public/js/ui.js");
    for (const props of [{ innerHTML: "<b>x</b>" }, { outerHTML: "x" }, { html: "x" }, { srcdoc: "x" }, { style: "color:red" }]) {
      assert.throws(() => el("div", props), /not allowed/, Object.keys(props)[0]);
    }
    assert.throws(() => el("a", { href: "javascript:alert(1)" }), /Unsafe link/);
    assert.throws(() => el("button", { onclick: "alert(1)" }), /must be a function/);
    assert.throws(() => el("div", {}, [{ not: "a node" }]), /child must be/);
    const safe = el("p", {}, ["<img src=x onerror=alert(1)>"]);
    assert.equal(safe.children.length, 0, "text never becomes an element");
    assert.equal(safe.textContent, "<img src=x onerror=alert(1)>");
  } finally {
    delete globalThis.document;
    dom.window.close();
  }
});

// ---------------------------------------------------------------------------
// 2. The pages never fetch, and money has one home
// ---------------------------------------------------------------------------

test("STRUCTURE: only api.js may talk to the network; the pages never call fetch directly", () => {
  const network = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/;
  for (const file of jsFiles) {
    if (rel(file) === "js/api.js") continue;
    assert.doesNotMatch(codeOf(read(file)), network, `${rel(file)} must not use the network; ask api.js`);
  }
});

test("STRUCTURE: the pages get data only through api.js, never straight from the fake data", () => {
  for (const file of jsFiles.filter((f) => rel(f).startsWith("js/pages/"))) {
    assert.doesNotMatch(read(file), /mockData/, `${rel(file)} must not import mockData.js`);
    assert.match(read(file), /from "\.\.\/api\.js"/, `${rel(file)} must import ../api.js`);
  }
});

test("STRUCTURE: the naira sign and the kobo-to-naira division exist in ONE place (format.js)", () => {
  for (const file of jsFiles) {
    const code = codeOf(read(file));
    if (rel(file) === "js/format.js") continue;
    assert.doesNotMatch(code, /\u20A6|₦/, `${rel(file)} must not write a price itself; call formatNaira`);
    assert.doesNotMatch(code, /\/\s*100\b/, `${rel(file)} must not divide kobo by 100; call formatNaira`);
    assert.doesNotMatch(code, /\.toFixed\(|toLocaleString\(|Intl\.NumberFormat/, `${rel(file)} must not format numbers itself`);
  }
});

test("STRUCTURE: nothing in public/ imports from outside public/ or from an npm package", () => {
  for (const file of jsFiles) {
    for (const [, specifier] of read(file).matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g)) {
      assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `${rel(file)} imports "${specifier}", which is not a relative file`);
      const target = path.resolve(path.dirname(file), specifier);
      assert.ok(target.startsWith(PUBLIC), `${rel(file)} reaches outside public/: ${specifier}`);
      assert.ok(fs.existsSync(target), `${rel(file)} imports ${specifier}, which does not exist`);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. The HTML pages
// ---------------------------------------------------------------------------

const pages = ["index.html", "event.html"];

for (const page of pages) {
  test(`HTML (${page}): language, title, viewport, landmarks, skip link and a no-JavaScript message`, () => {
    const html = read(path.join(PUBLIC, page));
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<title>[^<]+<\/title>/);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.match(html, /<header\b/);
    assert.match(html, /<main\b[^>]*id="app"/);
    assert.match(html, /<footer\b/);
    assert.match(html, /<a class="skip-link" href="#app">/);
    assert.match(html, /<noscript>/);
    assert.equal((html.match(/<main\b/g) ?? []).length, 1, "exactly one main landmark");
    assert.match(html, /<main[^>]*data-page="(home|event)"/, "the page says which script mounts it");
  });

  test(`HTML (${page}): no inline scripts, styles or event handlers (ready for a strict Content-Security-Policy)`, () => {
    const html = read(path.join(PUBLIC, page));
    for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\bsrc="/, `inline script: ${tag}`);
    for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) assert.equal(body.trim(), "", "a script tag must be empty (it only loads a file)");
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.doesNotMatch(html, /javascript:/i);
    assert.match(html, /<script type="module" src="js\/pages\/\w+\.js"><\/script>/);
  });

  test(`HTML (${page}): every file it loads exists`, () => {
    const html = read(path.join(PUBLIC, page));
    const targets = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|mailto:)/.test(u));
    assert.ok(targets.length >= 3);
    for (const target of targets) assert.ok(fs.existsSync(path.join(PUBLIC, target.split("?")[0])), `${page} loads ${target}`);
  });
}

test("HTML: the home page links to the event page, and the event page back to the list", () => {
  assert.ok(fs.existsSync(path.join(PUBLIC, "event.html")));
  assert.match(read(path.join(PUBLIC, "js/pages/home.js")), /event\.html\?id=/);
  assert.match(read(path.join(PUBLIC, "js/pages/event.js")), /href: "index\.html"/);
});

// ---------------------------------------------------------------------------
// 4. The real server really serves the whole website
// ---------------------------------------------------------------------------

test("SERVED: the real server delivers both pages, the stylesheet and every module, with the right types", async () => {
  const app = createFullApp({ publicDir: PUBLIC, logger: silent });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    // Walk from the HTML pages through every import, the way a browser would.
    const wanted = new Set(["/", "/index.html", "/event.html", "/css/styles.css"]);
    const queue = jsFiles.map((f) => "/" + rel(f));
    for (const page of pages) {
      for (const [, src] of read(path.join(PUBLIC, page)).matchAll(/<script[^>]*src="([^"]+)"/g)) wanted.add("/" + src);
    }
    for (const url of queue) wanted.add(url);

    assert.ok(wanted.size >= 13, `expected 2 pages, the stylesheet and 9 modules, found ${wanted.size}`);
    for (const url of wanted) {
      const res = await fetch(base + url);
      const type = res.headers.get("content-type");
      assert.equal(res.status, 200, url);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", url);
      if (url.endsWith(".js")) assert.match(type, /^text\/javascript/, `${url} must be served as JavaScript or the browser refuses the module`);
      else if (url.endsWith(".css")) assert.match(type, /^text\/css/, url);
      else assert.match(type, /^text\/html/, url);
    }
    // The page URLs a person types, with a query string.
    assert.equal((await fetch(`${base}/event.html?id=evt-sql`)).status, 200);
    assert.match(await (await fetch(`${base}/`)).text(), /DevsAssemble/);
    // The server's own code and data stay private.
    for (const secret of ["/src/server.js", "/package.json", "/data/devsassemble.db", "/docs/architecture.md", "/../package.json"]) {
      assert.equal((await fetch(base + secret)).status, 404, secret);
    }
  } finally {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  }
});
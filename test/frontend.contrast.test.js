import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// COLOUR CONTRAST (WCAG 2.1 AA)
//
// Text must stand out from its background: at least 4.5 to 1 (3 to 1 for
// borders and focus rings). People with low vision, or anyone in bright
// sunlight, depend on it. This test reads the REAL colours in styles.css and
// checks every pair that is used together, in both light and dark mode.

const CSS = fs.readFileSync(fileURLToPath(new URL("../public/css/styles.css", import.meta.url)), "utf8");

function tokensIn(block) {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2].toLowerCase()]));
}

const lightBlock = CSS.match(/^:root\s*\{([\s\S]*?)\n\}/m)[1];
const darkBlock = CSS.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n\s*\}\s*\}/)[1];
const LIGHT = tokensIn(lightBlock);
const DARK = tokensIn(darkBlock);

const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum ratio, where it is used]
const PAIRS = [
  ["text", "bg", 4.5, "body text"],
  ["text", "surface", 4.5, "text in cards, filters and the header"],
  ["muted", "bg", 4.5, "hints and dates on the page"],
  ["muted", "surface", 4.5, "hints and dates in cards; disabled buttons"],
  ["accent", "bg", 4.5, "links"],
  ["accent", "surface", 4.5, "links inside cards"],
  ["accent-text", "accent", 4.5, "text on buttons and the skip link"],
  ["danger-text", "danger-bg", 4.5, "error alerts"],
  ["danger-text", "bg", 4.5, "error text under a field"],
  ["danger-text", "surface", 4.5, "error text inside a card"],
  ["ok-text", "ok-bg", 4.5, "the 'seats left' badge and success notices"],
  ["low-text", "low-bg", 4.5, "the 'only a few left' badge and the demo banner"],
  ["soldout-text", "soldout-bg", 4.5, "the 'sold out' badge"],
  ["border", "bg", 3, "input borders and dividers"],
  ["border", "surface", 3, "card borders and input borders in cards"],
  ["focus", "bg", 3, "the keyboard focus ring"],
  ["focus", "surface", 3, "the keyboard focus ring inside cards"],
];

const TOKENS = ["bg", "surface", "text", "muted", "border", "accent", "accent-text", "focus", "danger-bg", "danger-text", "ok-bg", "ok-text", "low-bg", "low-text", "soldout-bg", "soldout-text"];

for (const [name, tokens] of [["light", LIGHT], ["dark", DARK]]) {
  test(`CONTRAST (${name}): every colour is defined`, () => {
    for (const token of TOKENS) assert.match(tokens[token] ?? "", /^#[0-9a-f]{6}$/, `--${token} is missing in ${name} mode`);
  });

  for (const [foreground, background, minimum, use] of PAIRS) {
    test(`CONTRAST (${name}): ${foreground} on ${background} is at least ${minimum}:1 (${use})`, () => {
      const ratio = contrast(tokens[foreground], tokens[background]);
      assert.ok(ratio >= minimum, `${tokens[foreground]} on ${tokens[background]} is only ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`);
    });
  }
}

test("CONTRAST: the checker itself is right (known answers)", () => {
  assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 0.01, "black on white is 21:1");
  assert.ok(Math.abs(contrast("#ffffff", "#ffffff") - 1) < 0.01, "the same colour is 1:1");
  assert.ok(Math.abs(contrast("#777777", "#ffffff") - 4.48) < 0.02, "the classic grey that just fails AA");
  assert.ok(contrast("#767676", "#ffffff") >= 4.5, "and the next grey that just passes");
});

test("CSS: every colour comes from a named token, so the contrast test covers all of them", () => {
  const outsideTokens = CSS.replace(/^:root\s*\{[\s\S]*?\n\}/m, "").replace(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{[\s\S]*?\n\s*\}\s*\}/, "");
  assert.doesNotMatch(outsideTokens, /#[0-9a-fA-F]{3,8}\b/, "a raw hex colour is used outside the token blocks");
  assert.doesNotMatch(outsideTokens, /\brgba?\(|\bhsla?\(/, "use tokens, not rgb() or hsl()");
  for (const [, name] of CSS.matchAll(/var\(--([a-z-]+)\)/g)) assert.ok(name in LIGHT, `var(--${name}) is not defined`);
});

test("CSS: keyboard focus is visible, hidden elements stay hidden, motion can be turned off, and touch targets are large", () => {
  assert.match(CSS, /:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--focus\)/);
  assert.match(CSS, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.match(CSS, /color-scheme:\s*light dark/);
  assert.match(CSS, /\.button[^{]*\{[^}]*min-height:\s*2\.75rem/, "buttons are at least 44px tall");
  assert.match(CSS, /input,\s*select\s*\{[^}]*min-height:\s*2\.75rem/, "inputs are at least 44px tall");
  assert.match(CSS, /\.visually-hidden/);
  assert.match(CSS, /\.skip-link:focus/);
});
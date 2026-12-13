// UI HELPERS: building the page safely.
//
// THE BIGGEST DANGER IN A WEBSITE: if you build a page by joining text into
// HTML (element.innerHTML = "<h2>" + title + "</h2>"), then a title like
//     <img src=x onerror="steal(document.cookie)">
// becomes a real element that RUNS CODE in everyone's browser. This is
// cross-site scripting (XSS).
//
// So this project never uses innerHTML. el() builds real DOM nodes, and text
// goes in as TEXT NODES. A text node can only ever show characters. It cannot
// become an element. A test scans every file in public/js and fails if
// innerHTML or friends appear.

// Properties that would let HTML or code in through the back door.
const FORBIDDEN = new Set(["innerHTML", "outerHTML", "html", "srcdoc", "style"]);

// Attributes that hold a web address.
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "poster"]);

// Set as a property, not an attribute, so the live value is right.
const PROPERTIES = new Set(["value", "checked", "disabled", "selected", "hidden"]);

const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);

/**
 * Allow relative links ("event.html?id=3", "#top") and http, https and mailto.
 * Refuse "javascript:", "data:" and anything else. Control characters and
 * spaces are removed first, because browsers ignore them in a scheme, so
 * "java\tscript:alert(1)" would otherwise slip through.
 */
export function safeUrl(value) {
  const text = String(value);
  const compact = text.replace(/[\u0000-\u0020\u007F-\u009F]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (scheme && !SAFE_SCHEMES.has(scheme[1].toLowerCase())) {
    throw new Error(`Unsafe link refused: "${text.slice(0, 30)}"`);
  }
  return text;
}

function appendChildren(parent, children) {
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (typeof child === "string" || typeof child === "number") {
      parent.append(document.createTextNode(String(child))); // TEXT, never HTML
    } else if (typeof child === "object" && typeof child.nodeType === "number") {
      parent.append(child);
    } else {
      throw new TypeError("el(): a child must be text or a DOM node");
    }
  }
}

/**
 * Build one element.
 *
 *   el("button", { type: "button", class: "primary", onclick: save }, ["Save"])
 *
 * props:    attributes and properties. onclick-style names take a FUNCTION.
 * children: text, nodes, or arrays of them. Text becomes a text node.
 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);

  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;

    if (FORBIDDEN.has(name)) {
      throw new Error(`el(): "${name}" is not allowed. Put text in children, and style with CSS classes`);
    }
    if (name.startsWith("on")) {
      if (typeof value !== "function") throw new TypeError(`el(): ${name} must be a function`);
      node.addEventListener(name.slice(2).toLowerCase(), value);
    } else if (name === "class") {
      node.className = value;
    } else if (name === "dataset") {
      Object.assign(node.dataset, value);
    } else if (URL_ATTRIBUTES.has(name)) {
      node.setAttribute(name, safeUrl(value));
    } else if (PROPERTIES.has(name)) {
      node[name] = value;
    } else {
      node.setAttribute(name, value === true ? "" : String(value));
    }
  }

  appendChildren(node, children);
  return node;
}

/** Remove everything inside a node. */
export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
  return node;
}

/**
 * Say something to screen-reader users through a live region. The region is
 * emptied first, so saying the same sentence twice is still announced.
 */
export function announce(region, message) {
  region.textContent = "";
  region.textContent = message;
}

/** Move keyboard focus to an element that is not normally focusable (a heading). */
export function focusElement(node) {
  if (!node) return;
  if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "-1");
  node.focus();
}

/** Disable a button and change its words while something is happening. */
export function setBusy(button, busy, busyLabel) {
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}
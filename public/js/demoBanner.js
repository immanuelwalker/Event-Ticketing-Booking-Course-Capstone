import { el, announce } from "./ui.js";

// THE DEMO BANNER: honest about what this site is until it is connected to the
// real server in Build 7.

export function mountDemoBanner(root, { onReset } = {}) {
  if (!root) return;
  const status = el("span", { class: "visually-hidden", role: "status", "aria-live": "polite" });

  const children = [
    el("p", {}, [
      el("strong", {}, ["Demo mode. "]),
      "This site shows fake events and a fake payment. No real money moves.",
    ]),
  ];

  if (onReset) {
    children.push(
      el(
        "button",
        {
          type: "button",
          class: "link-button",
          onclick: async () => {
            await onReset();
            announce(status, "Demo data has been reset.");
          },
        },
        ["Reset demo data"],
      ),
    );
  }

  root.replaceChildren(el("div", { class: "demo-banner" }, [...children, status]));
}
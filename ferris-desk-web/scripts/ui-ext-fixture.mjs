/**
 * A CDP-only OpenUI fixture for the Desk E2E.
 *
 * The real backend already publishes `/api/ui-extensions`, plugin assets and
 * widget scripts, but a test bench has no installed WIT app. This module gives
 * the browser exactly the wire shapes a real app would produce, so the E2E can
 * prove the shell mounts slots, pages, a custom document view and a code widget
 * without shipping a wasm guest. It is never imported by the product.
 */

export const UI_EXT_REVISION = "e2e-fixture-1";

export const UI_EXT_FEED = {
  revision: UI_EXT_REVISION,
  apps: [
    {
      owner: "fixture",
      extensions: [
        {
          slot: "form.view",
          doctype: "Task",
          component: "fx-task-view",
          label: "Task custom view",
          props: [],
        },
      ],
      dashboards: [
        {
          id: "ops",
          label: "Fixture ops",
          route: "/fixture-ops",
          default: false,
          widgets: [
            {
              id: "kpi",
              widget: "fixture.kpi",
              label: "Fixture KPI",
              span: 6,
              rows: 3,
              params: [["doctype", "Task"]],
            },
          ],
        },
      ],
      widgets: [
        {
          name: "kpi",
          label: "Fixture KPI",
          component: "fx-kpi",
          type: "stat",
          params: [{ name: "doctype", label: "DocType", value_type: "string", default: "Task" }],
          events: [],
          code_url: "/api/widgets/fixture/kpi/script.js",
          style_url: "/api/widgets/fixture/kpi/style.css",
        },
      ],
      website: {
        routes: [
          { path: "/fixture-status", component: "fx-status", type: "page" },
          { path: "/fixture-canvas", component: "fx-canvas", type: "bare" },
          { path: "/fixture-blog/:slug", component: "fx-blog", type: "page" },
        ],
      },
      assets: ["app.js", "app.css"],
    },
  ],
};

const ELEMENTS = ["fx-status", "fx-canvas", "fx-blog"];


export const UI_EXT_APP_JS = `
const define = (name, render) => {
  const tag = "ferris-" + name;
  if (customElements.get(tag)) return;
  customElements.define(tag, class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = render(this) + '<slot></slot>';
      this.dataset.mounted = name;
    }
  });
};
${ELEMENTS.map(
  (name) =>
    `define(${JSON.stringify(name)}, (el) => '<span data-fixture="' + ${JSON.stringify(
      name,
    )} + '">' + ${JSON.stringify(name)} + '</span>');`,
).join("\n")}
define("fx-task-view", (el) => {
  let doc = {};
  try { doc = el.dataset.doc ? JSON.parse(el.dataset.doc) : {}; } catch { doc = {}; }
  const safe = doc && typeof doc === "object" ? doc : {};
  return '<div data-fixture="task-view">Task view: ' + (safe.title || safe.name || "new") + '</div>';
});
`;

export const UI_EXT_APP_CSS = `
:host { display: block; }
[data-fixture] { font: inherit; color: inherit; }
ferris-fixture { display: none; }
`;

export const UI_EXT_KPI_JS = `
if (!customElements.get("ferris-fx-kpi")) {
  customElements.define("ferris-fx-kpi", class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;
      const root = this.attachShadow({ mode: "open" });
      const params = this.dataset.params ? JSON.parse(this.dataset.params) : [];
      root.innerHTML = '<div data-fixture="kpi">KPI ' + JSON.stringify(params) + '</div>';
      this.dataset.mounted = "kpi";
    }
  });
}
`;

export const UI_EXT_KPI_CSS = `
:host { display: block; }
[data-fixture="kpi"] { font-weight: 600; }
`;

/** The bodies the E2E answers for the fixture URLs. */
export const UI_EXT_BODIES = new Map([
  ["/api/ui-extensions", { type: "application/json", body: JSON.stringify(UI_EXT_FEED) }],
  ["app.js", { type: "text/javascript", body: UI_EXT_APP_JS }],
  ["app.css", { type: "text/css", body: UI_EXT_APP_CSS }],
  ["kpi.js", { type: "text/javascript", body: UI_EXT_KPI_JS }],
  ["kpi.css", { type: "text/css", body: UI_EXT_KPI_CSS }],
]);

/** Pick the fixture body for a request URL, ignoring query strings. */
export function uiExtFixture(pathname) {
  if (pathname === "/api/ui-extensions") {
    return UI_EXT_BODIES.get("/api/ui-extensions");
  }
  if (pathname.startsWith("/plugins/fixture/asset/")) {
    return pathname.endsWith(".css")
      ? UI_EXT_BODIES.get("app.css")
      : UI_EXT_BODIES.get("app.js");
  }
  if (pathname === "/api/widgets/fixture/kpi/script.js") {
    return UI_EXT_BODIES.get("kpi.js");
  }
  if (pathname === "/api/widgets/fixture/kpi/style.css") {
    return UI_EXT_BODIES.get("kpi.css");
  }
  return null;
}

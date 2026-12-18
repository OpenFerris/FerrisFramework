import { describe, expect, it } from "vitest";

import { parseUiFeed, parseWidgetInstance } from "./model";
import { formViewIn, requiresSatisfied } from "@/lib/ui-feed";

const payload = {
  revision: "abc123",
  apps: [
    {
      owner: "billing",
      extensions: [
        {
          slot: "form.view",
          doctype: "Invoice",
          component: "invoice-actions",
          label: "Acciones",
          props: [
            ["mode", "compact"],
            ["title", "$title"],
          ],
          requires: "System Manager",
        },
        { slot: "form.view", component: "status-pill" },
        { slot: "form.view", component: "" },
      ],
      dashboards: [],
      widgets: [],
      website: {
        routes: [
          { path: "/blog/:slug", component: "blog-post", type: "page" },
          { path: "/canvas", component: "canvas-app" },
        ],
      },
      assets: ["ui/app.js", "ui/app.css", 7],
    },
    { owner: "", extensions: [] },
  ],
};

describe("parseUiFeed", () => {
  it("reads the `{revision, apps}` envelope", () => {
    const feed = parseUiFeed(payload);
    expect(feed?.revision).toBe("abc123");
    expect(feed?.apps.map((app) => app.owner)).toEqual(["billing"]);
  });

  it("accepts the bare-array fixture shape with an empty revision", () => {
    const feed = parseUiFeed([{ owner: "a", dashboards: [], widgets: [] }]);
    expect(feed?.revision).toBe("");
    expect(feed?.apps[0]?.owner).toBe("a");
  });

  it("returns null when the body is not a feed", () => {
    expect(parseUiFeed(null)).toBeNull();
    expect(parseUiFeed({})).toBeNull();
    expect(parseUiFeed({ apps: "nope" })).toBeNull();
    expect(parseUiFeed("nope")).toBeNull();
  });

  it("parses extensions, assets and website routes", () => {
    const app = parseUiFeed(payload)?.apps[0];
    expect(app?.extensions).toHaveLength(2);
    expect(app?.extensions?.[0]).toEqual({
      slot: "form.view",
      doctype: "Invoice",
      component: "invoice-actions",
      label: "Acciones",
      props: [
        ["mode", "compact"],
        ["title", "$title"],
      ],
      requires: "System Manager",
    });
    // The empty component is dropped, never mounted.
    expect(app?.extensions?.[1]?.component).toBe("status-pill");
    expect(app?.assets).toEqual(["ui/app.js", "ui/app.css"]);
    expect(app?.website?.routes).toEqual([
      { path: "/blog/:slug", component: "blog-post", type: "page" },
      // `type` absent defaults to `page`, never to bare.
      { path: "/canvas", component: "canvas-app", type: "page" },
    ]);
  });
});

describe("requires", () => {
  it("passes when absent or blank", () => {
    expect(requiresSatisfied(undefined, [])).toBe(true);
    expect(requiresSatisfied(null, [])).toBe(true);
    expect(requiresSatisfied("", [])).toBe(true);
  });

  it("matches a role case-insensitively, with `role:` and `permission:` aliases", () => {
    expect(requiresSatisfied("System Manager", ["system manager"])).toBe(true);
    expect(requiresSatisfied("role:System Manager", ["System Manager"])).toBe(true);
    expect(requiresSatisfied("permission:Ops", ["ops"])).toBe(true);
    expect(requiresSatisfied("Ops", ["Sales"])).toBe(false);
  });

  it("treats `,`/`|` as alternatives and `*` as always visible", () => {
    expect(requiresSatisfied("Sales | Ops", ["Ops"])).toBe(true);
    expect(requiresSatisfied("Sales, Ops", ["Sales"])).toBe(true);
    expect(requiresSatisfied("Sales, Ops", ["Guest"])).toBe(false);
    expect(requiresSatisfied("*", [])).toBe(true);
    expect(requiresSatisfied("ANY", [])).toBe(true);
  });
});

describe("form.view selection", () => {
  it("form.view must name its doctype and is first in feed order", () => {
    const feed = parseUiFeed({
      revision: "r",
      apps: [
        {
          owner: "a",
          extensions: [
            { slot: "form.view", component: "all-forms" },
            { slot: "form.view", doctype: "Invoice", component: "letter" },
          ],
          dashboards: [],
          widgets: [],
        },
        {
          owner: "b",
          extensions: [
            { slot: "form.view", doctype: "invoice", component: "second" },
          ],
          dashboards: [],
          widgets: [],
        },
      ],
    });
    const list = feed?.apps ?? [];
    expect(formViewIn(list, "Invoice", [])?.extension.component).toBe("letter");
    expect(formViewIn(list, "Task", [])).toBeNull();
  });
});


describe("parseUiFeed visibility and nested containers", () => {
  it("reads visible_in_editor false and container children recursively", () => {
    const feed = parseUiFeed({
      revision: "r",
      apps: [
        {
          owner: "acme",
          extensions: [],
          dashboards: [],
          widgets: [
            { name: "public", label: "Public", component: "acme-public", type: "chart", events: [] },
            {
              name: "private",
              label: "Private",
              component: "acme-private",
              type: "chart",
              events: [],
              visible_in_editor: false,
            },
          ],
        },
      ],
    });
    expect(feed?.apps[0]?.widgets.map((widget) => [widget.name, widget.visible_in_editor])).toEqual([
      ["public", undefined],
      ["private", false],
    ]);
    const instance = {
      id: "box",
      widget: "host.container",
      params: [],
      children: [{ id: "kpi", widget: "host.stat", params: [] }],
    };
    expect(parseUiFeed({ revision: "r", apps: [{ owner: "host", widgets: [], dashboards: [] }] })).toBeTruthy();
    const board = parseUiFeed({
      revision: "r",
      apps: [{
        owner: "acme",
        extensions: [],
        widgets: [],
        dashboards: [{
          id: "board", label: "Board", route: "/board", default: false,
          widgets: [{ id: "desk", widget: "host.stat", params: [] }],
          mobile_widgets: [{ id: "mob", widget: "host.action", params: [] }],
        }],
      }],
    })?.apps[0]?.dashboards[0];
    expect(board?.widgets.map((widget) => widget.id)).toEqual(["desk"]);
    expect(board?.mobile_widgets?.map((widget) => widget.id)).toEqual(["mob"]);
    const widgetDef = parseUiFeed({
      revision: "r",
      apps: [{
        owner: "acme",
        extensions: [],
        dashboards: [],
        widgets: [{
          name: "chart", component: "acme-chart", type: "chart", params: [], events: [],
          size: { span: 32, rows: 6 }, min: { span: 16, rows: 3 },
          mobile_size: { span: 18, rows: 11 }, mobile_min: { span: 9, rows: 6 },
        }],
      }],
    })?.apps[0]?.widgets[0];
    expect(widgetDef?.mobile_size).toEqual({ span: 18, rows: 11 });
    expect(widgetDef?.mobile_min).toEqual({ span: 9, rows: 6 });
    expect(parseWidgetInstance(instance)).toMatchObject({
      id: "box",
      children: [{ id: "kpi", widget: "host.stat" }],
    });
  });
});

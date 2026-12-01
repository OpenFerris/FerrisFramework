import { describe, expect, it } from "vitest";

import { parseUiFeed } from "./model";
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

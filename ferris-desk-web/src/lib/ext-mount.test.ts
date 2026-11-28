import { describe, expect, it } from "vitest";

import {
  componentTag,
  doctypeMatches,
  propsJson,
  resolveProps,
} from "./ext-mount";
import { localWidgetAsset, sameOriginPath } from "./ext-assets";

describe("componentTag", () => {
  it("prefixes the reserved namespace and lowercases", () => {
    expect(componentTag("invoice-actions")).toBe("ferris-invoice-actions");
    expect(componentTag("My Widget")).toBe("ferris-my-widget");
  });

  it("turns every non-alphanumeric character into a hyphen", () => {
    expect(componentTag("a_b.c")).toBe("ferris-a-b-c");
    expect(componentTag("v2/chart")).toBe("ferris-v2-chart");
  });

  it("keeps the literal mapping for an empty component", () => {
    expect(componentTag("")).toBe("ferris-");
    expect(componentTag("---")).toBe("ferris----");
  });
});

describe("doctypeMatches", () => {
  it("treats a declaration without a doctype as global", () => {
    expect(doctypeMatches(undefined, "Invoice")).toBe(true);
    expect(doctypeMatches(null, "Invoice")).toBe(true);
    expect(doctypeMatches("", "Invoice")).toBe(true);
    expect(doctypeMatches(undefined, null)).toBe(true);
  });

  it("compares a declared doctype case-insensitively", () => {
    expect(doctypeMatches("Invoice", "invoice")).toBe(true);
    expect(doctypeMatches("INVOICE", "Invoice")).toBe(true);
    expect(doctypeMatches("Invoice", "Task")).toBe(false);
  });

  it("never lets a doctype-scoped declaration match the document-less case", () => {
    expect(doctypeMatches("Invoice", null)).toBe(false);
    expect(doctypeMatches("Invoice", "")).toBe(false);
    expect(doctypeMatches("Invoice", undefined)).toBe(false);
  });
});

describe("$field props", () => {
  const row = { title: "Hoy", count: 3, nested: { ok: true } };

  it("projects a `$field` value from the row, JSON-typed", () => {
    expect(
      resolveProps(
        [
          ["title", "$title"],
          ["count", "$count"],
          ["nested", "$nested"],
          ["missing", "$nope"],
        ],
        row,
      ),
    ).toEqual([
      ["title", "Hoy"],
      ["count", 3],
      ["nested", { ok: true }],
      ["missing", null],
    ]);
  });

  it("sends every other value verbatim as a string", () => {
    expect(resolveProps([["mode", "compact"], ["label", "Hoy"]], row)).toEqual([
      ["mode", "compact"],
      ["label", "Hoy"],
    ]);
  });

  it("projects to null without a row", () => {
    expect(resolveProps([["title", "$title"]], undefined)).toEqual([["title", null]]);
    expect(resolveProps([["title", "$title"]], null)).toEqual([["title", null]]);
  });

  it("emits `data-props` only when the declaration has props", () => {
    expect(propsJson([], row)).toBeUndefined();
    expect(propsJson([["title", "$title"]], row)).toBe('[["title","Hoy"]]');
  });
});

describe("URL safety", () => {
  it("accepts root-relative, traversal-free paths", () => {
    expect(sameOriginPath("/blog/hoy?x=1")).toBe("/blog/hoy?x=1");
    expect(sameOriginPath("/plugins/app/asset/ui/a.js")).toBe("/plugins/app/asset/ui/a.js");
  });

  it("refuses schemes, protocol-relative hosts, backslashes and traversal", () => {
    expect(sameOriginPath("https://evil.test/x")).toBeNull();
    expect(sameOriginPath("//evil.test/x")).toBeNull();
    expect(sameOriginPath("/\\evil")).toBeNull();
    expect(sameOriginPath("plugins/app/x")).toBeNull();
    expect(sameOriginPath("/plugins/../app/x")).toBeNull();
    expect(sameOriginPath("/plugins/./x")).toBeNull();
    expect(sameOriginPath("/a\nb")).toBeNull();
    expect(sameOriginPath("")).toBeNull();
  });

  it("allowlists only the widget and plugin prefixes", () => {
    expect(localWidgetAsset("/api/widgets/app/kpi/script.js")).toBe(
      "/api/widgets/app/kpi/script.js",
    );
    expect(localWidgetAsset("/plugins/app/asset/ui/kpi.js?v=1")).toBe(
      "/plugins/app/asset/ui/kpi.js?v=1",
    );
    expect(localWidgetAsset("/api/resource/User/x")).toBeNull();
    expect(localWidgetAsset("https://evil.test/kpi.js")).toBeNull();
    expect(localWidgetAsset(null)).toBeNull();
  });
});

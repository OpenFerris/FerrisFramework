import { describe, expect, it } from "vitest";

import { parseSearchHits } from "@/app/types";

import { encodeSearchQuery, matchCommands, searchGroupFor } from "./search";

describe("global search client", () => {
  it("percent-encodes a query without mangling non-ASCII text", () => {
    expect(encodeSearchQuery("a b")).toBe("a%20b");
    expect(encodeSearchQuery("ñ")).toBe("%C3%B1");
  });

  it("groups pages, reports and documents into their own buckets", () => {
    expect(searchGroupFor("page")).toBe("desk.search.group.pages");
    expect(searchGroupFor("report")).toBe("desk.search.group.reports");
    expect(searchGroupFor("document")).toBe("desk.search.group.documents");
    expect(searchGroupFor("command")).toBe("desk.search.group.commands");
  });

  it("matches static commands and hides the console from a non-superuser", () => {
    expect(matchCommands("desk", ["Guest"]).map((command) => command.route)).toContain("/desk");
    expect(matchCommands("settings", ["Guest"]).map((command) => command.route)).toContain(
      "/settings",
    );
    expect(matchCommands("console", ["Guest"])).toEqual([]);
    expect(matchCommands("console", ["System Manager"]).map((command) => command.route)).toEqual([
      "/desk/console",
    ]);
    expect(matchCommands("   ", ["System Manager"])).toEqual([]);
  });

  it("classifies legacy hits and keeps an explicit server kind", () => {
    const hits = parseSearchHits([
      { doctype: "Task", name: "T-1", title: "One", module: "Projects", route: "/desk/P/T-1" },
      { kind: "page", doctype: "Page", name: "home", title: "Home", module: "Build", route: "/home" },
      { kind: "report", doctype: "Report", name: "Ops", title: "Ops", module: "Build", route: "/r" },
    ]);
    expect(hits.map((hit) => hit.kind)).toEqual(["document", "page", "report"]);
  });
});

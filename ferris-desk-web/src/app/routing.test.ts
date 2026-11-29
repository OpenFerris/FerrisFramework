import { describe, expect, it } from "vitest";

import {
  currentTarget,
  isBareChrome,
  isDeskHome,
  isDeskPath,
  isLoginPath,
  loginRedirect,
  postLoginTarget,
  resolveDocSegment,
  safeNext,
} from "./routing";

describe("resolveDocSegment (the third-segment dispatcher)", () => {
  it("opens the layout editor for `layout`", () => {
    expect(resolveDocSegment("layout")).toEqual({ kind: "layout" });
    expect(resolveDocSegment("Layout")).toEqual({ kind: "layout" });
  });

  it("maps every collection keyword to its view", () => {
    expect(resolveDocSegment("list")).toEqual({ kind: "collection", view: "list" });
    expect(resolveDocSegment("kanban")).toEqual({ kind: "collection", view: "kanban" });
    expect(resolveDocSegment("calendar")).toEqual({ kind: "collection", view: "calendar" });
    expect(resolveDocSegment("tree")).toEqual({ kind: "collection", view: "tree" });
    expect(resolveDocSegment("gantt")).toEqual({ kind: "collection", view: "gantt" });
    expect(resolveDocSegment("report")).toEqual({ kind: "collection", view: "report" });
  });

  it("is case-insensitive, like DocRoute", () => {
    expect(resolveDocSegment("KANBAN")).toEqual({ kind: "collection", view: "kanban" });
    expect(resolveDocSegment("LiSt")).toEqual({ kind: "collection", view: "list" });
  });

  it("treats anything else as a document name", () => {
    expect(resolveDocSegment("TASK-0001")).toEqual({ kind: "document" });
    expect(resolveDocSegment("new")).toEqual({ kind: "document" });
    expect(resolveDocSegment("layout-editor")).toEqual({ kind: "document" });
    expect(resolveDocSegment("")).toEqual({ kind: "document" });
    expect(resolveDocSegment(undefined)).toEqual({ kind: "document" });
  });
});

describe("?next= handling", () => {
  it("accepts local paths and nothing else", () => {
    expect(safeNext("/desk/app/Task")).toBe("/desk/app/Task");
    expect(safeNext("/")).toBe("/");
    expect(safeNext("/desk?x=1")).toBe("/desk?x=1");
    // Open-redirect attempts fall back to the desk home.
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("/\\evil")).toBe("/");
    expect(safeNext("/x\nSet-Cookie: y")).toBe("/");
    expect(safeNext(undefined)).toBe("/");
    expect(safeNext(null)).toBe("/");
  });

  it("never sends a signed-in visitor back to /login", () => {
    expect(postLoginTarget("/login")).toBe("/");
    expect(postLoginTarget("/login?next=/desk")).toBe("/");
    expect(postLoginTarget("/desk/Users/User")).toBe("/desk/Users/User");
    expect(postLoginTarget(undefined)).toBe("/");
  });

  it("builds the redirect with the destination percent-encoded", () => {
    expect(loginRedirect("/desk/Users/User")).toBe("/login?next=%2Fdesk%2FUsers%2FUser");
    expect(loginRedirect("/report/ops?tab=1")).toBe(
      "/login?next=%2Freport%2Fops%3Ftab%3D1",
    );
    expect(loginRedirect("/a b")).toBe("/login?next=%2Fa%20b");
  });

  it("keeps the query when a 401 records where the user was", () => {
    expect(currentTarget("/desk/a/b", "?x=1&y=2")).toBe("/desk/a/b?x=1&y=2");
    expect(currentTarget("/desk/a/b", "")).toBe("/desk/a/b");
  });
});

describe("chrome rules", () => {
  it("treats /login and /desk as bare, with or without a trailing slash", () => {
    expect(isLoginPath("/login")).toBe(true);
    expect(isLoginPath("/login/")).toBe(true);
    expect(isDeskHome("/desk/")).toBe(true);
    expect(isBareChrome("/desk")).toBe(true);
    expect(isBareChrome("/desk/Users/User")).toBe(false);
    expect(isBareChrome("/settings")).toBe(false);
  });

  it("scopes the Desk to /desk and its children", () => {
    expect(isDeskPath("/desk")).toBe(true);
    expect(isDeskPath("/desk/")).toBe(true);
    expect(isDeskPath("/desk/Users/Role")).toBe(true);
    expect(isDeskPath("/desk/Users/Role/new")).toBe(true);
    expect(isDeskPath("/deskfoo")).toBe(false);
    expect(isDeskPath("/settings")).toBe(false);
    expect(isDeskPath("/report/ops")).toBe(false);
    expect(isDeskPath("/calendar")).toBe(false);
    expect(isDeskPath("/")).toBe(false);
  });
});

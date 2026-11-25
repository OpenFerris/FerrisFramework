import { describe, expect, it } from "vitest";

import { errorText, viewKey } from "./effects";

describe("viewKey", () => {
  it("matches `view_key` in ferris-desk-core", () => {
    expect(viewKey("Projects", "Task", "list")).toBe("ferris.view.Projects.Task.list");
  });

  it("keeps two doctypes in the same module apart", () => {
    expect(viewKey("Projects", "Task", "list")).not.toBe(
      viewKey("Projects", "Invoice", "list"),
    );
  });
});

describe("errorText", () => {
  it("prefers the server's message", () => {
    expect(
      errorText({
        ok: true,
        status: 403,
        body: { error: "forbidden", message: "not allowed to read Task" },
      }),
    ).toBe("not allowed to read Task");
  });

  it("falls back to the status when the body has no message", () => {
    expect(errorText({ ok: true, status: 500, body: null }, "Could not load")).toBe(
      "Could not load (HTTP 500)",
    );
  });

  it("surfaces a transport failure verbatim", () => {
    expect(
      errorText({ ok: false, code: "network", message: "Failed to fetch" }, "ignored"),
    ).toBe("Failed to fetch");
  });
});

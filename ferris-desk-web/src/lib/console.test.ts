/**
 * The System Console contract: defensive parsers, the two error shapes and the
 * one place a method name enters the editor.
 *
 * The backend is already covered by `ferris-server/src/router/console.rs`; this
 * file pins what the Desk does with its answers so a missing field never turns
 * into a crash or a silent empty table.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./effects")>();
  return { ...actual, apiGet: vi.fn(), apiRequest: vi.fn() };
});

import { apiGet, apiRequest } from "./effects";
import {
  appendMethod,
  canUseConsole,
  consoleErrorText,
  fetchConsoleMethods,
  parseConsoleMethods,
  parseConsoleResult,
  runConsoleQuery,
} from "./console";

const get = vi.mocked(apiGet);
const request = vi.mocked(apiRequest);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("canUseConsole", () => {
  it("accepts the two roles the server accepts", () => {
    expect(canUseConsole(["System Manager"])).toBe(true);
    expect(canUseConsole(["Administrator"])).toBe(true);
    expect(canUseConsole(["Reader", "Administrator"])).toBe(true);
  });

  it("refuses every other role", () => {
    expect(canUseConsole([])).toBe(false);
    expect(canUseConsole(["Guest", "Reader", "Workspace Manager"])).toBe(false);
  });
});

describe("parseConsoleMethods", () => {
  it("keeps registered names, trims them and removes duplicates", () => {
    expect(
      parseConsoleMethods({
        methods: [" ping ", "admin.rebuild", "ping", "", 42, null],
      }),
    ).toEqual(["ping", "admin.rebuild"]);
  });

  it("returns an empty list for a malformed payload", () => {
    expect(parseConsoleMethods(null)).toEqual([]);
    expect(parseConsoleMethods({ methods: "ping" })).toEqual([]);
    expect(parseConsoleMethods({})).toEqual([]);
  });
});

describe("parseConsoleResult", () => {
  it("reads columns, rows, total and truncated as the server sends them", () => {
    const result = parseConsoleResult({
      columns: [
        { fieldname: "name", label: "Name", fieldtype: "Data" },
        { fieldname: "status", label: "Status", fieldtype: "Data" },
      ],
      rows: [
        ["a", "open"],
        ["b", null],
      ],
      total: 2,
      truncated: false,
    });

    expect(result).not.toBeNull();
    expect(result?.columns.map((column) => column.label)).toEqual(["Name", "Status"]);
    expect(result?.rows).toEqual([
      ["a", "open"],
      ["b", null],
    ]);
    expect(result?.total).toBe(2);
    expect(result?.truncated).toBe(false);
  });

  it("derives columns for a row-first answer and pads every row", () => {
    const result = parseConsoleResult({
      rows: [["a", 1, true], ["b"]],
    });

    expect(result?.columns.map((column) => column.fieldname)).toEqual([
      "column_1",
      "column_2",
      "column_3",
    ]);
    expect(result?.columns[1]?.label).toBe("Column 2");
    expect(result?.rows).toEqual([
      ["a", 1, true],
      ["b", null, null],
    ]);
    expect(result?.total).toBe(2);
    expect(result?.truncated).toBe(false);
  });

  it("keeps extra cells in synthetic columns instead of dropping them", () => {
    const result = parseConsoleResult({
      columns: [{ fieldname: "name", label: "Name", fieldtype: "Data" }],
      rows: [["a", "extra"]],
      total: 1,
    });

    expect(result?.columns).toHaveLength(2);
    expect(result?.columns[1]?.fieldname).toBe("column_2");
    expect(result?.rows).toEqual([["a", "extra"]]);
  });

  it("turns nested values into JSON text and skips non-array rows", () => {
    const result = parseConsoleResult({
      columns: [{ fieldname: "payload", fieldtype: "JSON" }],
      rows: [['{"a":1}'], { not: "a row" }, [["nested"]]],
      total: 2,
    });

    expect(result?.columns[0]?.label).toBe("Payload");
    expect(result?.rows).toEqual([['{"a":1}'], ['["nested"]']]);
  });

  it("falls back to the row count and false for a partial payload", () => {
    const result = parseConsoleResult({ columns: [], rows: [], total: -4 });
    expect(result?.total).toBe(0);
    expect(result?.truncated).toBe(false);
    expect(result?.columns).toEqual([]);
  });

  it("refuses a body that is not an object at all", () => {
    expect(parseConsoleResult(null)).toBeNull();
    expect(parseConsoleResult("rows")).toBeNull();
    expect(parseConsoleResult([])).toBeNull();
  });
});

describe("consoleErrorText", () => {
  it("prefers the shared taxonomy's message", () => {
    expect(
      consoleErrorText({
        ok: true,
        status: 400,
        body: { error: "validation", message: "The SQL is not read-only" },
      }),
    ).toBe("The SQL is not read-only");
  });

  it("reads the gate and limiter shape, which only carries error", () => {
    expect(
      consoleErrorText({ ok: true, status: 403, body: { error: "Role required" } }),
    ).toBe("Role required");
    expect(
      consoleErrorText({ ok: true, status: 429, body: { error: "Try again in a minute" } }),
    ).toBe("Try again in a minute");
  });

  it("falls back for an empty body and keeps a transport message", () => {
    expect(consoleErrorText({ ok: false, code: "network", message: "offline" })).toBe(
      "offline",
    );
    expect(consoleErrorText({ ok: true, status: 500, body: null }, "Query failed")).toBe(
      "Query failed (HTTP 500)",
    );
  });
});

describe("fetchConsoleMethods", () => {
  it("returns the parsed method names", async () => {
    get.mockResolvedValue({ ok: true, status: 200, body: { methods: ["ping"] } });
    await expect(fetchConsoleMethods()).resolves.toEqual({
      ok: true,
      value: ["ping"],
    });
    expect(get).toHaveBeenCalledWith("/api/console/methods");
  });

  it("keeps the server's 403 explanation", async () => {
    get.mockResolvedValue({
      ok: true,
      status: 403,
      body: { error: "`System Manager` or `Administrator` is required" },
    });
    await expect(fetchConsoleMethods()).resolves.toEqual({
      ok: false,
      status: 403,
      message: "`System Manager` or `Administrator` is required",
    });
  });
});

describe("runConsoleQuery", () => {
  it("posts the SQL and the optional limit, then parses the result", async () => {
    request.mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        columns: [{ fieldname: "n", label: "N", fieldtype: "Int" }],
        rows: [[1]],
        total: 1,
        truncated: false,
      },
    });

    const answer = await runConsoleQuery("SELECT 1 AS n", 50);

    expect(request).toHaveBeenCalledWith({
      method: "POST",
      path: "/api/console/query",
      body: { sql: "SELECT 1 AS n", limit: 50 },
    });
    expect(answer).toEqual({
      ok: true,
      value: {
        columns: [{ fieldname: "n", label: "N", fieldtype: "Int" }],
        rows: [[1]],
        total: 1,
        truncated: false,
      },
    });
  });

  it("omits a limit that is not a positive number", async () => {
    request.mockResolvedValue({
      ok: true,
      status: 200,
      body: { columns: [], rows: [], total: 0, truncated: false },
    });

    await runConsoleQuery("SELECT 1", 0);
    expect(request).toHaveBeenLastCalledWith({
      method: "POST",
      path: "/api/console/query",
      body: { sql: "SELECT 1" },
    });
  });

  it("keeps a 429's message and status", async () => {
    request.mockResolvedValue({
      ok: true,
      status: 429,
      body: { error: "console query limit reached; try again in a minute" },
    });

    await expect(runConsoleQuery("SELECT 1")).resolves.toEqual({
      ok: false,
      status: 429,
      message: "console query limit reached; try again in a minute",
    });
  });

  it("refuses a successful answer that is not a result set", async () => {
    request.mockResolvedValue({ ok: true, status: 200, body: null });

    const answer = await runConsoleQuery("SELECT 1");
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.status).toBe(200);
      expect(answer.message).toContain("not a result set");
    }
  });
});

describe("appendMethod", () => {
  it("replaces an empty editor and appends to a non-empty one", () => {
    expect(appendMethod("   ", "ping")).toBe("ping");
    expect(appendMethod("SELECT 1\n", "ping")).toBe("SELECT 1\nping");
    expect(appendMethod("SELECT 1", "   ")).toBe("SELECT 1");
  });
});

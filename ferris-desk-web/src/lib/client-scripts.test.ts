/**
 * The Client Script contract: the defensive reader, the read route and the
 * module wrapper.
 *
 * Blob imports are a browser capability, so the runner itself is not executed
 * here; the pure pieces (parse, path, wrapper, the read call) are pinned.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./effects")>();
  return { ...actual, apiGet: vi.fn(), apiRequest: vi.fn() };
});

import { apiGet } from "./effects";
import {
  clientScriptModuleSource,
  clientScriptsPath,
  fetchClientScripts,
  parseClientScripts,
  runClientScripts,
  type ClientScriptApi,
} from "./client-scripts";

const get = vi.mocked(apiGet);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("parseClientScripts", () => {
  it("keeps the scripts the server publishes", () => {
    expect(
      parseClientScripts({
        scripts: [
          { name: "task-banner", script: "ferris.notify('info', 'hi')" },
          { name: " task-guard ", script: "  ferris.set_value('status', 'Open')" },
        ],
      }),
    ).toEqual([
      { name: "task-banner", script: "ferris.notify('info', 'hi')" },
      { name: "task-guard", script: "  ferris.set_value('status', 'Open')" },
    ]);
  });

  it("drops malformed, blank and duplicated rows", () => {
    expect(
      parseClientScripts({
        scripts: [
          null,
          42,
          { script: "ferris.log('no name')" },
          { name: "", script: "ferris.log('blank name')" },
          { name: "empty", script: "   " },
          { name: "keep", script: "ferris.log('once')" },
          { name: "keep", script: "ferris.log('twice')" },
        ],
      }),
    ).toEqual([{ name: "keep", script: "ferris.log('once')" }]);
  });

  it("answers an empty list for every malformed envelope", () => {
    expect(parseClientScripts(null)).toEqual([]);
    expect(parseClientScripts([])).toEqual([]);
    expect(parseClientScripts({})).toEqual([]);
    expect(parseClientScripts({ scripts: "nope" })).toEqual([]);
  });
});

describe("clientScriptsPath", () => {
  it("encodes the DocType as one path segment", () => {
    expect(clientScriptsPath("Task")).toBe("/api/scripts/client/Task");
    expect(clientScriptsPath("Script Fixture")).toBe(
      "/api/scripts/client/Script%20Fixture",
    );
    expect(clientScriptsPath("A/B?C")).toBe("/api/scripts/client/A%2FB%3FC");
  });
});

describe("clientScriptModuleSource", () => {
  it("wraps the row in an async default export and keeps a line break", () => {
    expect(clientScriptModuleSource("ferris.log('hi')")).toBe(
      "export default async function(ferris) {\nferris.log('hi')\n}\n",
    );
    // A trailing line comment must not swallow the closing brace.
    expect(clientScriptModuleSource("// note")).toBe(
      "export default async function(ferris) {\n// note\n}\n",
    );
  });
});

describe("fetchClientScripts", () => {
  it("reads the encoded route and parses its scripts", async () => {
    get.mockResolvedValue({
      ok: true,
      status: 200,
      body: { scripts: [{ name: "task-banner", script: "ferris.log('hi')" }] },
    });
    await expect(fetchClientScripts("Script Fixture")).resolves.toEqual({
      ok: true,
      value: [{ name: "task-banner", script: "ferris.log('hi')" }],
    });
    expect(get).toHaveBeenCalledWith("/api/scripts/client/Script%20Fixture");
  });

  it("does not call the server without a DocType", async () => {
    await expect(fetchClientScripts("   ")).resolves.toEqual({ ok: true, value: [] });
    expect(get).not.toHaveBeenCalled();
  });

  it("reports a failed read as a message the loader can log", async () => {
    get.mockResolvedValue({
      ok: true,
      status: 404,
      body: { message: "DocType not found" },
    });
    await expect(fetchClientScripts("Task")).resolves.toEqual({
      ok: false,
      message: "DocType not found",
    });
  });
});

describe("runClientScripts", () => {
  it("is a no-op for an empty catalogue", async () => {
    const api: ClientScriptApi = {
      doc: null,
      get_value: () => "",
      set_value: () => {},
      refresh: () => {},
      call: async () => null,
      notify: () => {},
      log: () => {},
    };
    await expect(runClientScripts([], api)).resolves.toBeUndefined();
  });
});

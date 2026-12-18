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
  ClientScriptAbort,
  clientScriptModuleSource,
  clientScriptsPath,
  createClientScriptEventRegistry,
  fetchClientScripts,
  guardedSave,
  parseClientScripts,
  parseFieldProperties,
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

describe("createClientScriptEventRegistry", () => {
  it("runs handlers in registration order and honours unsubscribe/off", async () => {
    const events = createClientScriptEventRegistry();
    const calls: string[] = [];
    const first = () => {
      calls.push("first");
    };
    const second = () => {
      calls.push("second");
    };
    events.on("validate", first);
    const offSecond = events.on("validate", second);

    await expect(events.emit("validate", null)).resolves.toEqual({
      ok: true,
      message: null,
    });
    expect(calls).toEqual(["first", "second"]);

    offSecond();
    await events.emit("validate", null);
    expect(calls).toEqual(["first", "second", "first"]);

    events.off("validate", first);
    await events.emit("validate", null);
    expect(calls).toEqual(["first", "second", "first"]);
    expect(events.size()).toBe(0);
  });

  it("stops a guard at `false` and skips the remaining handlers", async () => {
    const events = createClientScriptEventRegistry();
    const later = vi.fn();
    events.on("validate", () => false);
    events.on("validate", later);

    await expect(events.emit("validate", null)).resolves.toEqual({
      ok: false,
      message: null,
    });
    expect(later).not.toHaveBeenCalled();
  });

  it("turns ferris.abort and a thrown error into a blocking message", async () => {
    const events = createClientScriptEventRegistry();
    events.on("before_save", () => {
      throw new ClientScriptAbort("Alta needs an owner");
    });
    await expect(events.emit("before_save", null)).resolves.toEqual({
      ok: false,
      message: "Alta needs an owner",
    });

    const thrown = createClientScriptEventRegistry();
    thrown.on("before_save", () => {
      throw new Error("boom");
    });
    await expect(thrown.emit("before_save", null)).resolves.toEqual({
      ok: false,
      message: "boom",
    });
  });

  it("logs notification-event failures and still runs the next handler", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = createClientScriptEventRegistry();
    const later = vi.fn();
    events.on("after_save", () => {
      throw new Error("nope");
    });
    events.on("after_save", later);

    await expect(events.emit("after_save", null)).resolves.toEqual({
      ok: true,
      message: null,
    });
    expect(later).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("does not save when validate returns false", async () => {
    const events = createClientScriptEventRegistry();
    events.on("validate", () => false);
    const save = vi.fn();

    await expect(guardedSave(events, null, save)).resolves.toEqual({
      ok: false,
      message: null,
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("saves once the guard events pass", async () => {
    const events = createClientScriptEventRegistry();
    const order: string[] = [];
    events.on("validate", () => {
      order.push("validate");
    });
    events.on("before_save", () => {
      order.push("before_save");
    });
    const save = vi.fn(() => {
      order.push("save");
    });

    await expect(guardedSave(events, null, save)).resolves.toEqual({
      ok: true,
      message: null,
    });
    expect(order).toEqual(["validate", "before_save", "save"]);
  });
});

describe("field and row events", () => {
  it("routes each core event to its own subscription, in order", async () => {
    const events = createClientScriptEventRegistry();
    const seen: string[] = [];
    events.onFieldChange("amount", (change) => {
      seen.push(`field ${change.field}=${String(change.value)}`);
    });
    events.onRowAdd("lines", (row) => {
      seen.push(`add ${row.table}:${row.index}`);
    });
    events.onRowRemove("lines", (row) => {
      seen.push(`remove ${row.table}:${row.index}`);
    });
    events.onRowChange("lines", (row) => {
      seen.push(`change ${row.table}:${row.index}.${row.field ?? ""}`);
    });
    expect(events.size()).toBe(4);

    const value = (field: string): string | boolean => (field === "amount" ? "42" : "");
    await events.dispatchFormEvent(
      { kind: "field_changed", field: "amount" },
      value,
    );
    await events.dispatchFormEvent(
      { kind: "row_added", table: "lines", index: 0 },
      value,
    );
    await events.dispatchFormEvent(
      { kind: "row_changed", table: "lines", index: 0, field: "label" },
      value,
    );
    await events.dispatchFormEvent(
      { kind: "row_removed", table: "lines", index: 0 },
      value,
    );

    expect(seen).toEqual([
      "field amount=42",
      "add lines:0",
      "change lines:0.label",
      "remove lines:0",
    ]);
  });

  it("skips a handler that is already running, so a write cannot loop", async () => {
    const events = createClientScriptEventRegistry();
    let calls = 0;
    events.onFieldChange("total", () => {
      calls += 1;
      // The script writes its own field, exactly like `ferris.set_value`.
      void events.dispatchFormEvent(
        { kind: "field_changed", field: "total" },
        () => String(calls),
      );
    });

    await events.dispatchFormEvent(
      { kind: "field_changed", field: "total" },
      () => "0",
    );
    await Promise.resolve();
    expect(calls).toBe(1);
  });

  it("stops an A→B→A ping-pong even when the write is deferred", async () => {
    const events = createClientScriptEventRegistry();
    const calls: string[] = [];
    events.onFieldChange("a", () => {
      calls.push("a");
      // The write lands after this handler returned (a second command), so
      // `running` alone would not stop the round trip; the pass does.
      void Promise.resolve().then(() =>
        events.dispatchFormEvent(
          { kind: "field_changed", field: "b" },
          () => "1",
        ),
      );
    });
    events.onFieldChange("b", () => {
      calls.push("b");
      void events.dispatchFormEvent(
        { kind: "field_changed", field: "a" },
        () => "2",
      );
    });

    await events.dispatchFormEvent(
      { kind: "field_changed", field: "a" },
      () => "0",
    );
    // Let the microtasks and the pass-drain timer run.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls).toEqual(["a", "b"]);
  });

  it("still runs a second field's handler and logs a throw without stopping", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = createClientScriptEventRegistry();
    const writes: string[] = [];
    events.onFieldChange("amount", () => {
      throw new Error("boom");
    });
    events.onFieldChange("amount", () => {
      // A different field's handler still runs (the outer one threw).
      writes.push("amount");
    });
    events.onFieldChange("total", (change) => {
      writes.push(`total=${String(change.value)}`);
    });

    await events.dispatchFormEvent(
      { kind: "field_changed", field: "amount" },
      () => "1",
    );
    await events.dispatchFormEvent(
      { kind: "field_changed", field: "total" },
      () => "2",
    );
    expect(writes).toEqual(["amount", "total=2"]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});

describe("parseFieldProperties", () => {
  it("keeps the three whitelisted properties with their types", () => {
    expect(
      parseFieldProperties({ label: "Total", read_only: true, hidden: false }),
    ).toEqual({ label: "Total", read_only: true, hidden: false });
  });

  it("drops unknown keys, blank labels and wrong types", () => {
    expect(
      parseFieldProperties({
        label: "  ",
        read_only: "yes",
        hidden: 1,
        options: "Other",
        reqd: true,
      }),
    ).toEqual({});
    expect(parseFieldProperties(null)).toEqual({});
    expect(parseFieldProperties([])).toEqual({});
    expect(parseFieldProperties("label")).toEqual({});
  });
});

describe("runClientScripts", () => {
  it("is a no-op for an empty catalogue", async () => {
    const api: ClientScriptApi = {
      doc: null,
      get_value: () => "",
      set_value: () => {},
      refresh: () => {},
      refresh_field: () => {},
      set_field_property: () => {},
      call: async () => null,
      on: () => () => {},
      off: () => {},
      on_field_change: () => () => {},
      on_row_add: () => () => {},
      on_row_remove: () => () => {},
      on_row_change: () => () => {},
      abort: () => {
        throw new ClientScriptAbort("unused");
      },
      notify: () => {},
      log: () => {},
    };
    await expect(runClientScripts([], api)).resolves.toBeUndefined();
  });
});

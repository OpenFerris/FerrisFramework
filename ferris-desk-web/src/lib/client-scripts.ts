/**
 * **Client Script**: administrator-authored browser scripts served by the
 * server and run by the Desk.
 *
 * `GET /api/scripts/client/{doctype}` answers the enabled rows as
 * `{ "scripts": [{ "name", "script" }] }`. The server never executes them; it
 * only hands the source over, and this module runs each row in the browser.
 *
 * The source is wrapped in `export default async function (ferris) { … }` and
 * loaded as a **blob module** with a dynamic `import()`, not with `eval` or
 * `new Function`: the CSP allows `blob:` exactly for this, and the browser's
 * module loader keeps the script in its own scope. The object URL is revoked
 * after the import, whatever the outcome.
 *
 * A script that fails is logged and skipped. It must never take the form down
 * with it: an authoring mistake is the script's error, not the document's.
 *
 * The script body is its `onload`. `ferris.on` registers handlers for the
 * document lifecycle (`validate`, `before_save`, `after_save`, `refresh`) in a
 * pure registry; a guard handler may stop a save, but the server remains the
 * authority for every write.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { apiGet, errorText, type FetchOutcome, type FetchSuccess } from "@/lib/effects";

/** One enabled `Client Script` row, as the server publishes it. */
export interface ClientScript {
  /** Document name, used to identify the script in logs. */
  name: string;
  /** The source the Desk wraps and imports. */
  script: string;
}

export type ClientScriptLoad =
  | { ok: true; value: ClientScript[] }
  | { ok: false; message: string };

/** The document lifecycle points a Client Script may subscribe to. */
export type ClientScriptEvent = "before_save" | "validate" | "after_save" | "refresh";

/**
 * A lifecycle subscriber.
 *
 * The argument is the stored document at the moment the event fires (the save
 * response for `after_save`, the fresh read for `refresh`). The current field
 * values are still read through `ferris.get_value`, exactly like the script's
 * top-level body.
 *
 * A `false` from a guard event (`validate` or `before_save`) stops the save.
 */
export type ClientScriptHandler = (doc: JsonValue) => unknown;

/** The answer of one event dispatch: `ok: false` means a guard stopped the save. */
export interface ClientScriptEventResult {
  ok: boolean;
  /** The message an author supplied through `ferris.abort`, or `null`. */
  message: string | null;
}

/** The error `ferris.abort(message)` throws to stop a guarded save. */
export class ClientScriptAbort extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientScriptAbort";
  }
}

/**
 * The registry behind `ferris.on`/`ferris.off`.
 *
 * It is pure (no DOM, no fetch), so the ordering and the failure policy are
 * testable without a browser. Handlers run in registration order. A guard
 * event stops at the first `false` or throw; a notification event logs the
 * failure and continues, because there is nothing to block after the write.
 */
export interface ClientScriptEventRegistry {
  /** Subscribe to `event`; the returned function unsubscribes. */
  on(event: ClientScriptEvent, handler: ClientScriptHandler): () => void;
  /** Remove one handler registered for `event`. */
  off(event: ClientScriptEvent, handler: ClientScriptHandler): void;
  /** Run every handler for `event`, in order, without rejecting. */
  emit(event: ClientScriptEvent, doc: JsonValue): Promise<ClientScriptEventResult>;
  /** Drop every subscription (a new form opening starts clean). */
  clear(): void;
  /** Drop every subscription and refuse new ones (page teardown). */
  dispose(): void;
  /** How many handlers are registered across every event. */
  size(): number;
}

const GUARD_EVENTS: ReadonlySet<ClientScriptEvent> = new Set(["validate", "before_save"]);
const CLIENT_SCRIPT_EVENTS: readonly ClientScriptEvent[] = [
  "before_save",
  "validate",
  "after_save",
  "refresh",
];

export function isClientScriptEvent(value: string): value is ClientScriptEvent {
  return (CLIENT_SCRIPT_EVENTS as readonly string[]).includes(value);
}

/**
 * Run the two guard events in Frappe's order: `validate` then `before_save`.
 *
 * A `false`, a `ferris.abort(message)` or any throw stops the chain and is
 * answered as `ok: false`; the caller shows `message`, or its own fallback when
 * the author did not supply one.
 */
export async function runSaveGuards(
  events: Pick<ClientScriptEventRegistry, "emit">,
  doc: JsonValue,
): Promise<ClientScriptEventResult> {
  for (const event of ["validate", "before_save"] as const) {
    const result = await events.emit(event, doc);
    if (!result.ok) {
      return result;
    }
  }
  return { ok: true, message: null };
}

/**
 * Guard then save.
 *
 * Keeping the callback separate is what lets the pure test prove the save is
 * never attempted when `validate` returns `false`: the guard owns the decision
 * and the caller only reaches `/api/resource` through `save`.
 */
export async function guardedSave(
  events: Pick<ClientScriptEventRegistry, "emit">,
  doc: JsonValue,
  save: () => void | Promise<void>,
): Promise<ClientScriptEventResult> {
  const gate = await runSaveGuards(events, doc);
  if (!gate.ok) {
    return gate;
  }
  await save();
  return gate;
}

/** Build an empty registry; one instance lives per form opening. */
export function createClientScriptEventRegistry(): ClientScriptEventRegistry {
  const subscribers = new Map<ClientScriptEvent, ClientScriptHandler[]>();
  let disposed = false;

  const off = (event: ClientScriptEvent, handler: ClientScriptHandler): void => {
    const list = subscribers.get(event);
    if (list === undefined) {
      return;
    }
    const index = list.indexOf(handler);
    if (index !== -1) {
      list.splice(index, 1);
    }
  };

  return {
    on(event, handler) {
      if (disposed || !isClientScriptEvent(event)) {
        return () => {};
      }
      const list = subscribers.get(event) ?? [];
      list.push(handler);
      subscribers.set(event, list);
      let active = true;
      return () => {
        if (!active) {
          return;
        }
        active = false;
        off(event, handler);
      };
    },
    off,
    async emit(event, doc) {
      if (disposed || !isClientScriptEvent(event)) {
        return { ok: true, message: null };
      }
      const guard = GUARD_EVENTS.has(event);
      // Snapshot the list: a handler may subscribe or unsubscribe while running.
      for (const handler of [...(subscribers.get(event) ?? [])]) {
        try {
          const answer = await handler(doc);
          if (guard && answer === false) {
            return { ok: false, message: null };
          }
        } catch (error) {
          const message =
            error instanceof ClientScriptAbort
              ? error.message
              : error instanceof Error
                ? error.message
                : String(error);
          if (guard) {
            return { ok: false, message };
          }
          console.error(`[ferris] Client Script "${event}" handler failed: ${message}`, error);
        }
      }
      return { ok: true, message: null };
    },
    clear() {
      subscribers.clear();
    },
    dispose() {
      disposed = true;
      subscribers.clear();
    },
    size() {
      let total = 0;
      for (const list of subscribers.values()) {
        total += list.length;
      }
      return total;
    },
  };
}

/**
 * The minimal, stable API a client script receives.
 *
 * It is deliberately small: read/write a field, refresh, call a registered
 * method, subscribe to the document lifecycle, notify and log. The `doc`
 * snapshot is read-only; a script mutates the form through `set_value`, so
 * every write still goes through the core's reducer. A future WASM app may
 * replace this object with a richer one — that is why the contract is
 * documented here instead of being tied to `FormPage`.
 */
export interface ClientScriptApi {
  /** Snapshot of the stored document at the moment the scripts run. */
  readonly doc: JsonValue;
  /** A field's current text, or its checked flag when it is a `Check`. */
  get_value(field: string): string | boolean;
  /** Write a field through the form core (`SetCheck` or `SetField`). */
  set_value(field: string, value: string | number | boolean | null): void;
  /** Re-read the open document with the form's own reload. */
  refresh(): void | Promise<void>;
  /** `POST /api/method/{method}`; answers the body, or `null` on failure. */
  call(method: string, params?: Record<string, JsonValue>): Promise<JsonValue | null>;
  /** Subscribe to a lifecycle event; the returned function unsubscribes. */
  on(event: ClientScriptEvent, handler: ClientScriptHandler): () => void;
  /** Remove a handler registered for a lifecycle event. */
  off(event: ClientScriptEvent, handler: ClientScriptHandler): void;
  /** Stop a save from `validate`/`before_save`; the message is shown to the user. */
  abort(message: string): never;
  /** The Desk's toast. */
  notify(level: "info" | "success" | "warning" | "error", message: string): void;
  /** Console logging, tagged with the script name by the runner. */
  log(message: string): void;
}

/** The path of the read route; the DocType is one path segment. */
export function clientScriptsPath(doctype: string): string {
  return `/api/scripts/client/${encodeURIComponent(doctype)}`;
}

/**
 * The module source a blob import executes.
 *
 * A blank line is kept before the closing brace so a source that ends in a
 * line comment cannot comment the wrapper out.
 */
export function clientScriptModuleSource(script: string): string {
  return `export default async function(ferris) {\n${script}\n}\n`;
}

/**
 * Read `{ scripts: [...] }` defensively.
 *
 * Every entry needs a non-empty name and source. Duplicated names are kept
 * once: the server already returns unique documents, and running the same row
 * twice would double its writes.
 */
export function parseClientScripts(value: unknown): ClientScript[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  const list = (value as { scripts?: unknown }).scripts;
  if (!Array.isArray(list)) {
    return [];
  }
  const scripts: ClientScript[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const record = entry as { name?: unknown; script?: unknown };
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const script = typeof record.script === "string" ? record.script : "";
    if (name === "" || script.trim() === "" || seen.has(name)) {
      continue;
    }
    seen.add(name);
    scripts.push({ name, script });
  }
  return scripts;
}

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/**
 * Fetch the enabled scripts for one DocType.
 *
 * A failed read is reported as a message the caller may log; it is not a form
 * failure, because the document is still usable without its scripts.
 */
export async function fetchClientScripts(doctype: string): Promise<ClientScriptLoad> {
  const type = doctype.trim();
  if (type === "") {
    return { ok: true, value: [] };
  }
  const outcome = await apiGet(clientScriptsPath(type));
  if (!succeeded(outcome)) {
    return {
      ok: false,
      message: errorText(outcome, "Could not load the client scripts."),
    };
  }
  return { ok: true, value: parseClientScripts(outcome.body) };
}

/** The module shape `clientScriptModuleSource` answers. */
interface ClientScriptModule {
  default?: unknown;
}

/**
 * Run every script once, in order, against one API object.
 *
 * Each script gets a fresh blob URL, revoked in `finally`. A throw (a bad
 * import, a missing default export, the script's own rejection) is logged with
 * the row name and the next script still runs. Subscriptions a failed script
 * registered before it threw are removed, so a half-initialized handler cannot
 * block a later save.
 */
export async function runClientScripts(
  scripts: readonly ClientScript[],
  api: ClientScriptApi,
): Promise<void> {
  for (const entry of scripts) {
    let url: string | null = null;
    const registered: Array<() => void> = [];
    try {
      const blob = new Blob([clientScriptModuleSource(entry.script)], {
        type: "text/javascript",
      });
      url = URL.createObjectURL(blob);
      const module = (await import(/* @vite-ignore */ url)) as ClientScriptModule;
      if (typeof module.default !== "function") {
        throw new Error("the script does not export an async function");
      }
      const scoped: ClientScriptApi = {
        ...api,
        on: (event, handler) => {
          const unsubscribe = api.on(event, handler);
          registered.push(unsubscribe);
          return () => {
            unsubscribe();
            const index = registered.indexOf(unsubscribe);
            if (index !== -1) {
              registered.splice(index, 1);
            }
          };
        },
      };
      await (module.default as (ferris: ClientScriptApi) => Promise<void>)(scoped);
    } catch (error) {
      for (const unsubscribe of registered) {
        unsubscribe();
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[ferris] Client Script "${entry.name}" failed: ${message}`, error);
    } finally {
      if (url !== null) {
        URL.revokeObjectURL(url);
      }
    }
  }
}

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
 * pure registry; `ferris.on_field_change` and the three `on_row_*` methods
 * subscribe to the `FormEvent` facts the core emits after a command lands. A
 * guard handler may stop a save, but the server remains the authority for every
 * write.
 *
 * # Field and row events
 *
 * `ferris.on_field_change` and the three `on_row_*` methods subscribe to the
 * `FormEvent` facts the core emits after a command lands. The registry
 * (`./client-scripts/events.ts`) owns the rules: only real changes are
 * delivered, a handler runs at most once per causal pass (so a `set_value`
 * inside `on_field_change` cannot loop) and a throw is logged without taking
 * the form down.
 *
 * `refresh_field` re-reads the form core (not the server) and repaints one
 * field. `set_field_property` changes `label`, `read_only` or `hidden` in the
 * view only: the persisted metadata is untouched and the server revalidates
 * every write, so it is an affordance for an administrator-authored script, not
 * a permission.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { apiGet, errorText, type FetchOutcome, type FetchSuccess } from "@/lib/effects";

export {
  ClientScriptAbort,
  createClientScriptEventRegistry,
  guardedSave,
  isClientScriptEvent,
  parseFieldProperties,
  runSaveGuards,
} from "./client-scripts/events";
export type {
  ClientScriptEvent,
  ClientScriptEventResult,
  ClientScriptEventRegistry,
  ClientScriptHandler,
  FieldChange,
  FieldChangeHandler,
  FieldProperties,
  RowChange,
  RowChangeHandler,
} from "./client-scripts/events";
import {
  type ClientScriptEvent,
  type ClientScriptEventRegistry,
  type ClientScriptHandler,
  type FieldChangeHandler,
  type FieldProperties,
  type RowChangeHandler,
} from "./client-scripts/events";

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
  /** Re-read the open document with the form's own reload (a server read). */
  refresh(): void | Promise<void>;
  /**
   * Repaint one field from the form core, without a document read.
   *
   * It re-projects the committed value and flags for `field` only; it is the
   * cheap counterpart of `refresh()` after a script wrote a cell or a value.
   */
  refresh_field(field: string): void | Promise<void>;
  /**
   * Change `label`, `read_only` or `hidden` for `field` **in this view only**.
   *
   * Anything else is ignored (the whitelist is those three keys). The change is
   * not persisted and is not a permission: the server revalidates every write
   * with the stored metadata, so a script is an administrator's tool, never a
   * way around authorization.
   */
  set_field_property(field: string, properties: FieldProperties): void;
  /** Run `handler` when `field` took a committed value. */
  on_field_change(field: string, handler: FieldChangeHandler): () => void;
  /** Run `handler` when a row is appended to `table`. */
  on_row_add(table: string, handler: RowChangeHandler): () => void;
  /** Run `handler` when a row is removed from `table`. */
  on_row_remove(table: string, handler: RowChangeHandler): () => void;
  /** Run `handler` when one cell of `table` changed. */
  on_row_change(table: string, handler: RowChangeHandler): () => void;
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
      const track = (unsubscribe: () => void): (() => void) => {
        registered.push(unsubscribe);
        return () => {
          unsubscribe();
          const index = registered.indexOf(unsubscribe);
          if (index !== -1) {
            registered.splice(index, 1);
          }
        };
      };
      const scoped: ClientScriptApi = {
        ...api,
        on: (event, handler) => track(api.on(event, handler)),
        on_field_change: (field, handler) =>
          track(api.on_field_change(field, handler)),
        on_row_add: (table, handler) => track(api.on_row_add(table, handler)),
        on_row_remove: (table, handler) => track(api.on_row_remove(table, handler)),
        on_row_change: (table, handler) => track(api.on_row_change(table, handler)),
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

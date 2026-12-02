/**
 * The Client Script event registry: lifecycle, field and row subscriptions.
 *
 * It is pure (no DOM, no fetch, no form handle), so ordering, the guard policy
 * and the loop break are testable without a browser. `client-scripts.ts`
 * re-exports this module as part of the contract a script sees as `ferris`.
 *
 * Field and row events arrive as the `FormEvent` facts the pure core emits
 * after a command lands. Three rules keep a script from becoming a second rule
 * engine:
 *
 * 1. **No spurious events.** Writing a value the field already holds, or
 *    reordering a child row, emits nothing in the core, so a listener only runs
 *    on a real change.
 * 2. **No re-entrancy, no ping-pong.** A handler is called at most once per
 *    causal pass: one that is still running is skipped, and one that already
 *    ran is skipped until the writes it caused have drained (the next
 *    macrotask). A `set_value` inside `on_field_change` therefore cannot call
 *    that same handler again for the same field, and an A→B→A pair stops after
 *    one round. Other handlers and other fields still receive their events,
 *    which is what lets one field recalculate another.
 * 3. **A throw is logged.** A failing handler is reported with the event name
 *    and the next handler still runs; the form is never taken down.
 */

import type { FormEvent } from "@bindings/FormEvent";
import type { JsonValue } from "@bindings/serde_json/JsonValue";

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

/** What a field-change handler receives; the value is the committed one. */
export interface FieldChange {
  field: string;
  /** Text, or the checked flag when the field is a `Check`. */
  value: string | boolean;
}

/** What a child-row handler receives. `field` is set for `on_row_change`. */
export interface RowChange {
  table: string;
  /** 0-based position in the table's row array. */
  index: number;
  /** The cell that changed; only `on_row_change` carries it. */
  field?: string;
}

export type FieldChangeHandler = (change: FieldChange) => unknown;
export type RowChangeHandler = (change: RowChange) => unknown;

/**
 * The view-only properties a script may set on a field.
 *
 * This is the whole whitelist: `label`, `read_only` and `hidden`. Anything else
 * (the field's `options`, validation, `reqd`, …) belongs to persisted metadata
 * and is dropped by [`parseFieldProperties`].
 */
export interface FieldProperties {
  label?: string;
  read_only?: boolean;
  hidden?: boolean;
}

/**
 * Keep only the whitelisted properties, with the right type.
 *
 * The script is untrusted JSON from the browser's point of view, so the parser
 * decides what a value means instead of trusting the shape: an unknown key, a
 * `label` that is not a non-empty string or a flag that is not a boolean is
 * ignored. An empty answer means "nothing to apply".
 */
export function parseFieldProperties(value: unknown): FieldProperties {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const properties: FieldProperties = {};
  if (typeof record.label === "string" && record.label.trim() !== "") {
    properties.label = record.label;
  }
  if (typeof record.read_only === "boolean") {
    properties.read_only = record.read_only;
  }
  if (typeof record.hidden === "boolean") {
    properties.hidden = record.hidden;
  }
  return properties;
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
  /** Subscribe to one field's committed value change. */
  onFieldChange(field: string, handler: FieldChangeHandler): () => void;
  /** Subscribe to rows appended to `table`. */
  onRowAdd(table: string, handler: RowChangeHandler): () => void;
  /** Subscribe to rows removed from `table`. */
  onRowRemove(table: string, handler: RowChangeHandler): () => void;
  /** Subscribe to one cell change in `table`. */
  onRowChange(table: string, handler: RowChangeHandler): () => void;
  /**
   * Deliver one core event, in the order the reducer emitted it.
   *
   * `value` resolves the committed value of a top-level field from the view the
   * command just produced. A handler that is already running is skipped for the
   * duration of the pass (see the module's rules); a throw is logged and the
   * next handler still runs.
   */
  dispatchFormEvent(
    event: FormEvent,
    value: (field: string) => string | boolean,
  ): Promise<void>;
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

/**
 * The map key of one row subscription. The three row kinds never share a
 * handler list: a script that listens to `on_row_add` is not called on a cell
 * edit.
 */
function rowKey(kind: "add" | "remove" | "change", table: string): string {
  return `${kind}:${table}`;
}

/** Build an empty registry; one instance lives per form opening. */
export function createClientScriptEventRegistry(): ClientScriptEventRegistry {
  const subscribers = new Map<ClientScriptEvent, ClientScriptHandler[]>();
  const fieldSubscribers = new Map<string, FieldChangeHandler[]>();
  const rowSubscribers = new Map<string, RowChangeHandler[]>();
  /**
   * Handlers whose promise has not settled yet. A write issued from inside one
   * of them dispatches a new event before that promise resolves; skipping the
   * running handler is the loop break (rule 2 in the module docs).
   */
  const running = new Set<FieldChangeHandler | RowChangeHandler>();
  /**
   * Handlers that already ran in this causal pass. `running` alone stops a
   * synchronous re-entry; this set also stops A→B→A when the second write is
   * deferred to a microtask and the first handler has already returned. The
   * pass ends on the next macrotask, once the writes it caused have drained.
   */
  let pass: Set<FieldChangeHandler | RowChangeHandler> | null = null;
  let passTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const enterPass = (): void => {
    if (pass === null) {
      pass = new Set();
    }
    if (passTimer !== null) {
      clearTimeout(passTimer);
    }
    passTimer = setTimeout(() => {
      pass = null;
      passTimer = null;
    }, 0);
  };

  const resetPass = (): void => {
    if (passTimer !== null) {
      clearTimeout(passTimer);
      passTimer = null;
    }
    pass = null;
  };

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

  const subscribe = <H>(map: Map<string, H[]>, key: string, handler: H): (() => void) => {
    if (disposed) {
      return () => {};
    }
    const list = map.get(key) ?? [];
    list.push(handler);
    map.set(key, list);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      const current = map.get(key);
      const index = current?.indexOf(handler) ?? -1;
      if (current !== undefined && index !== -1) {
        current.splice(index, 1);
      }
    };
  };

  /**
   * Run one handler list without rejecting. `running` is checked and updated
   * synchronously, so a nested dispatch triggered by a handler's own write sees
   * the outer handler as busy even though the awaits resolve later.
   */
  const deliver = async <H extends FieldChangeHandler | RowChangeHandler>(
    handlers: readonly H[],
    payload: Parameters<H>[0],
    event: string,
  ): Promise<void> => {
    for (const handler of [...handlers]) {
      if (running.has(handler) || pass?.has(handler) === true) {
        continue;
      }
      running.add(handler);
      pass?.add(handler);
      try {
        await handler(payload as never);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[ferris] Client Script "${event}" handler failed: ${message}`, error);
      } finally {
        running.delete(handler);
      }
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
    onFieldChange(field, handler) {
      const name = field.trim();
      return name === "" ? () => {} : subscribe(fieldSubscribers, name, handler);
    },
    onRowAdd(table, handler) {
      return subscribe(rowSubscribers, rowKey("add", table), handler);
    },
    onRowRemove(table, handler) {
      return subscribe(rowSubscribers, rowKey("remove", table), handler);
    },
    onRowChange(table, handler) {
      return subscribe(rowSubscribers, rowKey("change", table), handler);
    },
    async dispatchFormEvent(event, value) {
      if (disposed) {
        return;
      }
      enterPass();
      switch (event.kind) {
        case "field_changed":
          await deliver(
            fieldSubscribers.get(event.field) ?? [],
            { field: event.field, value: value(event.field) },
            "field_changed",
          );
          break;
        case "row_added":
          await deliver(
            rowSubscribers.get(rowKey("add", event.table)) ?? [],
            { table: event.table, index: event.index },
            "row_added",
          );
          break;
        case "row_removed":
          await deliver(
            rowSubscribers.get(rowKey("remove", event.table)) ?? [],
            { table: event.table, index: event.index },
            "row_removed",
          );
          break;
        case "row_changed":
          await deliver(
            rowSubscribers.get(rowKey("change", event.table)) ?? [],
            { table: event.table, index: event.index, field: event.field },
            "row_changed",
          );
          break;
      }
    },
    clear() {
      subscribers.clear();
      fieldSubscribers.clear();
      rowSubscribers.clear();
      resetPass();
    },
    dispose() {
      disposed = true;
      subscribers.clear();
      fieldSubscribers.clear();
      rowSubscribers.clear();
      resetPass();
    },
    size() {
      let total = 0;
      for (const list of subscribers.values()) {
        total += list.length;
      }
      for (const list of fieldSubscribers.values()) {
        total += list.length;
      }
      for (const list of rowSubscribers.values()) {
        total += list.length;
      }
      return total;
    },
  };
}

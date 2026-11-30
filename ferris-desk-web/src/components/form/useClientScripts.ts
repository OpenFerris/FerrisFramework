/**
 * The Client Script loader for the form.
 *
 * `FormPage` calls [`applyClientScripts`] exactly once per opening, after
 * `form_open`, the effects and the `?field=value` prefill have settled. The
 * loader fetches the enabled rows for the DocType and runs them against a small
 * `ClientScriptApi`; a route change during the fetch (or while a script runs)
 * is observed through `isStale`, so a script never writes into the next form.
 * A script's top-level body is its `onload`; `on`/`off` register handlers on
 * the opening's registry, which the loader dispatches for `validate`,
 * `before_save`, `after_save` and `refresh`.
 *
 * The API is the stable minimum ([`ClientScriptApi`] in `lib/client-scripts.ts`):
 * `doc`, `get_value`, `set_value`, `refresh`, `call`, `on`, `off`, `abort`,
 * `notify` and `log`. Every write goes through the form core's commands, never
 * around it.
 */

import type { FormView, JsonValue } from "@/types/bridge";

import {
  apiRequest,
  errorText,
  pushToast,
  type FetchOutcome,
  type FetchSuccess,
} from "@/lib/effects";
import {
  ClientScriptAbort,
  createClientScriptEventRegistry,
  fetchClientScripts,
  runClientScripts,
  type ClientScriptApi,
  type ClientScriptEventRegistry,
} from "@/lib/client-scripts";

export interface ClientScriptHost {
  /** The open form's DocType; called after the form exists. */
  doctype: () => string;
  /** The current form view, or `null` when none is open. */
  view: () => FormView | null;
  /** The stored document snapshot the script sees as `doc`. */
  doc: () => JsonValue;
  /** `true` once the load that owns this form was replaced or unmounted. */
  isStale: () => boolean;
  sendText: (field: string, text: string) => void;
  sendCheck: (field: string, checked: boolean) => void;
  reload: () => void | Promise<void>;
  /** The opening's event registry; a standalone call gets a private one. */
  events?: ClientScriptEventRegistry;
}

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function asChecked(value: string | number | boolean | null): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  const text = (value ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text === "on";
}

function asText(value: string | number | boolean | null): string {
  if (value === null) {
    return "";
  }
  return String(value);
}

/** Build the API object one form opening's scripts share. */
export function createClientScriptApi(host: ClientScriptHost): ClientScriptApi {
  const events = host.events ?? createClientScriptEventRegistry();
  return {
    doc: host.doc(),
    on: (event, handler) => events.on(event, handler),
    off: (event, handler) => events.off(event, handler),
    abort: (message) => {
      throw new ClientScriptAbort(String(message));
    },
    get_value: (field) => {
      const state = host.view()?.fields.find((candidate) => candidate.fieldname === field);
      if (state === undefined) {
        return "";
      }
      return state.fieldtype === "Check" ? state.value.checked : state.value.text;
    },
    set_value: (field, value) => {
      if (host.isStale()) {
        return;
      }
      const state = host.view()?.fields.find((candidate) => candidate.fieldname === field);
      if (state === undefined) {
        console.warn(`[ferris] Client Script wrote an unknown field "${field}"`);
        return;
      }
      if (state.fieldtype === "Check") {
        host.sendCheck(field, asChecked(value));
        return;
      }
      host.sendText(field, asText(value));
    },
    refresh: async () => {
      if (host.isStale()) {
        return;
      }
      await host.reload();
    },
    call: async (method, params = {}) => {
      const name = method.trim();
      if (name === "" || host.isStale()) {
        return null;
      }
      const outcome = await apiRequest({
        method: "POST",
        path: `/api/method/${encodeURIComponent(name)}`,
        body: params as JsonValue,
      });
      if (!succeeded(outcome)) {
        console.error(
          `[ferris] Client Script method "${name}" failed: ${errorText(outcome)}`,
        );
        return null;
      }
      return outcome.body as JsonValue;
    },
    notify: (level, message) => {
      if (!host.isStale()) {
        pushToast(level, message);
      }
    },
    log: (message) => {
      console.log(`[ferris] ${message}`);
    },
  };
}

/**
 * Load and run the DocType's scripts once for the current form opening.
 *
 * A failed read is logged, never painted as a form error: the document is
 * usable without its scripts, and an administrator's read permission is not the
 * user's problem to solve. The same applies to a script that throws
 * (`runClientScripts` catches each one).
 */
export async function applyClientScripts(host: ClientScriptHost): Promise<void> {
  const type = host.doctype().trim();
  if (type === "" || host.isStale()) {
    return;
  }
  const loaded = await fetchClientScripts(type);
  if (host.isStale()) {
    return;
  }
  if (!loaded.ok) {
    console.error(`[ferris] Client Scripts for "${type}" were not loaded: ${loaded.message}`);
    return;
  }
  if (loaded.value.length === 0) {
    return;
  }
  await runClientScripts(loaded.value, createClientScriptApi(host));
}

/**
 * The bridge between the generated Rust DTOs and the wasm handles.
 *
 * `../bindings/` is produced by `ts-rs` from `ferris-desk-core`; nothing here
 * redefines a shape. `FormCommand`, `ListCommand` and their payloads are
 * generated too (serde's external tagging: a unit variant is `"Save"`, a struct
 * variant is `{ "SetField": { … } }`).
 *
 * The only hand-written types are the two envelopes, because the facade builds
 * them with `serde_json::json!` rather than with a `#[derive(TS)]` struct. They
 * mirror `ferris-desk-wasm/src/{form,list}.rs`:
 *
 *   form: { handle, view, effects }
 *   list: { handle, view, effects, generation, persist_key }
 */

import type { Effect } from "@bindings/Effect";
import type { FormEvent } from "@bindings/FormEvent";
import type { FormView } from "@bindings/FormView";
import type { ListView } from "@bindings/ListView";

export type { ApiRequest } from "@bindings/ApiRequest";
export type { ApiResponse } from "@bindings/ApiResponse";
export type { BulkProgress } from "@bindings/BulkProgress";
export type { Effect } from "@bindings/Effect";
export type { FieldError } from "@bindings/FieldError";
export type { FieldState } from "@bindings/FieldState";
export type { FieldValue } from "@bindings/FieldValue";
export type { FormActions } from "@bindings/FormActions";
export type { FormCommand } from "@bindings/FormCommand";
export type { FormEvent } from "@bindings/FormEvent";
export type { FormMode } from "@bindings/FormMode";
export type { FormSection } from "@bindings/FormSection";
export type { FormSectionItem } from "@bindings/FormSectionItem";
export type { FormView } from "@bindings/FormView";
export type { Intent } from "@bindings/Intent";
export type { Level } from "@bindings/Level";
export type { ListColumn } from "@bindings/ListColumn";
export type { ListCommand } from "@bindings/ListCommand";
export type { ListFilter } from "@bindings/ListFilter";
export type { ListFilterOp } from "@bindings/ListFilterOp";
export type { ListView } from "@bindings/ListView";
export type { MessageKey } from "@bindings/MessageKey";
export type { PortError } from "@bindings/PortError";
export type { RealtimeEvent } from "@bindings/RealtimeEvent";
export type { SavedViewState } from "@bindings/SavedViewState";
export type { WriteVerb } from "@bindings/WriteVerb";
export type { JsonValue } from "@bindings/serde_json/JsonValue";

/** One effect error, exactly as `ferris-desk-wasm` writes it. */
export interface DeskError {
  code: string;
  message: string;
}

export type Envelope<T> = { ok: true; value: T } | { ok: false; error: DeskError };

/** The shared part of both wasm envelopes. */
export interface DeskEnvelope<TView> {
  handle: number;
  view: TView;
  effects: Effect[];
}

/**
 * `form_open` / `form_dispatch` answer.
 *
 * `events` are the facts the reducer observed in that pass (`FormEvent`), which
 * the adapter delivers to Client Scripts after `onEnvelope` applied the view.
 * `form_view` answers the bare `FormView`, without an envelope.
 */
export type FormEnvelope = DeskEnvelope<FormView> & { events: FormEvent[] };

/** `list_open` / `list_dispatch` / `list_view` answer. */
export interface ListEnvelope extends DeskEnvelope<ListView> {
  /**
   * The token claimed by the command that produced these effects. The adapter
   * must echo it in `Loaded`/`Failed`; a stale page is dropped by the reducer.
   */
  generation: number;
  /** `ferris.view.{module}.{doctype}.{viewId}` — the persisted view's key. */
  persist_key: string;
}

/**
 * Parse one wasm envelope without trusting its shape.
 *
 * The wasm boundary always returns either the envelope or
 * `{ "error": { "code", "message" } }`; anything else is a contract failure,
 * which is reported as a parse error instead of crashing the page.
 */
export function parseEnvelope<T>(text: string): Envelope<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (failure) {
    return {
      ok: false,
      error: {
        code: "parse",
        message: `the wasm boundary returned invalid JSON: ${describe(failure)}`,
      },
    };
  }
  if (raw !== null && typeof raw === "object" && "error" in raw) {
    const error = (raw as { error?: { code?: unknown; message?: unknown } }).error;
    return {
      ok: false,
      error: {
        code: typeof error?.code === "string" ? error.code : "error",
        message: typeof error?.message === "string" ? error.message : text,
      },
    };
  }
  if (raw === null || typeof raw !== "object") {
    return {
      ok: false,
      error: { code: "parse", message: "the wasm boundary returned a non-object envelope" },
    };
  }
  return { ok: true, value: raw as T };
}

function describe(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

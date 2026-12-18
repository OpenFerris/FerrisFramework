/**
 * Loading the wasm artifacts, one per Desk feature.
 *
 * The core is compiled once per route family (`--features form`, `--features
 * list`) and `wasm-bindgen --target web` writes each pair to `../pkg/`. Vite
 * must not try to resolve those files at build time: they are produced by
 * cargo, may be absent in a fresh checkout, and the app is expected to boot
 * without them to show the build instructions. Hence the dynamic `import()`
 * with `@vite-ignore`: the URL is resolved by the browser at runtime.
 *
 * State lives behind a `u32` handle inside the wasm module. This module only
 * owns the loading and the JSON serialization; `effects.ts` owns the network.
 */

import type {
  Envelope,
  FormCommand,
  FormEnvelope,
  FormView,
  ListCommand,
  ListEnvelope,
} from "../types/bridge";
import { parseEnvelope } from "../types/bridge";

type DeskFeature = "form" | "list";

/** Exports `ferris-desk-wasm` provides under every feature. */
export interface RulesArtifact {
  /** wasm-bindgen's initializer for `--target web`. */
  default: () => Promise<unknown>;
  eval_rule: (expression: string, fieldsJson: string) => boolean;
  /**
   * The same evaluator with the document's `is_new`/`is_dirty`, so
   * `__islocal`/`__unsaved` are answered instead of failing open. Optional so
   * a stale artifact still loads; the form falls back to `eval_rule`.
   */
  eval_rule_ctx?: (
    expression: string,
    fieldsJson: string,
    isNew: boolean,
    isDirty: boolean,
  ) => boolean;
  /**
   * Same evaluator, but `undefined` when the expression cannot be parsed.
   * Optional so a stale artifact still loads; callers fall back to
   * `eval_rule` (fail-open) when it is absent.
   */
  eval_rule_strict?: (expression: string, fieldsJson: string) => boolean | undefined;
  /** [`eval_rule_strict`] with the document state. */
  eval_rule_strict_ctx?: (
    expression: string,
    fieldsJson: string,
    isNew: boolean,
    isDirty: boolean,
  ) => boolean | undefined;
  version: () => string;
}

export interface FormArtifact extends RulesArtifact {
  form_open: (
    doctype: string,
    module: string,
    metaJson: string,
    docJson: string,
    isNew: boolean,
  ) => string;
  form_dispatch: (handle: number, commandJson: string) => string;
  form_view: (handle: number) => string;
  form_close: (handle: number) => void;
}

export interface ListArtifact extends RulesArtifact {
  list_open: (
    doctype: string,
    module: string,
    viewId: string,
    metaJson: string,
    savedJson: string,
  ) => string;
  list_dispatch: (handle: number, commandJson: string) => string;
  list_view: (handle: number) => string;
  list_close: (handle: number) => void;
}

type DeskArtifact = FormArtifact | ListArtifact;

/** Why an artifact could not be loaded. Both cases render instructions. */
export interface WasmFailure {
  ok: false;
  feature: DeskFeature;
  url: string;
  /** `missing`: the module (or its `.wasm`) was not served. `init`: it broke. */
  reason: "missing" | "init";
  detail: string;
}

type WasmLoad<M> =
  | { ok: true; module: M; url: string; version: string }
  | WasmFailure;

interface RawArtifact {
  default?: unknown;
  version?: unknown;
  [name: string]: unknown;
}

/**
 * The exports each feature's artifact must provide after `default()`.
 *
 * The two build commands write to the same crate, so a stale or interrupted
 * `wasm-bindgen` can leave `pkg/desk_form.js` with only the shared rules
 * exports, or a file copied from the other feature. The module then loads and
 * initializes fine and fails on the first dispatch with an opaque wasm error.
 */
const REQUIRED_EXPORTS: Record<DeskFeature, readonly string[]> = {
  form: ["form_open", "form_dispatch", "form_view", "form_close"],
  list: ["list_open", "list_dispatch", "list_view", "list_close"],
};

/**
 * The required exports `raw` is missing, in declaration order.
 *
 * Pure (no import, no init) so `wasm.test.ts` can cover the contract: a
 * non-function property is missing just like an absent one, because the page
 * would call it.
 */
export function missingExports(
  feature: DeskFeature,
  raw: Record<string, unknown>,
): string[] {
  return REQUIRED_EXPORTS[feature].filter((name) => typeof raw[name] !== "function");
}

const cache = new Map<DeskFeature, Promise<WasmLoad<DeskArtifact>>>();

/**
 * Load (once) the artifact for one feature.
 *
 * A failure is cached too: retrying a missing file on every render would only
 * spam the console, and the UI offers an explicit reload after the build.
 */
export function loadDesk(feature: "form"): Promise<WasmLoad<FormArtifact>>;
export function loadDesk(feature: "list"): Promise<WasmLoad<ListArtifact>>;
export function loadDesk(feature: DeskFeature): Promise<WasmLoad<DeskArtifact>>;
export function loadDesk(feature: DeskFeature): Promise<WasmLoad<DeskArtifact>> {
  const cached = cache.get(feature);
  if (cached) {
    return cached;
  }
  const pending = load(feature);
  cache.set(feature, pending);
  return pending;
}

async function load(feature: DeskFeature): Promise<WasmLoad<DeskArtifact>> {
  const url = artifactUrl(feature);
  let raw: RawArtifact;
  try {
    raw = (await import(/* @vite-ignore */ url)) as RawArtifact;
  } catch (failure) {
    return {
      ok: false,
      feature,
      url,
      reason: "missing",
      detail: describe(failure),
    };
  }

  try {
    if (typeof raw.default === "function") {
      await (raw.default as () => Promise<unknown>)();
    }
  } catch (failure) {
    return { ok: false, feature, url, reason: "init", detail: describe(failure) };
  }

  if (typeof raw.version !== "function") {
    return {
      ok: false,
      feature,
      url,
      reason: "init",
      detail: "the module loaded but does not export `version`; is this the Desk artifact?",
    };
  }

  const missing = missingExports(feature, raw);
  if (missing.length > 0) {
    return {
      ok: false,
      feature,
      url,
      reason: "init",
      detail: `the ${feature} artifact does not export ${missing.join(", ")}; run sh scripts/build-wasm.sh`,
    };
  }

  const version = String((raw.version as () => string)());
  return { ok: true, module: raw as unknown as DeskArtifact, url, version };
}

/**
 * The URL the browser fetches. `/pkg/` is served by the Vite plugin in
 * development and copied into `dist/pkg/` by the build.
 */
function artifactUrl(feature: DeskFeature): string {
  const base = import.meta.env.BASE_URL || "/";
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return `${prefix}pkg/desk_${feature}.js`;
}

/** The two commands a developer has to run before the artifact exists. */
export function artifactInstructions(feature: DeskFeature): string[] {
  const wasm = `target/wasm32-unknown-unknown/release/ferris_desk_wasm.wasm`;
  return [
    `cargo build -p ferris-desk-wasm --no-default-features --features ${feature} --release --target wasm32-unknown-unknown`,
    `wasm-bindgen --target web --out-dir pkg --out-name desk_${feature} ${wasm}`,
  ];
}

/* -------------------------------------------------------------------------- */
/* Rule evaluation: one language, every surface                               */
/* -------------------------------------------------------------------------- */

/**
 * Evaluate a metadata condition against serialized `FieldState`s.
 *
 * This is the only bridge to the core's rule language: the form, the dashboard
 * settings and any future surface call it instead of walking `depends_on`
 * themselves. The policy is the core's (`ferris_desk_core::rules::evaluate`):
 * an empty expression is visible, and a missing artifact, a throw or a
 * malformed expression fails **open** so a metadata typo cannot hide a control
 * the user needs in order to save.
 */
export function evaluateRule(
  module: RulesArtifact | null,
  expression: string | null | undefined,
  fieldsJson: string,
): boolean {
  if (module === null || expression === null || expression === undefined || expression === "") {
    return true;
  }
  try {
    return module.eval_rule(expression, fieldsJson);
  } catch {
    return true;
  }
}

/**
 * Evaluate a form field condition with the document's `is_new`/`is_dirty`.
 *
 * `__islocal` (no stored row) and `__unsaved` (new or dirty) are the two facts
 * an app needs to show a field only while creating a document or only after it
 * exists. A stale artifact without `eval_rule_ctx` keeps the old behaviour
 * (those references fail open), matching the core's policy.
 */
export function evaluateFormRule(
  module: RulesArtifact | null,
  expression: string | null | undefined,
  fieldsJson: string,
  isNew: boolean,
  isDirty: boolean,
): boolean {
  if (module === null || expression === null || expression === undefined || expression === "") {
    return true;
  }
  try {
    if (typeof module.eval_rule_ctx === "function") {
      return module.eval_rule_ctx(expression, fieldsJson, isNew, isDirty);
    }
    return module.eval_rule(expression, fieldsJson);
  } catch {
    return true;
  }
}

/**
 * Like [`evaluateRule`], but `null` means the expression could not be parsed.
 *
 * A guarded form tour needs the difference: fail-open is right for visibility,
 * while a broken condition must stop the step. A stale artifact without
 * `eval_rule_strict` keeps the fail-open result.
 */
export function evaluateRuleStrict(
  module: RulesArtifact | null,
  expression: string | null | undefined,
  fieldsJson: string,
): boolean | null {
  if (module === null || expression === null || expression === undefined || expression === "") {
    return true;
  }
  try {
    if (typeof module.eval_rule_strict === "function") {
      return module.eval_rule_strict(expression, fieldsJson) ?? null;
    }
    return module.eval_rule(expression, fieldsJson);
  } catch {
    return null;
  }
}

/** [`evaluateFormRule`] with the parse failure kept apart, for a tour guard. */
export function evaluateFormRuleStrict(
  module: RulesArtifact | null,
  expression: string | null | undefined,
  fieldsJson: string,
  isNew: boolean,
  isDirty: boolean,
): boolean | null {
  if (module === null || expression === null || expression === undefined || expression === "") {
    return true;
  }
  try {
    if (typeof module.eval_rule_strict_ctx === "function") {
      return module.eval_rule_strict_ctx(expression, fieldsJson, isNew, isDirty) ?? null;
    }
    if (typeof module.eval_rule_strict === "function") {
      return module.eval_rule_strict(expression, fieldsJson) ?? null;
    }
    return module.eval_rule(expression, fieldsJson);
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Typed wrappers: pages never touch JSON strings                             */
/* -------------------------------------------------------------------------- */

export function openForm(
  module: FormArtifact,
  doctype: string,
  deskModule: string,
  metaJson: string,
  docJson: string,
  isNew: boolean,
): Envelope<FormEnvelope> {
  return parseEnvelope<FormEnvelope>(
    module.form_open(doctype, deskModule, metaJson, docJson, isNew),
  );
}

export function dispatchForm(
  module: FormArtifact,
  handle: number,
  command: FormCommand,
): Envelope<FormEnvelope> {
  return parseEnvelope<FormEnvelope>(module.form_dispatch(handle, JSON.stringify(command)));
}

/**
 * Re-read an open form's projection without dispatching a command.
 *
 * `form_view` answers the bare `FormView`, not an envelope, and a view has its
 * own `error` field (a `MessageKey` or `null`). `parseEnvelope` would mistake
 * that property for the facade's failure marker, so this wrapper recognises the
 * failure shape by its `{ code, message }` pair instead. It is a core read,
 * never a document read: the adapter uses it for `ferris.refresh_field`, which
 * must repaint one field without going back to `/api`.
 */
export function readFormView(
  module: FormArtifact,
  handle: number,
): Envelope<FormView> {
  const text = module.form_view(handle);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (failure) {
    return {
      ok: false,
      error: {
        code: "parse",
        message: `form_view returned invalid JSON: ${describe(failure)}`,
      },
    };
  }
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const failure = (raw as { error?: unknown }).error;
    if (
      failure !== null &&
      typeof failure === "object" &&
      typeof (failure as { code?: unknown }).code === "string" &&
      typeof (failure as { message?: unknown }).message === "string"
    ) {
      return {
        ok: false,
        error: {
          code: (failure as { code: string }).code,
          message: (failure as { message: string }).message,
        },
      };
    }
  }
  return { ok: true, value: raw as FormView };
}

export function openList(
  module: ListArtifact,
  doctype: string,
  deskModule: string,
  viewId: string,
  metaJson: string,
  savedJson: string,
): Envelope<ListEnvelope> {
  return parseEnvelope<ListEnvelope>(
    module.list_open(doctype, deskModule, viewId, metaJson, savedJson),
  );
}

export function dispatchList(
  module: ListArtifact,
  handle: number,
  command: ListCommand,
): Envelope<ListEnvelope> {
  return parseEnvelope<ListEnvelope>(module.list_dispatch(handle, JSON.stringify(command)));
}

function describe(failure: unknown): string {
  if (failure instanceof Error) {
    return failure.message;
  }
  return String(failure);
}

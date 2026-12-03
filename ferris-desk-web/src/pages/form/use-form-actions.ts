/**
 * The form's command and interaction controller.
 *
 * Every field edit, child metadata load, `fetch_from` read and declared action
 * goes through here, so the page only builds props. A command is dispatched
 * against the handle the lease owns right now; a route that released it makes
 * the send a no-op instead of a write into a stale form.
 *
 * `fetch_from` is the one read the core emits no intent for: a `Link` write
 * schedules a debounced document read here, and the answer is written back
 * through `SetField`/`SetCheck`. Child metadata is the same shape: read here,
 * then dispatched as `ChildMetaLoaded` so `FormView.child_metas` stays the one
 * source the grid reads.
 */

import { createMemo, createSignal, type Accessor } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { t } from "@/app/text";
import {
  apiGet,
  apiRequest,
  errorText,
  formCommand,
  pushToast,
  type FormHooks,
} from "@/lib/effects";
import { isFieldHidden, readOnlyOverride } from "@/lib/field-properties";
import { downloadJson } from "@/lib/files";
import {
  guardedSave,
  type ClientScriptEvent,
  type ClientScriptEventResult,
  type FieldProperties,
} from "@/lib/client-scripts";
import {
  actionKind,
  actionLabel,
  type DocTypeAction,
} from "@/lib/form-doctype";
import { exportPayload, isRecord, linkTarget } from "@/lib/form-layout";
import type { HandleLease } from "@/lib/handle-lease";
import { loadMeta } from "@/lib/meta-cache";
import type { FormArtifact } from "@/lib/wasm";
import type {
  FieldState,
  FieldValue,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";

export interface FormActionsDeps {
  doctype: Accessor<string>;
  moduleName: Accessor<string>;
  artifact: Accessor<FormArtifact | null>;
  view: Accessor<FormView | null>;
  doc: Accessor<JsonValue>;
  lease: HandleLease<FormArtifact>;
  /** The loader's base hooks: same credentials as every other dispatch. */
  hooks: FormHooks;
  /** `FormHooks.reload`, re-read after a declared action wrote something. */
  reload: () => void | Promise<void>;
  /** Run a Client Script lifecycle guard (`validate`, `before_save`). */
  runClientScriptEvent: (
    event: ClientScriptEvent,
    doc: JsonValue,
  ) => Promise<ClientScriptEventResult>;
  isDisposed: () => boolean;
}

export function useFormActions(deps: FormActionsDeps) {
  const navigate = useNavigate();

  const [childMeta, setChildMeta] = createSignal<Record<string, unknown | null>>({});
  const childMetaPending = new Set<string>();
  const fetchTimers = new Map<string, number>();
  /**
   * Client Script property overrides for this opening: view-only `label`,
   * `read_only` and `hidden`. They live beside the core view, never inside it:
   * `FormView` stays the document, and the server keeps the persisted metadata
   * as the only authority.
   */
  const [fieldProperties, setFieldProperties] = createSignal<
    Record<string, FieldProperties>
  >({});

  /**
   * Merge one whitelisted override onto a field of the open form.
   *
   * A later `set_field_property` call for the same field merges; a property is
   * never removed (passing `hidden: false` shows the field again). Unknown
   * fields are ignored: a script cannot invent a field the metadata does not
   * declare.
   */
  const setFieldProperty = (field: string, properties: FieldProperties): void => {
    const current = deps.view();
    if (current === null || !current.fields.some((item) => item.fieldname === field)) {
      return;
    }
    setFieldProperties((all) => ({
      ...all,
      [field]: { ...all[field], ...properties },
    }));
  };

  /* --------------------------------------------------------------- commands */

  /** Plain dispatch: no guard, no wait. The Client Script events wrap `Save`. */
  const dispatch = (command: FormCommand) => {
    const module = deps.artifact();
    const target = deps.lease.current();
    if (module === null || target === null) {
      return;
    }
    void formCommand(module, target, command, deps.hooks);
  };

  /** One save at a time: a second click waits for the first guard to answer. */
  let savePending = false;

  /**
   * Save through the browser-side lifecycle.
   *
   * `validate` and `before_save` run before the reducer is asked to write; a
   * `false`, a `ferris.abort(message)` or any throw stops here and only the
   * toast is raised. The server still authorizes and validates every write: the
   * guard is an early answer, never a replacement for the authority.
   */
  const save = async (): Promise<void> => {
    if (savePending) {
      return;
    }
    savePending = true;
    try {
      const gate = await guardedSave(
        { emit: (event, doc) => deps.runClientScriptEvent(event, doc) },
        deps.doc(),
        () => {
          if (deps.isDisposed()) {
            return;
          }
          const module = deps.artifact();
          const target = deps.lease.current();
          if (module === null || target === null) {
            return;
          }
          return formCommand(module, target, "Save", deps.hooks);
        },
      );
      if (!gate.ok && !deps.isDisposed()) {
        pushToast("error", gate.message ?? t("components.form.write.error.save"));
      }
    } finally {
      savePending = false;
    }
  };

  const send = (command: FormCommand) => {
    if (command === "Save") {
      void save();
      return;
    }
    dispatch(command);
  };

  const sendText = (fieldname: string, text: string) => {
    send({
      SetField: {
        field: fieldname,
        value: { text, checked: false },
      },
    });
    scheduleFetchFrom(fieldname, text);
  };

  const sendCheck = (fieldname: string, checked: boolean) => {
    send({ SetCheck: { field: fieldname, checked } });
  };

  const sendValue = (fieldname: string, value: FieldValue) => {
    send({ SetField: { field: fieldname, value } });
  };

  /* -------------------------------------------------------------- fetch_from */

  const scheduleFetchFrom = (sourceName: string, value: string) => {
    const current = deps.view();
    if (current === null || value.trim() === "") {
      return;
    }
    const hasTargets = current.fields.some(
      (field) => field.fetch_from !== null && field.fetch_from.startsWith(`${sourceName}.`),
    );
    if (!hasTargets) {
      return;
    }
    const previous = fetchTimers.get(sourceName);
    if (previous !== undefined) {
      window.clearTimeout(previous);
    }
    const timer = window.setTimeout(() => {
      fetchTimers.delete(sourceName);
      void applyFetchFrom(sourceName, value);
    }, 350);
    fetchTimers.set(sourceName, timer);
  };

  const applyFetchFrom = async (sourceName: string, value: string) => {
    if (deps.isDisposed()) {
      return;
    }
    const current = deps.view();
    if (current === null) {
      return;
    }
    const source = current.fields.find((field) => field.fieldname === sourceName);
    if (source === undefined) {
      return;
    }
    const targetDoctype = linkTarget(source, current.fields);
    if (targetDoctype === "" || value.trim() === "") {
      return;
    }
    const outcome = await apiGet(
      `/api/resource/${encodeURIComponent(targetDoctype)}/${encodeURIComponent(value)}`,
    );
    // A failed read leaves the target untouched, exactly like the Leptos
    // `install_fetch_from` effect: a typo must not blank a field the user
    // already filled in.
    if (!isOk(outcome) || !outcome.ok || !isRecord(outcome.body)) {
      return;
    }
    if (deps.isDisposed()) {
      return;
    }
    const linked = outcome.body;
    const latest = deps.view();
    if (latest === null) {
      return;
    }
    // The user may have kept typing while the read was in flight. The debounce
    // scheduled a newer fetch for the newer value; this stale answer must not
    // overwrite it.
    if (latest.fields.find((field) => field.fieldname === sourceName)?.value.text !== value) {
      return;
    }
    for (const field of latest.fields) {
      const spec = field.fetch_from;
      if (spec === null) {
        continue;
      }
      const [from, target] = spec.split(".");
      if (from !== sourceName || target === undefined || target === "") {
        continue;
      }
      if (field.fetch_if_empty && field.value.text.trim() !== "") {
        continue;
      }
      const raw = linked[target];
      if (raw === undefined || raw === null) {
        continue;
      }
      if (field.fieldtype === "Check") {
        sendCheck(field.fieldname, raw === true || raw === 1 || raw === "1" || raw === "true");
        continue;
      }
      const text =
        typeof raw === "string"
          ? raw
          : typeof raw === "number" || typeof raw === "boolean"
            ? String(raw)
            : JSON.stringify(raw);
      sendValue(field.fieldname, { text, checked: field.value.checked });
    }
  };

  /* ------------------------------------------------------------- child meta */

  /**
   * Ask the core to remember a child DocType's metadata.
   *
   * The read still happens here (the core never performs I/O), but the answer
   * is dispatched as `ChildMetaLoaded` and `FormView.child_metas` becomes the
   * only source the grid reads. The local cache is a fallback for the frame
   * between the answer and the next view, not a second source of truth.
   */
  const ensureChildMeta = (fieldname: string, childDoctype: string) => {
    const type = childDoctype.trim();
    const field = fieldname.trim();
    if (type === "" || field === "") {
      return;
    }
    const current = deps.view();
    if (
      (current !== null && current.child_metas[field] !== undefined) ||
      childMetaPending.has(field)
    ) {
      return;
    }
    childMetaPending.add(field);
    void (async () => {
      const body = await loadMeta(type);
      childMetaPending.delete(field);
      if (body !== null) {
        setChildMeta((cached) => ({ ...cached, [type]: body }));
        send({ ChildMetaLoaded: { field, meta: body as JsonValue } });
      } else {
        // Cache the failure so a broken child DocType is not requested on
        // every render.
        setChildMeta((cached) => ({ ...cached, [type]: null }));
      }
    })();
  };

  /* ----------------------------------------------------------------- rules */

  const fieldsJson = createMemo(() => JSON.stringify(deps.view()?.fields ?? []));

  const evalRule = (expression: string | null | undefined): boolean => {
    const module = deps.artifact();
    if (module === null || expression === null || expression === undefined || expression === "") {
      return true;
    }
    try {
      return module.eval_rule(expression, fieldsJson());
    } catch {
      return true;
    }
  };

  /**
   * The same evaluator with the parse failure kept apart: `null` means the
   * expression could not be understood. A guarded form tour uses this so a
   * typo blocks the step instead of silently advancing (unlike visibility,
   * where fail-open is the right policy).
   */
  const evalRuleChecked = (expression: string | null | undefined): boolean | null => {
    const module = deps.artifact();
    if (module === null || expression === null || expression === undefined || expression === "") {
      return true;
    }
    try {
      if (typeof module.eval_rule_strict === "function") {
        return module.eval_rule_strict(expression, fieldsJson()) ?? null;
      }
      return module.eval_rule(expression, fieldsJson());
    } catch {
      return null;
    }
  };

  const isVisible = (field: FieldState) => {
    if (isFieldHidden(fieldProperties(), field.fieldname)) {
      return false;
    }
    return evalRule(field.depends_on);
  };
  const isReadOnly = (field: FieldState) => {
    const override = readOnlyOverride(fieldProperties(), field.fieldname);
    if (override !== undefined) {
      return override;
    }
    return (
      field.read_only ||
      (field.read_only_depends_on !== null && evalRule(field.read_only_depends_on))
    );
  };
  const isRequired = (field: FieldState) =>
    field.reqd || (field.mandatory_depends_on !== null && evalRule(field.mandatory_depends_on));

  /* ------------------------------------------------------------ interactions */

  const invokeMethod = async (method: string, label: string) => {
    const current = deps.view();
    if (method === "" || current === null || current.name === "" || current.is_new) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/method/${encodeURIComponent(method)}`,
      body: {
        doctype: current.doctype,
        name: current.name,
        doc: deps.doc(),
      },
    });
    if (!isOk(outcome) || !outcome.ok) {
      pushToast(
        "error",
        t("components.form.action.failed", [
          ["label", label],
          ["message", errorText(outcome)],
        ]),
      );
      return;
    }
    pushToast("success", t("components.form.action.ran", [["label", label]]));
    await deps.reload();
  };

  /**
   * Run one declared `DocType Action` from the "⋯" menu.
   *
   * Mirrors `topbar/form_top_bar.rs::run_declared_action`: a route navigates, a
   * widget opens its app world, and a method posts to `/api/method/{name}` with
   * `{}` (the top-bar action has no document in its kwargs, so it must not
   * assume one). A method never reloads: it may only read, and reloading would
   * throw away unsaved field edits.
   */
  const runDeclaredAction = async (action: DocTypeAction) => {
    const kind = actionKind(action);
    if (kind === null) {
      return;
    }
    if (kind.kind === "route") {
      if (/^https?:\/\//i.test(kind.href)) {
        window.location.assign(kind.href);
      } else {
        void navigate(kind.href);
      }
      return;
    }
    if (kind.kind === "widget") {
      const app = kind.app !== null && kind.app !== "" ? kind.app : deps.moduleName();
      void navigate(
        `/plugins/${encodeURIComponent(app)}/widget/${encodeURIComponent(kind.widget)}`,
      );
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/method/${encodeURIComponent(kind.name)}`,
      body: {},
    });
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      pushToast(
        "error",
        t("components.form.action.failed", [
          ["label", actionLabel(action)],
          ["message", errorText(outcome)],
        ]),
      );
      return;
    }
    pushToast(
      "success",
      t("components.form.action.ran", [["label", actionLabel(action)]]),
    );
  };

  const doExport = () => {
    const current = deps.view();
    if (current === null) {
      return;
    }
    const stem = `${current.doctype}-${current.name === "" ? "new" : current.name}`.replace(
      /[\\/:*?"<>|]/g,
      "-",
    );
    const filename = `${stem}.json`;
    downloadJson(filename, exportPayload(current.fields));
    pushToast("success", t("components.form.menu.exported", [["file", filename]]));
  };

  const doCopy = async () => {
    const text = JSON.stringify(deps.doc(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      pushToast("success", t("components.form.menu.json_copied"));
    } catch {
      pushToast("error", t("components.form.menu.clipboard_unavailable"));
    }
  };

  const goToNeighbor = (target: string | null) => {
    if (target === null || target === "") {
      return;
    }
    void navigate(
      `/desk/${encodeURIComponent(deps.moduleName())}/${encodeURIComponent(deps.doctype())}/${encodeURIComponent(target)}`,
    );
  };

  /* --------------------------------------------------------------- lifecycle */

  /** Drop the per-opening caches; called before a new load reads anything. */
  const resetForLoad = (): void => {
    setChildMeta({});
    setFieldProperties({});
    childMetaPending.clear();
  };

  const dispose = (): void => {
    for (const timer of fetchTimers.values()) {
      window.clearTimeout(timer);
    }
  };

  return {
    send,
    sendText,
    sendCheck,
    sendValue,
    ensureChildMeta,
    childMeta,
    fieldProperties,
    setFieldProperty,
    isVisible,
    isReadOnly,
    isRequired,
    evalRuleChecked,
    invokeMethod,
    runDeclaredAction,
    doExport,
    doCopy,
    goToNeighbor,
    resetForLoad,
    dispose,
  };
}

function isOk(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

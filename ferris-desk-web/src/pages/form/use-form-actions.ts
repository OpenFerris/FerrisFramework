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
import { useViewTransitionNavigate } from "@/app/view-transition";

import { useSession } from "@/app/session";
import { useCustomPermissions } from "@/lib/custom-permissions";
import { documentVersion } from "@/lib/action-model";
import { t } from "@/app/text";
import { useActionRunner } from "@/lib/action-runner";
import {
  actionFactsFields,
  type ActionFacts,
  type ActionSurface,
} from "@/lib/action-model";
import {
  apiGet,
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
import { visibleActions, type DeclaredAction } from "@/lib/form-doctype";
import { exportPayload, isRecord, linkTarget } from "@/lib/form-layout";
import type { HandleLease } from "@/lib/handle-lease";
import { loadMeta } from "@/lib/meta-cache";
import {
  evaluateFormRule,
  evaluateFormRuleStrict,
  evaluateRule,
  type FormArtifact,
} from "@/lib/wasm";
import type {
  FieldState,
  FieldValue,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";
import type { WorkflowTransitionView } from "@bindings/WorkflowTransitionView";

export interface FormActionsDeps {
  doctype: Accessor<string>;
  moduleName: Accessor<string>;
  artifact: Accessor<FormArtifact | null>;
  view: Accessor<FormView | null>;
  doc: Accessor<JsonValue>;
  /** `DynMeta`, the source of the declared `DocType Action` rows. */
  metaState: Accessor<unknown>;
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
  const navigate = useViewTransitionNavigate();
  const session = useSession();
  const runner = useActionRunner();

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

  const fieldsJson = createMemo(() => {
    const view = deps.view();
    const base = view?.fields ?? [];
    const synthetic: FieldState[] = [];
    const state = view?.workflow?.state ?? view?.workflow_state ?? null;
    if (state !== null && state !== "") {
      synthetic.push(
        syntheticField("workflow_state", "Data", { text: state, checked: false }),
      );
    }
    if (view?.workflow !== null && view?.workflow !== undefined) {
      for (const cap of view.workflow.capabilities) {
        synthetic.push(
          syntheticField(`__cap_${cap}`, "Check", { text: "1", checked: true }),
        );
      }
    }
    return JSON.stringify([...base, ...synthetic]);
  });

  /* -------------------------------------------------------------- actions */

  /**
   * The synthetic facts a declared action's rules may name.
   *
   * The form has no `can_write`/`can_create` permission probe of its own; the
   * core's `FormActions` is the closest signal it carries, so `canWrite` and
   * `canCreate` follow `can_save`. The server still authorizes the call and a
   * hidden control is only an affordance.
   */
  const customPermissions = useCustomPermissions(() => deps.view()?.doctype);

  const actionFacts = (): ActionFacts => {
    const view = deps.view();
    const user = session.user();
    return {
      roles: user === null ? "" : user.roles.join(","),
      customPermissions: customPermissions(),
      canWrite: view?.actions.can_save ?? false,
      canCreate: view?.actions.can_save ?? false,
      canDelete: view?.actions.can_delete ?? false,
      canSubmit: view?.actions.can_submit ?? false,
      canCancel: view?.actions.can_cancel ?? false,
      canAmend: view?.actions.can_amend ?? false,
      isNew: view?.is_new ?? true,
      isDirty: view?.dirty ?? false,
      selectionCount: 0,
      page: "form",
      user: user?.id,
      doc: (deps.doc() ?? {}) as Record<string, unknown>,
    };
  };

  /** The document's fields plus the synthetic facts, in the core's shape. */
  const actionFieldsJson = createMemo(() =>
    JSON.stringify([...actionFactsFields(actionFacts()), ...(deps.view()?.fields ?? [])]),
  );

  /**
   * The form's surface for the shared action runner.
   *
   * Everything the runner may need is here: the document, the identity-backed
   * facts, the core's rule engine and the one real refresh. A form lists no
   * collection, so `selection` is empty and `onRefreshList` is omitted.
   */
  const surface = (kind: ActionSurface["kind"] = "form"): ActionSurface => {
    const view = deps.view();
    const facts = actionFacts();
    return {
      kind,
      doctype: view?.doctype ?? deps.doctype(),
      name: view?.name ?? "",
      doc: facts.doc,
      selection: [],
      expectedVersion: documentVersion(facts.doc),
      facts,
      evaluate: (expression) => evaluateRule(deps.artifact(), expression, actionFieldsJson()),
      onRefreshDocument: () => deps.reload(),
      navigate: (href) => void navigate(href),
    };
  };

  /** The declared actions the form's metadata offers, hidden rows excluded. */
  const declaredActions = createMemo<DeclaredAction[]>(() => visibleActions(deps.metaState()));

  /**
   * Whether a `Button` field names an action this form may run right now.
   *
   * The surface is `button`, not `form`: `placement = Button` is only legal in
   * that slot, and the runner rejects a button row on a form surface.
   */
  const canRunAction = (name: string): boolean => {
    const action = declaredActions().find((candidate) => candidate.name === name);
    return action !== undefined && runner.available(action, surface("button"));
  };

  /**
   * Run one declared action from a `Button` field.
   *
   * The field names a `DocType Action` row; the form resolves it against the
   * metadata, checks availability and hands it to the runner, which owns
   * confirm/params/result/refresh.
   */
  const runAction = (name: string): void => {
    const action = declaredActions().find((candidate) => candidate.name === name);
    if (action === undefined) {
      return;
    }
    const current = surface("button");
    if (!runner.available(action, current)) {
      return;
    }
    void runner.run(action, current);
  };

  /**
   * Run one declared `DocType Action` from the "⋯" menu or the sidebar.
   *
   * The row is resolved server-side by the runner; the client never posts a
   * method name. A route navigates, a widget opens its app world, and a server
   * action applies its own confirm/params/refresh/result policy.
   */
  const runDeclaredAction = (action: DeclaredAction) => {
    void runner.run(action, surface());
  };

  const evalRule = (expression: string | null | undefined): boolean => {
    const view = deps.view();
    return evaluateFormRule(
      deps.artifact(),
      expression,
      fieldsJson(),
      view?.is_new ?? true,
      view?.dirty ?? false,
    );
  };

  /**
   * The same evaluator with the parse failure kept apart: `null` means the
   * expression could not be understood. A guarded form tour uses this so a
   * typo blocks the step instead of silently advancing (unlike visibility,
   * where fail-open is the right policy).
   */
  const evalRuleChecked = (expression: string | null | undefined): boolean | null => {
    const view = deps.view();
    return evaluateFormRuleStrict(
      deps.artifact(),
      expression,
      fieldsJson(),
      view?.is_new ?? true,
      view?.dirty ?? false,
    );
  };

  const canRunWorkflowTransition = (transition: WorkflowTransitionView): boolean => {
    const user = session.user();
    const roles = user?.roles ?? [];
    if (transition.allowed_roles.length > 0) {
      if (!transition.allowed_roles.some((role) => roles.includes(role))) {
        return false;
      }
    }
    if (transition.condition !== null && transition.condition.trim() !== "") {
      const result = evalRuleChecked(transition.condition);
      return result === true;
    }
    return true;
  };

  const isVisible = (field: FieldState) => {
    if (isFieldHidden(fieldProperties(), field.fieldname)) {
      return false;
    }
    return evalRule(field.depends_on);
  };
  const isReadOnly = (field: FieldState) => {
    const m = deps.metaState();
    const fs = (m && typeof m === "object" && !Array.isArray(m) && Array.isArray((m as Record<string,unknown>)["fields"])) ? (m as Record<string,unknown>)["fields"] as unknown[] : [];
    const f = fs.find((x) => (x as Record<string,unknown>)["fieldname"] === field.fieldname) as Record<string,unknown> | undefined;
    const override = readOnlyOverride(fieldProperties(), field.fieldname);
    if (override !== undefined) {
      return override;
    }
    // The wasm core does not always carry read_only through from the server
    // meta, so also check the raw metadata we loaded.
    const rawMeta = deps.metaState();
    const rawFields =
      rawMeta !== null &&
      typeof rawMeta === "object" &&
      !Array.isArray(rawMeta) &&
      Array.isArray((rawMeta as Record<string, unknown>)["fields"])
        ? ((rawMeta as Record<string, unknown>)["fields"] as unknown[])
        : [];
    const rawField = rawFields.find(
      (f) => (f as Record<string, unknown>)["fieldname"] === field.fieldname,
    ) as Record<string, unknown> | undefined;
    const metaReadOnly = rawField?.["read_only"] === true;
    const view = deps.view();
    const workflowReadOnly =
      view?.workflow !== null &&
      view?.workflow !== undefined &&
      !view.workflow.capabilities.includes("write") &&
      !(field.allow_on_submit && view.docstatus === 1);
    return (
      field.read_only ||
      metaReadOnly ||
      workflowReadOnly ||
      (field.read_only_depends_on !== null && evalRule(field.read_only_depends_on))
    );
  };
  const isRequired = (field: FieldState) =>
    field.reqd || (field.mandatory_depends_on !== null && evalRule(field.mandatory_depends_on));

  /* ------------------------------------------------------------ interactions */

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
    canRunWorkflowTransition,
    evalRuleChecked,
    runner,
    surface,
    canRunAction,
    runAction,
    runDeclaredAction,
    doExport,
    doCopy,
    goToNeighbor,
    resetForLoad,
    dispose,
  };
}

function syntheticField(
  fieldname: string,
  fieldtype: string,
  value: FieldValue,
): FieldState {
  return {
    fieldname,
    label: fieldname,
    fieldtype,
    options: null,
    link_filters: null,
    reqd: false,
    read_only: false,
    placeholder: null,
    description: null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    value,
    error: null,
    defaulted: false,
  };
}

function isOk(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/**
 * The form's loading controller: artifact, metadata, document and the core
 * handle, plus the two reload paths (`refreshDoc` after a save and
 * `refreshMeta` after a layout write).
 *
 * It owns the wasm lease and the credentials the core needs (`FormHooks`), so
 * the page never dispatches a command against a handle it no longer owns. The
 * actual field commands live in `use-form-actions`; this module only opens,
 * adopts and releases the form, and writes `FormView` on every envelope.
 *
 * A `load()` generation is observed through `loadToken`: a slower earlier read
 * must never paint over a newer route, and a handle opened for a lost
 * generation is released instead of adopted.
 */

import { createSignal, type Accessor } from "solid-js";
import { useViewTransitionNavigate } from "@/app/view-transition";

import { readTitleField } from "@/components/form/form-helpers";
import { applyClientScripts } from "@/components/form/useClientScripts";
import { t } from "@/app/text";
import {
  apiGet,
  errorText,
  formCommand,
  pushToast,
  runFormEffects,
  type FormHooks,
} from "@/lib/effects";
import {
  createClientScriptEventRegistry,
  type ClientScriptEvent,
  type ClientScriptEventResult,
  type FieldProperties,
} from "@/lib/client-scripts";
import { forgetForm, formCacheKey, peekForm, rememberForm } from "@/lib/form-cache";
import { createHandleLease } from "@/lib/handle-lease";
import { readPrefill, shouldPrefill } from "@/lib/form-query";
import { isSingle } from "@/lib/meta";
import { invalidateMeta, loadMeta } from "@/lib/meta-cache";
import { minimumElapsed } from "@/lib/loading";
import { invalidateDoc, loadDoc } from "@/lib/doc-cache";
import { translate } from "@/lib/translate";
import {
  loadDesk,
  openForm,
  readFormView,
  type FormArtifact,
  type WasmFailure,
} from "@/lib/wasm";
import type {
  FieldState,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";

/** The Client Script writes the loader performs once the form exists. */
export interface FormScriptPorts {
  sendText: (field: string, text: string) => void;
  sendCheck: (field: string, checked: boolean) => void;
  setFieldProperty: (field: string, properties: FieldProperties) => void;
}

/** The committed value of a field, as the script event payload carries it. */
function fieldValue(
  fields: readonly FieldState[],
  field: string,
): string | boolean {
  const state = fields.find((candidate) => candidate.fieldname === field);
  if (state === undefined) {
    return "";
  }
  return state.fieldtype === "Check" ? state.value.checked : state.value.text;
}

export interface FormLoaderDeps {
  moduleName: Accessor<string>;
  doctype: Accessor<string>;
  documentName: Accessor<string>;
  isNew: Accessor<boolean>;
  isLayout: Accessor<boolean>;
  /** The route's query, read when a `new` document is prefilled. */
  search: Record<string, string | string[] | undefined>;
  /** Reset the per-opening UI state before a new load reads anything. */
  onLoadStart: () => void;
  /** A command-driven navigation must step past the unsaved-changes guard. */
  bypassGuard: () => void;
}

export function useFormLoader(deps: FormLoaderDeps) {
  const navigate = useViewTransitionNavigate();

  const [artifact, setArtifact] = createSignal<FormArtifact | null>(null);
  const [view, setView] = createSignal<FormView | null>(null);
  const [doc, setDoc] = createSignal<JsonValue>(null);
  const [metaState, setMetaState] = createSignal<unknown>(null);
  const [titleField, setTitleField] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [activeTab, setActiveTab] = createSignal<string | null>(null);

  const lease = createHandleLease<FormArtifact>((module, opened) => {
    module.form_close(opened);
  });
  let metaValue: unknown = null;
  let disposed = false;
  /**
   * Handlers registered by the open form's Client Scripts. A new opening gets
   * a fresh registry: disposed ones ignore late registrations from a script
   * whose load already lost the race.
   */
  let scriptEvents = createClientScriptEventRegistry();
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;
  /**
   * The route values `load` captured synchronously. `useParams`/the workspace
   * context can only be read under a reactive root, so no callback may call
   * those accessors after an await; it reads these instead.
   */
  let currentType = "";
  let currentName = "";
  let currentIsNew = true;
  let currentIsLayout = false;
  /** The form-cache entry this opening paints, or `null` for a layout editor. */
  let currentCacheKey: string | null = null;

  const close = () => {
    lease.releaseCurrent();
  };

  const fetchDocument = async () => {
    if (currentIsLayout) {
      return null;
    }
    if (isSingle(metaValue) || !currentIsNew) {
      const single = isSingle(metaValue);
      const name = single ? "" : currentName;
      const body = await loadDoc(currentType, name, single);
      if (body === null) {
        return null;
      }
      return { ok: true as const, status: 200, body };
    }
    return null;
  };

  const isOk = (outcome: Awaited<ReturnType<typeof apiGet>>): boolean =>
    outcome.ok && outcome.status >= 200 && outcome.status < 300;

  async function refreshDoc(): Promise<void> {
    // A Single has no `:name` segment but still has a stored document; only a
    // genuinely empty (not-yet-created) record has nothing to read.
    if (currentIsLayout || (currentIsNew && !isSingle(metaValue))) {
      setDoc(null);
      return;
    }
    const outcome = await fetchDocument();
    if (!disposed && outcome !== null && isOk(outcome) && outcome.ok) {
      const body = outcome.body as JsonValue;
      setDoc(body);
      // A Client Script's `refresh` sees the same document the form now shows.
      await scriptEvents.emit("refresh", body);
      const current = view();
      if (current !== null && currentCacheKey !== null) {
        rememberForm(currentCacheKey, {
          view: current,
          doc: body,
          metaState: metaValue,
          titleField: readTitleField(metaValue),
          activeTab: activeTab(),
        });
      }
    }
  }

  /**
   * Repaint one field from the form core (`ferris.refresh_field`).
   *
   * `form_view` is a pure projection read: no `/api` request and no full
   * document reload. Only the named field's entry is replaced in the view
   * signal, so Solid repaints that field and leaves the rest of the form as it
   * was.
   */
  const refreshField = async (field: string): Promise<void> => {
    const module = artifact();
    const target = lease.current();
    if (disposed || module === null || target === null) {
      return;
    }
    const read = readFormView(module, target);
    if (!read.ok) {
      return;
    }
    const current = view();
    const fresh = read.value.fields.find(
      (candidate) => candidate.fieldname === field,
    );
    if (current === null || fresh === undefined) {
      return;
    }
    setView({
      ...current,
      fields: current.fields.map((candidate) =>
        candidate.fieldname === field ? fresh : candidate,
      ),
    });
  };

  /** Re-read the metadata into the live handle (layout writes). */
  async function refreshMeta(): Promise<void> {
    const module = artifact();
    const target = lease.current();
    if (module === null || target === null) {
      return;
    }
    invalidateMeta(currentType);
    const body = await loadMeta(currentType);
    // The metadata read is an await: the route may have moved on and released
    // this handle. Never dispatch into a form the page no longer owns.
    if (disposed || lease.current() !== target) {
      return;
    }
    if (body === null) {
      pushToast(
        "error",
        t("components.form.write.error.reload_meta", [["doctype", currentType]]),
      );
      return;
    }
    metaValue = body;
    setMetaState(body);
    setTitleField(readTitleField(body));
    await formCommand(
      module,
      target,
      { Loaded: { meta: metaValue, doc: null, is_new: false } },
      hooks,
    );
  }

  const hooks: FormHooks = {
    translate,
    navigate: (to, replace) => {
      deps.bypassGuard();
      void navigate(to, { replace });
    },
    notify: pushToast,
    meta: () => metaValue,
    isNew: () => currentIsNew,
    reload: async () => {
      if (currentIsLayout) {
        await refreshMeta();
        return;
      }
      // A Reload is a read of the user's next state, never the 30 s snapshot
      // that was cached before the write. Without this, a workflow transition
      // re-read a draft and the badge/tabs stayed stale until a full page load.
      invalidateDoc(currentType);
      const module = artifact();
      const target = lease.current();
      if (module === null || target === null) {
        return;
      }
      if (currentIsNew && !isSingle(metaValue)) {
        // A new document has nothing to fetch; re-reading the metadata is what
        // resets the form to its declared defaults.
        await formCommand(
          module,
          target,
          { Loaded: { meta: metaValue, doc: null, is_new: true } },
          hooks,
        );
        return;
      }
      const outcome = await fetchDocument();
      if (outcome === null) {
        return;
      }
      // A route change may have opened a newer form while the read was in
      // flight; its handle must not receive this generation's answer.
      if (disposed || lease.current() !== target) {
        return;
      }
      if (!isOk(outcome) || !outcome.ok) {
        pushToast("error", errorText(outcome, t("components.form.write.error.reload")));
        return;
      }
      await formCommand(
        module,
        target,
        { Loaded: { meta: metaValue, doc: outcome.body as JsonValue, is_new: false } },
        hooks,
      );
      await refreshDoc();
    },
    onEnvelope: (envelope) => {
      if (disposed) {
        return;
      }
      setView(envelope.view);
    },
    onEvents: async (events, current) => {
      if (disposed) {
        return;
      }
      for (const event of events) {
        // The registry reads the committed value from the view this command
        // produced. A handler that writes dispatches a new command; its own
        // events arrive with that command's view.
        await scriptEvents.dispatchFormEvent(event, (field) =>
          fieldValue(current.fields, field),
        );
      }
    },
    onWrite: async (result) => {
      // Every successful write moves the stored document under the cache. Drop
      // the opening's entry before a save/submit/cancel reload or the next
      // `refreshDoc` can answer with the pre-write snapshot.
      if (result.ok) {
        invalidateDoc(currentType);
        if (currentCacheKey !== null) {
          forgetForm(currentCacheKey);
        }
      }
      // Only a successful Save runs `after_save`; submit/cancel/delete keep
      // their server-side lifecycle and the other events are the script's own.
      if (disposed || !result.ok || result.verb !== "save" || result.doc === null) {
        return;
      }
      await scriptEvents.emit("after_save", result.doc);
    },
  };

  const load = async (ports: FormScriptPorts) => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const startedAt = Date.now();
    const type = deps.doctype();
    const name = deps.documentName();
    const module = deps.moduleName();
    const isNew = deps.isNew();
    const isLayout = deps.isLayout();
    currentType = type;
    currentName = name;
    currentIsNew = isNew;
    currentIsLayout = isLayout;
    if (type === "") {
      setFailure(t("components.form.load.no_doctype"));
      return;
    }

    // Every opening owns its handlers. The old registry is disposed before the
    // first await, so a slow script from the previous route cannot register
    // into the new form.
    scriptEvents.dispose();
    const events = createClientScriptEventRegistry();
    scriptEvents = events;

    close();
    setFailure(null);
    setMissing(null);
    deps.onLoadStart();
    const cacheKey = formCacheKey(type, name, isNew);
    const cached = peekForm(cacheKey);
    const fresh = cached !== null;
    currentCacheKey = cacheKey;
    if (fresh && cached !== null) {
      // Paint the last opening while the fresh metadata/document and the new
      // handle below replace it. The document read is still the authority.
      metaValue = cached.metaState;
      setMetaState(cached.metaState);
      setTitleField(cached.titleField);
      setDoc(cached.doc);
      setView(cached.view);
      setActiveTab(cached.activeTab);
    } else {
      setView(null);
      setActiveTab(null);
      setTitleField(null);
      metaValue = null;
      setMetaState(null);
      setDoc(null);
    }

    const loaded = await loadDesk("form");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    setArtifact(loaded.module);

    const metaBody = await loadMeta(type);
    if (stale()) {
      return;
    }
    if (metaBody === null) {
      setFailure(
        t("components.form.load.meta_failed", [["doctype", type]]),
      );
      return;
    }
    metaValue = metaBody;
    setMetaState(metaBody);
    setTitleField(readTitleField(metaBody));

    const document = await fetchDocument();
    if (stale()) {
      return;
    }
    if (document !== null && (!isOk(document) || !document.ok)) {
      setFailure(
        errorText(
          document,
          t("components.form.load.document_failed", [
            ["doctype", type],
            ["name", name],
          ]),
        ),
      );
      return;
    }

    const documentBody = document !== null && document.ok ? document.body : null;
    setDoc(documentBody as JsonValue);

    const envelope = openForm(
      loaded.module,
      type,
      module,
      JSON.stringify(metaValue),
      documentBody === null ? "" : JSON.stringify(documentBody),
      isNew && !isSingle(metaValue),
    );
    if (!envelope.ok) {
      setFailure(
        t("components.form.load.form_failed", [
          ["code", String(envelope.error.code)],
          ["message", envelope.error.message],
        ]),
      );
      return;
    }

    const opened = envelope.value.handle;
    // A newer `load()` (or unmount) may have won while `openForm` ran. The
    // lease closes this generation's own handle and returns `false`; adopting
    // it anyway would clobber — and later leak — the newer generation's form.
    if (!lease.adopt(loaded.module, opened, stale())) {
      return;
    }
    if (!fresh) {
      await minimumElapsed(startedAt);
      if (stale()) {
        return;
      }
    }
    setView(envelope.value.view);
    setActiveTab(envelope.value.view.default_tab);
    rememberForm(cacheKey, {
      view: envelope.value.view,
      doc: documentBody as JsonValue,
      metaState: metaValue,
      titleField: readTitleField(metaValue),
      activeTab: envelope.value.view.default_tab,
    });
    const scoped: FormHooks = {
      ...hooks,
      onEnvelope: (next) => {
        if (!stale()) {
          setView(next.view);
        }
      },
    };
    // Still the owner? The effects are the first dispatch into the handle.
    if (stale()) {
      lease.release(loaded.module, opened);
      return;
    }
    await runFormEffects(loaded.module, opened, envelope.value.effects, scoped);

    // `/<doctype>/new?<field>=<value>`: the calendar's date and the tree's
    // parent links seed the declared field. Only a genuinely new, non-Single
    // document is seeded; a stored document is never rewritten from a URL.
    if (shouldPrefill(isNew, isSingle(metaValue))) {
      for (const seed of readPrefill(envelope.value.view.fields, deps.search)) {
        // Each prefill is an awaited command: a route change between two seeds
        // must stop the loop and release this handle before dispatching again.
        if (stale()) {
          lease.release(loaded.module, opened);
          return;
        }
        const command: FormCommand =
          seed.checked === null
            ? {
                SetField: {
                  field: seed.field,
                  value: { text: seed.text, checked: false },
                },
              }
            : { SetCheck: { field: seed.field, checked: seed.checked } };
        await formCommand(loaded.module, opened, command, scoped);
      }
    }
    if (stale()) {
      lease.release(loaded.module, opened);
      return;
    }

    // Client Scripts run once per opening, after the form exists and after the
    // prefill has been dispatched. A failing script is logged by the loader and
    // never turns into a form error. The layout editor is not a document form.
    if (!isLayout) {
      await applyClientScripts({
        doctype: () => type,
        view,
        doc,
        isStale: stale,
        sendText: ports.sendText,
        sendCheck: ports.sendCheck,
        setFieldProperty: ports.setFieldProperty,
        refreshField,
        reload: () => hooks.reload(),
        events,
      });
    }
  };

  /**
   * Run one lifecycle event for the form the page currently owns.
   *
   * A disposed page answers `ok` so a navigation mid-save does not paint a
   * toast on the next screen; the registry itself already refuses new handlers.
   */
  const runClientScriptEvent = async (
    event: ClientScriptEvent,
    doc: JsonValue,
  ): Promise<ClientScriptEventResult> => {
    if (disposed) {
      return { ok: true, message: null };
    }
    return scriptEvents.emit(event, doc);
  };

  const dispose = (): void => {
    disposed = true;
    scriptEvents.dispose();
    close();
  };

  return {
    artifact,
    view,
    doc,
    metaState,
    metaValue: () => metaValue,
    titleField,
    failure,
    missing,
    activeTab,
    setActiveTab,
    lease,
    hooks,
    load,
    reload: () => hooks.reload(),
    refreshMeta,
    refreshDoc,
    runClientScriptEvent,
    close,
    isDisposed: () => disposed,
    dispose,
  };
}

/**
 * The form page: metadata + document -> `form_open` -> `FormView` -> widgets.
 *
 * The core owns the shape: labels, flags, layout, validation, the payload and
 * every write. This page loads the metadata/document, dispatches commands,
 * performs the effects the core asks for, and renders. It does not validate,
 * decide permissions or build a second document.
 *
 * M3 adds the parity pieces around that core:
 *
 * - every `fieldtype` has a widget (`components/form/fields/*`); `Text Editor`,
 *   `Markdown Editor`, `Geolocation` and `Barcode` use the same vendored
 *   libraries as the reference (Quill, marked, Leaflet, JsBarcode), loaded on
 *   demand;
 * - `Table` fields are editable grids driven by `SetChildField` and friends;
 * - the top bar carries the document actions, record navigation, print and
 *   export;
 * - the right sidebar carries assignments, attachments, shares and tags, while
 *   comments and activity sit below the fields;
 * - `/layout` opens the property-setter editor;
 * - `fetch_from` reads the linked document and writes the target field (the
 *   core emits no intent for it, so the read is here and the write still goes
 *   through `SetField`);
 * - an unsaved-changes guard, keyboard shortcuts and the mobile single column.
 *
 * Known gaps are reported in the M3 handoff: the child DocType metadata is now
 * projected by `FormView.child_metas` and filled by `ChildMetaLoaded`, and the
 * core requests `neighbours`/`engagement` through its own effects, so the page
 * no longer reads either itself.
 */

import { on } from "@/lib/solid-compat";

import { useBeforeLeave, useNavigate, useParams, useSearchParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { MissingArtifact } from "@/components/MissingArtifact";
import {
  DeleteDialog,
  JumpToFieldDialog,
  LeaveDialog,
  LinkedDocumentsDialog,
  RenameDialog,
  ShortcutsDialog,
  type LinkedDocument,
} from "@/components/form/FormDialogs";
import { FormEngagement } from "@/components/form/FormEngagement";
import { FormField } from "@/components/form/FormField";
import { ReplyDialog } from "@/components/form/ReplyDialog";
import { FormSidebar } from "@/components/form/FormSidebar";
import { FormTopBar } from "@/components/form/FormTopBar";
import { FormTour } from "@/components/form/FormTour";
import { PrintDialog } from "@/components/form/PrintDialog";
import { PrintFormatBuilder } from "@/components/form/PrintFormatBuilder";
import { LayoutEditor } from "@/components/form/LayoutEditor";
import { DocViewHost, useFormViewExtension } from "@/components/ext/DocViewHost";
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";
import { Notice } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { readMobilePrefs } from "@/app/mobile";
import {
  apiGet,
  apiRequest,
  errorText,
  formCommand,
  pushToast,
  runFormEffects,
  type FormHooks,
} from "@/lib/effects";
import { downloadJson } from "@/lib/files";
import { createHandleLease } from "@/lib/handle-lease";
import {
  actionKind,
  actionLabel,
  visibleActions,
  type DocTypeAction,
} from "@/lib/form-doctype";
import {
  exportPayload,
  isRecord,
  isWideField,
  linkTarget,
  projectSections,
  type ProjectedSection,
} from "@/lib/form-layout";
import {
  readAllowPrint,
  readFormProjection,
  type FormNeighbors,
} from "@/lib/form-projection";
import { readPrefill, shouldPrefill } from "@/lib/form-query";
import { fetchFormTours, type FormTour as FormTourData } from "@/lib/form-tours";
import { isSingle } from "@/lib/meta";
import { translate } from "@/lib/translate";
import { t } from "@/app/text";
import { loadDesk, openForm, type FormArtifact, type WasmFailure } from "@/lib/wasm";
import { invalidateMeta, loadMeta } from "@/lib/meta-cache";
import type {
  FieldState,
  FieldValue,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";

const LAYOUT_SEGMENT = "layout";

export default function FormPage() {
  const params = useParams();
  const navigate = useNavigate();
  const [search] = useSearchParams();

  const moduleName = () => params.module ?? "";
  const doctype = () => params.doctype ?? "";
  const documentName = () => params.name ?? "";
  const isNew = () => documentName() === "";
  const isLayout = () => documentName() === LAYOUT_SEGMENT;
  /** The app-declared whole view for this doctype, or `null`. */
  const viewExtension = useFormViewExtension(doctype);
  const restoreToken = (): string | null => {
    const token = search.restore;
    return typeof token === "string" && token.trim() !== "" ? token : null;
  };

  const [artifact, setArtifact] = createSignal<FormArtifact | null>(null);
  const [view, setView] = createSignal<FormView | null>(null);
  const [doc, setDoc] = createSignal<JsonValue>(null);
  const [metaState, setMetaState] = createSignal<unknown>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [activeTab, setActiveTab] = createSignal<string | null>(null);
  // Desktop always shows the 18rem column; a phone only when the device asked
  // for it (Ajustes → Móvil), the same `use_mobile_prefs` rule as the Desk.
  const [sidebarOpen, setSidebarOpen] = createSignal(
    isDesktop() || readMobilePrefs().form_sidebar,
  );
  // `DynMeta.title_field`, for the sidebar's document card. The field value is
  // read live from `FormView.fields`, so the card follows an edit.
  const [titleField, setTitleField] = createSignal<string | null>(null);
  const [childMeta, setChildMeta] = createSignal<Record<string, unknown | null>>({});
  // The like write's one in-flight gate; the values themselves live in the
  // core (`FormView.liked`/`like_count`), fed by `EngagementLoaded`.
  const [likePending, setLikePending] = createSignal(false);
  const [deleteOpen, setDeleteOpen] = createSignal(false);
  const [renameOpen, setRenameOpen] = createSignal(false);
  const [shortcutsOpen, setShortcutsOpen] = createSignal(false);
  const [jumpOpen, setJumpOpen] = createSignal(false);
  const [linksOpen, setLinksOpen] = createSignal(false);
  const [printOpen, setPrintOpen] = createSignal(false);
  const [builderOpen, setBuilderOpen] = createSignal(false);
  const [leaveOpen, setLeaveOpen] = createSignal(false);
  const [replyOpen, setReplyOpen] = createSignal(false);
  const [tours, setTours] = createSignal<FormTourData[]>([]);
  const [activeTour, setActiveTour] = createSignal<FormTourData | null>(null);

  /** The stored sender of an `Inbound Email`, pre-filled into the reply dialog. */
  const inboundSender = (): string =>
    (view()?.fields.find((field) => field.fieldname === "from")?.value.text ?? "").trim();

  const lease = createHandleLease<FormArtifact>((module, opened) => {
    module.form_close(opened);
  });
  let metaValue: unknown = null;
  let disposed = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;
  const childMetaPending = new Set<string>();
  const fetchTimers = new Map<string, number>();
  let bypassLeave = false;
  let bypassTimer: number | undefined;
  let pendingLeave: import("@solidjs/router").BeforeLeaveEventArgs | null = null;

  /* ---------------------------------------------------------------- helpers */

  const close = () => {
    lease.releaseCurrent();
  };

  const fetchDocument = async () => {
    if (isLayout()) {
      return null;
    }
    if (isSingle(metaValue) || !isNew()) {
      const path = isSingle(metaValue)
        ? `/api/single/${encodeURIComponent(doctype())}`
        : `/api/resource/${encodeURIComponent(doctype())}/${encodeURIComponent(documentName())}`;
      return apiGet(path);
    }
    return null;
  };

  const isOk = (outcome: Awaited<ReturnType<typeof apiGet>>): boolean =>
    outcome.ok && outcome.status >= 200 && outcome.status < 300;

  const refreshDoc = async () => {
    // A Single has no `:name` segment but still has a stored document; only a
    // genuinely empty (not-yet-created) record has nothing to read.
    if (isLayout() || (isNew() && !isSingle(metaValue))) {
      setDoc(null);
      return;
    }
    const outcome = await fetchDocument();
    if (!disposed && outcome !== null && isOk(outcome) && outcome.ok) {
      setDoc(outcome.body as JsonValue);
    }
  };

  const bypassGuard = () => {
    bypassLeave = true;
    if (bypassTimer !== undefined) {
      window.clearTimeout(bypassTimer);
    }
    bypassTimer = window.setTimeout(() => {
      bypassLeave = false;
    }, 0);
  };

  let refreshMetaImpl: () => Promise<void> = async () => {};

  let hooks: FormHooks;
  hooks = {
    translate,
    navigate: (to, replace) => {
      bypassGuard();
      void navigate(to, { replace });
    },
    notify: pushToast,
    meta: () => metaValue,
    isNew,
    reload: async () => {
      if (isLayout()) {
        await refreshMetaImpl();
        return;
      }
      const module = artifact();
      const target = lease.current();
      if (module === null || target === null) {
        return;
      }
      if (isNew() && !isSingle(metaValue)) {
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
  };

  /** Re-read the metadata into the live handle (layout writes). */
  const refreshMeta = async () => {
    const module = artifact();
    const target = lease.current();
    if (module === null || target === null) {
      return;
    }
    invalidateMeta(doctype());
    const body = await loadMeta(doctype());
    // The metadata read is an await: the route may have moved on and released
    // this handle. Never dispatch into a form the page no longer owns.
    if (disposed || lease.current() !== target) {
      return;
    }
    if (body === null) {
      pushToast(
        "error",
        t("components.form.write.error.reload_meta", [["doctype", doctype()]]),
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
  };
  refreshMetaImpl = refreshMeta;

  /* ------------------------------------------------------------------ load */

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();
    if (type === "") {
      setFailure(t("components.form.load.no_doctype"));
      return;
    }

    close();
    setFailure(null);
    setMissing(null);
    setView(null);
    setActiveTab(null);
    setChildMeta({});
    setTitleField(null);
    setLikePending(false);
    childMetaPending.clear();
    metaValue = null;
    setMetaState(null);
    setDoc(null);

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
            ["name", documentName()],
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
      moduleName(),
      JSON.stringify(metaValue),
      documentBody === null ? "" : JSON.stringify(documentBody),
      isNew() && !isSingle(metaValue),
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
    setView(envelope.value.view);
    setActiveTab(envelope.value.view.default_tab);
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
    if (shouldPrefill(isNew(), isSingle(metaValue))) {
      for (const seed of readPrefill(envelope.value.view.fields, search)) {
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
    }
  };

  createTrackedEffect(
    on(
      () => [moduleName(), doctype(), documentName()] as const,
      () => {
        void load();
      },
    ),
  );

  // Tours belong to the DocType, not to one document. Fetch once per doctype
  // and keep only tours that actually have steps.
  createTrackedEffect(
    on(
      () => view()?.doctype ?? doctype(),
      (name) => {
        let live = true;
        setActiveTour(null);
        if (name === "") {
          setTours([]);
          return;
        }
        void fetchFormTours(name).then((list) => {
          if (live) {
            setTours(list.filter((tour) => tour.steps.length > 0));
          }
        });
        return () => {
          live = false;
        };
      },
    ),
  );

  const startTour = (tour: FormTourData): void => {
    const steps = [...tour.steps];
    if (tour.includeNameField && !steps.some((step) => step.fieldname === "name")) {
      steps.unshift({
        fieldname: "name",
        title: t("components.form.tour.name_title"),
        description: t("components.form.tour.name_description"),
        position: "bottom",
        nextCondition: "",
        isTableField: false,
        parentField: "",
      });
    }
    setActiveTour({ ...tour, steps });
  };

  const finishTour = (): void => {
    const tour = activeTour();
    setActiveTour(null);
    if (tour?.saveOnCompletion && (view()?.actions.can_save ?? false)) {
      send("Save");
    }
  };

  onCleanup(() => {
    disposed = true;
    close();
    for (const timer of fetchTimers.values()) {
      window.clearTimeout(timer);
    }
    if (bypassTimer !== undefined) {
      window.clearTimeout(bypassTimer);
    }
  });

  /* --------------------------------------------------------------- commands */

  const send = (command: FormCommand) => {
    const module = artifact();
    const target = lease.current();
    if (module === null || target === null) {
      return;
    }
    void formCommand(module, target, command, hooks);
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
    const current = view();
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
    if (disposed) {
      return;
    }
    const current = view();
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
    if (disposed) {
      return;
    }
    const linked = outcome.body;
    const latest = view();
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
    const current = view();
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

  const fieldsJson = createMemo(() => JSON.stringify(view()?.fields ?? []));

  const evalRule = (expression: string | null | undefined): boolean => {
    const module = artifact();
    if (module === null || expression === null || expression === undefined || expression === "") {
      return true;
    }
    try {
      return module.eval_rule(expression, fieldsJson());
    } catch {
      return true;
    }
  };

  const isVisible = (field: FieldState) => evalRule(field.depends_on);
  const isReadOnly = (field: FieldState) =>
    field.read_only ||
    (field.read_only_depends_on !== null && evalRule(field.read_only_depends_on));
  const isRequired = (field: FieldState) =>
    field.reqd || (field.mandatory_depends_on !== null && evalRule(field.mandatory_depends_on));

  /* --------------------------------------------------------------- refresh */

  createTrackedEffect(
    on(
      () => view()?.saving,
      (saving, previous) => {
        if (previous === true && saving === false) {
          void refreshDoc();
        }
      },
      { defer: true },
    ),
  );

  createTrackedEffect(
    on(
      () => view()?.name,
      (name, previous) => {
        if (previous !== undefined && name !== previous && name !== "") {
          void refreshDoc();
        }
      },
      { defer: true },
    ),
  );

  createTrackedEffect(() => {
    const current = view();
    if (current === null) {
      return;
    }
    const selected = activeTab();
    if (selected === null || !current.tabs.some(([value]) => value === selected)) {
      setActiveTab(current.default_tab);
    }
  });

  /* ---------------------------------------------------------- projection */

  const projection = createMemo(() => readFormProjection(view()));

  /** `FormView.neighbors`, the core projection (null until the adapter answers). */
  const neighbors = (): FormNeighbors | null => projection().neighbors;

  /** Print: the core's `allow_print`, else the DocType's own metadata. */
  const canPrint = (): boolean =>
    projection().allowPrint ?? readAllowPrint(metaValue) ?? true;

  /** The DocType's declared actions, hidden rows excluded. */
  const docActions = createMemo<DocTypeAction[]>(() => {
    void view();
    return visibleActions(metaState());
  });

  /** Every `Link` field with a value, for the "Linked documents" dialog. */
  const linkedDocuments = createMemo<LinkedDocument[]>(() => {
    const current = view();
    if (current === null) {
      return [];
    }
    return current.fields.flatMap((field) => {
      if (field.fieldtype !== "Link") {
        return [];
      }
      const target = (field.options ?? "").trim();
      const value = field.value.text.trim();
      if (target === "" || value === "") {
        return [];
      }
      return [{ label: field.label || field.fieldname, target, value }];
    });
  });

  /** A stored document: never a `new` form (a Single does have a name). */
  const hasStoredDocument = (): boolean => {
    const current = view();
    return current !== null && !current.is_new && current.name !== "";
  };

  /**
   * The `form.view` declaration this document defers to, or `null`.
   *
   * Only a stored document may mount it: a `new` form has nothing to hand the
   * app (`data-doc` would be `null`) and the layout route edits metadata, not
   * a document. The declaration still needs a named doctype, which
   * `useFormViewExtension` already enforces.
   */
  const customView = () => (hasStoredDocument() && !isLayout() ? viewExtension() : null);

  /**
   * Whether the 18rem column exists at all.
   *
   * A closed sidebar must not leave an empty track, and an unsaved document
   * has no static card to show.
   */
  const columnOccupied = (): boolean => {
    const current = view();
    if (current === null || isLayout()) {
      return false;
    }
    return sidebarOpen() && !current.is_new;
  };

  // Neighbours and engagement are requested by the core (`Effect::Neighbours`
  // and `Effect::Engagement`) and performed by `runFormEffects`, so this page
  // holds no direct read for either. `FormView` remains the only source of
  // truth and the top bar re-derives from it.

  const goToNeighbor = (target: string | null) => {
    if (target === null || target === "") {
      return;
    }
    void navigate(
      `/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}/${encodeURIComponent(target)}`,
    );
  };

  const toggleLike = async () => {
    const current = view();
    if (current === null || !hasStoredDocument() || likePending()) {
      return;
    }
    setLikePending(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/engagement/${encodeURIComponent(current.doctype)}/${encodeURIComponent(current.name)}/like`,
      body: {},
    });
    setLikePending(false);
    if (!isOk(outcome) || !outcome.ok) {
      pushToast("error", errorText(outcome, t("components.form.write.error.like")));
      return;
    }
    const body =
      isRecord(outcome.body)
        ? (outcome.body as { liked?: unknown; count?: unknown })
        : {};
    send({
      EngagementLoaded: {
        liked: body.liked === true,
        like_count:
          typeof body.count === "number" && Number.isFinite(body.count)
            ? body.count
            : projection().likeCount ?? 0,
      },
    });
  };

  /* ------------------------------------------------------------- shortcuts */

  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.defaultPrevented) {
        return;
      }
      // A dialog owns the keyboard while it is open: Ctrl+S inside a rename
      // prompt must not save the document behind it.
      if (document.querySelector("dialog[open]") !== null) {
        return;
      }
      // The layout route edits metadata, not a document: a save there would
      // create an empty record with the doctype's name as its payload.
      if (isLayout()) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        const current = view();
        if (
          current !== null &&
          current.actions.can_save &&
          (current.docstatus === 0 || current.dirty)
        ) {
          send("Save");
        }
        return;
      }
      if (key === "enter") {
        const current = view();
        if (current === null) {
          return;
        }
        event.preventDefault();
        if (current.actions.can_submit && !current.dirty && !current.is_new) {
          send("Submit");
        } else if (
          current.actions.can_save &&
          (current.docstatus === 0 || current.dirty)
        ) {
          send("Save");
        }
      }
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (view()?.dirty === true) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("beforeunload", onUnload);


    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("beforeunload", onUnload);
    };
  });

  /* ----------------------------------------------------------- leave guard */

  useBeforeLeave((event) => {
    if (bypassLeave || event.defaultPrevented) {
      return;
    }
    if (view()?.dirty !== true) {
      return;
    }
    event.preventDefault();
    pendingLeave = event;
    setLeaveOpen(true);
  });

  const confirmLeave = () => {
    setLeaveOpen(false);
    const event = pendingLeave;
    pendingLeave = null;
    if (event !== null) {
      event.retry(true);
    }
  };

  const stay = () => {
    pendingLeave = null;
    setLeaveOpen(false);
  };

  /* ------------------------------------------------------------ interactions */

  const invokeMethod = async (method: string, label: string) => {
    const current = view();
    if (method === "" || current === null || current.name === "" || current.is_new) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/method/${encodeURIComponent(method)}`,
      body: {
        doctype: current.doctype,
        name: current.name,
        doc: doc(),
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
    await hooks.reload();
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
      const app = kind.app !== null && kind.app !== "" ? kind.app : moduleName();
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

  /** The print center: the server renders the document and its preview. */
  const doPrint = () => {
    const current = view();
    if (current === null || current.name === "" || current.is_new || !canPrint()) {
      return;
    }
    setPrintOpen(true);
  };

  const doExport = () => {
    const current = view();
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
    const text = JSON.stringify(doc(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      pushToast("success", t("components.form.menu.json_copied"));
    } catch {
      pushToast("error", t("components.form.menu.clipboard_unavailable"));
    }
  };

  /* ------------------------------------------------------------------- view */

  const active = () => {
    const current = view();
    if (current === null) {
      return "";
    }
    return activeTab() ?? current.default_tab;
  };

  const sections = createMemo(() =>
    (view()?.sections ?? []).filter((section) => section.tab === active()),
  );

  const projected = createMemo<ProjectedSection[]>(() =>
    projectSections(
      sections(),
      view()?.fields ?? [],
      // Tags live in the sidebar panel, which owns the same field. Rendering a
      // second editor in the body duplicated the control and split attention.
      (field) => isVisible(field) && field.fieldname !== "tags",
    ),
  );

  const tagsValue = () =>
    view()?.fields.find((field) => field.fieldname === "tags")?.value.text ?? "";

  const tagsReadOnly = createMemo(() => {
    const field = view()?.fields.find((candidate) => candidate.fieldname === "tags");
    return field === undefined ? true : isReadOnly(field);
  });

  const formContext = () => ({
    doctype: view()?.doctype ?? doctype(),
    name: view()?.name ?? "",
    isNew: view()?.is_new ?? isNew(),
    doc: doc(),
    fieldText: (fieldname: string) => {
      const field = view()?.fields.find((candidate) => candidate.fieldname === fieldname);
      return field === undefined ? "" : field.value.text;
    },
    reload: () => void hooks.reload(),
    notify: pushToast,
    invokeMethod: (method: string, label: string) => void invokeMethod(method, label),
  });

  const listHref = () =>
    `/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}`;

  const childMetaFor = (field: FieldState): unknown => {
    const current = view();
    const fromCore = current?.child_metas[field.fieldname];
    if (fromCore !== undefined) {
      return fromCore;
    }
    const type = (field.options ?? "").trim();
    return type === "" ? null : (childMeta()[type] ?? null);
  };

  return (
    <section
      aria-label={
        isLayout()
          ? t("components.form.aria.layout_editor")
          : t("components.form.aria.document_form")
      }
      class="flex min-w-0 flex-col lg:h-full lg:min-h-0"
    >
      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={t("views.common.retry")}
            onAction={() => void load()}
          />
        )}
      </Show>

      <Show when={view()} fallback={<FormSkeleton failure={failure()} missing={missing()} />}>
        {(current) => (
          <Show
            when={!isLayout()}
            fallback={
              <LayoutEditor
                view={current()}
                module={moduleName()}
                onRefresh={refreshMeta}
                onNotify={pushToast}
              />
            }
          >
            {/* The page has no visible title row: the breadcrumb in the shell
                bar names the page, exactly like the Desk. The surface keeps the
                form's accessible name on the enclosing `<section>`. */}
            <FormTopBar
              view={current()}
              module={moduleName()}
              titleField={titleField()}
              sidebarOpen={sidebarOpen()}
              restoreToken={restoreToken()}
              canPrint={canPrint()}
              neighbors={neighbors()}
              onCommand={(command) => send(command)}
              onPrev={() => goToNeighbor(neighbors()?.prev ?? null)}
              onNext={() => goToNeighbor(neighbors()?.next ?? null)}
              onRename={() => setRenameOpen(true)}
              onDelete={() => setDeleteOpen(true)}
              onRestore={() => {
                const token = restoreToken();
                if (token !== null) {
                  send({ Restore: { token } });
                }
              }}
              onPrint={() => void doPrint()}
              onExport={doExport}
              onCopyJson={() => void doCopy()}
              onReload={() => void hooks.reload()}
              onToggleSidebar={() => setSidebarOpen(!sidebarOpen())}
              onShortcuts={() => setShortcutsOpen(true)}
              onJump={() => setJumpOpen(true)}
              onLinks={() => setLinksOpen(true)}
              docActions={docActions()}
              tours={tours()}
              onStartTour={startTour}
              onDeclaredAction={(action) => void runDeclaredAction(action)}
              onReply={current().doctype === "Inbound Email" ? () => setReplyOpen(true) : undefined}
              onOpenPrintBuilder={() => setBuilderOpen(true)}
              onLayout={() => {
                // The leave guard owns the "you have unsaved edits" question;
                // entering the layout editor must not discard them silently.
                void navigate(`${listHref()}/layout`);
              }}
            />

            {/* The document surface is the white card the Desk paints; the
                banner strip is always mounted (height 0 while empty), which is
                what keeps the same gap above the fields as the tour row in
                `form_view/mod.rs`. */}
            <div class="flex min-h-full min-w-0 flex-col gap-4 bg-card px-5 py-4 lg:h-full lg:min-h-0 lg:overflow-hidden">
              <div class="flex flex-col gap-3">
                <Show when={current().error}>
                  {(message) => (
                    <Notice
                      message={
                        current().error_detail === null
                          ? translate(message())
                          : `${translate(message())} ${current().error_detail ?? ""}`
                      }
                    />
                  )}
                </Show>

                <Show when={current().notice}>
                  {(message) => (
                    <Notice tone="success" message={translate(message())} />
                  )}
                </Show>

                <Show when={current().docstatus !== 0}>
                  <Notice
                    tone="warning"
                    message={
                      current().docstatus === 1
                        ? t("components.form.status.submitted_readonly")
                        : t("components.form.status.cancelled_readonly")
                    }
                  />
                </Show>
              </div>

              <form
                class="flex min-w-0 flex-col lg:min-h-0 lg:flex-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  // An app-declared view owns its own body; an inner button must
                  // never fall through to the metadata form's Save.
                  if (customView() !== null) {
                    return;
                  }
                  if (
                    current().actions.can_save &&
                    (current().docstatus === 0 || current().dirty)
                  ) {
                    send("Save");
                  }
                }}
              >
                {/* `lg:grid-rows-1` is load-bearing in the Desk: with an
                    implicit `auto` row the columns grow past the frame instead
                    of scrolling. The left wrapper is `display: contents` below
                    `lg`, so a phone reads fields → sidebar → comments. */}
                <div
                  class={[
                    "flex min-h-0 flex-1 flex-col gap-4 lg:grid lg:grid-rows-1 lg:items-stretch",
                    columnOccupied()
                      ? "lg:grid-cols-[minmax(0,1fr)_18rem]"
                      : "lg:grid-cols-1",
                  ]}
                >
                  <div class="flex min-w-0 flex-col gap-6 max-lg:contents lg:col-start-1 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-y-auto">
                    <div class="order-1 flex min-w-0 flex-col gap-6 lg:order-none">
                      {/* An app-declared whole view owns a stored document's
                          body; the bar and the leave guard stay on the page. */}
                      <Show when={customView()}>
                        {(declared) => (
                          <DocViewHost
                            owner={declared().owner}
                            extension={declared().extension}
                            doctype={current().doctype}
                            module={moduleName()}
                            name={current().name}
                          />
                        )}
                      </Show>

                      <Show when={customView() === null}>
                      <Tabs
                        id="form-tabs"
                        value={active()}
                        onValueChange={setActiveTab}
                        class="w-full"
                      >
                        <Show when={current().tabs.length > 1}>
                          <TabsList
                            variant="line"
                            class="sticky top-0 z-10 w-full justify-start overflow-x-auto border-b border-border bg-background/92 backdrop-blur"
                          >
                            <For each={current().tabs} keyed={false}>
                              {(tab) => (
                                <TabsTrigger
                                  value={tab()[0]}
                                  class="flex-none px-3 pb-2.5 data-[selected]:font-semibold"
                                >
                                  {tab()[1] === "" ? t("components.form.general") : tab()[1]}
                                </TabsTrigger>
                              )}
                            </For>
                          </TabsList>
                        </Show>

                        <TabsContent value={active()}>
                        <div class="flex flex-col gap-4 py-3">
                        <For each={projected()} keyed={false}>
                          {(entry) => {
                            const section = () => entry().section;
                            return (
                              <section
                                class="min-w-0 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] sm:p-5"
                                aria-label={
                                  section().heading === ""
                                    ? t("components.form.general")
                                    : section().heading
                                }
                              >
                                <h3 class="mb-3 break-words text-sm font-semibold text-foreground">
                                  {section().heading === ""
                                    ? t("components.form.general")
                                    : section().heading}
                                </h3>
                                <div class={sectionGridClass(section().cols, entry().entries.length)}>
                                  <For each={entry().entries} keyed={false}>
                                    {(item) => {
                                      const field = () => item().field;
                                      const wide = () => isWideField(field(), item().kind);
                                      return (
                                        <div
                                          class={`relative min-w-0 py-1.5${wide() ? " [grid-column:1/-1]" : ""}`}
                                          data-fieldname={field().fieldname}
                                        >
                                          <FormField
                                            field={field()}
                                            wide={wide()}
                                            readOnly={isReadOnly(field())}
                                            required={isRequired(field())}
                                            ctx={formContext()}
                                            childMeta={childMetaFor(field())}
                                            onNeedMeta={ensureChildMeta}
                                            onCommand={send}
                                            onText={(text) => sendText(field().fieldname, text)}
                                            onCheck={(checked) =>
                                              sendCheck(field().fieldname, checked)
                                            }
                                            onBlur={() => send({ Blur: { field: field().fieldname } })}
                                          />
                                        </div>
                                      );
                                    }}
                                  </For>
                                </div>
                              </section>
                            );
                          }}
                        </For>
                        </div>

                        <Show when={projected().length === 0}>
                          <Empty role="status">
                            <EmptyTitle>{t("components.form.no_fields.title")}</EmptyTitle>
                            <EmptyDescription>
                              {t("components.form.no_fields.body")}
                            </EmptyDescription>
                          </Empty>
                        </Show>
                        </TabsContent>
                      </Tabs>
                      </Show>
                    </div>

                    {/* Comments and activity belong to a stored document and
                        sit below the fields, full width — not in the 18rem
                        column (`FormEngagement` in the Desk). A custom view
                        owns its own body, so the built-in thread steps aside. */}
                    <Show when={!current().is_new && customView() === null}>
                      <div class="order-3 min-w-0 lg:order-none">
                        <FormEngagement view={current()} />
                      </div>
                    </Show>
                  </div>

                  <div
                    class={
                      columnOccupied()
                        ? "order-2 flex min-h-0 w-full min-w-0 flex-col gap-6 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] lg:col-start-2 lg:row-start-1 lg:h-full lg:overflow-y-auto"
                        : "hidden"
                    }
                  >
                    <FormSidebar
                      view={current()}
                      open={sidebarOpen()}
                      doc={doc()}
                      meta={metaState()}
                      titleField={titleField()}
                      tagsValue={tagsValue()}
                      tagsReadOnly={tagsReadOnly()}
                      canPrint={canPrint()}
                      liked={current().liked}
                      likeCount={current().like_count}
                      likePending={likePending()}
                      onToggleLike={() => void toggleLike()}
                      onClose={() => setSidebarOpen(false)}
                      onPrint={() => void doPrint()}
                      onSetField={(fieldname, text) => sendText(fieldname, text)}
                      onReload={() => void hooks.reload()}
                    />
                  </div>
                </div>
              </form>
            </div>
          </Show>
        )}
      </Show>

      <Show when={activeTour()}>
        {(tour) => (
          <FormTour
            tour={tour()}
            onClose={() => setActiveTour(null)}
            onFinish={finishTour}
          />
        )}
      </Show>

      <PrintDialog
        open={printOpen() && hasStoredDocument() && canPrint()}
        doctype={view()?.doctype ?? ""}
        name={view()?.name ?? ""}
        doc={doc()}
        onClose={() => setPrintOpen(false)}
      />
      <PrintFormatBuilder
        open={
          builderOpen() &&
          hasStoredDocument() &&
          view()?.doctype === "Print Format"
        }
        name={view()?.name ?? ""}
        doc={doc()}
        onClose={() => setBuilderOpen(false)}
        onSaved={() => void hooks.reload()}
      />
      <ReplyDialog
        open={replyOpen() && view()?.doctype === "Inbound Email" && !view()?.is_new}
        name={view()?.name ?? ""}
        recipient={inboundSender()}
        onClose={() => setReplyOpen(false)}
        onSent={() => void hooks.reload()}
      />
      <DeleteDialog
        open={
          deleteOpen() &&
          (view()?.actions.can_delete ?? false) &&
          (view()?.docstatus ?? 0) === 0
        }
        name={view()?.name ?? ""}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => send("Delete")}
      />
      <RenameDialog
        open={renameOpen() && (view()?.actions.can_rename ?? false)}
        current={view()?.name ?? ""}
        onClose={() => setRenameOpen(false)}
        onSubmit={(name) => send({ Rename: { to: name } })}
      />
      <LeaveDialog open={leaveOpen()} onStay={stay} onLeave={confirmLeave} />
      <ShortcutsDialog open={shortcutsOpen()} onClose={() => setShortcutsOpen(false)} />
      <JumpToFieldDialog
        open={jumpOpen()}
        fields={view()?.fields ?? []}
        onClose={() => setJumpOpen(false)}
      />
      <LinkedDocumentsDialog
        open={linksOpen()}
        module={moduleName()}
        linked={linkedDocuments()}
        onClose={() => setLinksOpen(false)}
      />
    </section>
  );
}

/* -------------------------------------------------------------------------- */

function FormSkeleton(props: { failure: string | null; missing: WasmFailure | null }) {
  return (
    <Show
      when={props.failure === null && props.missing === null}
      fallback={<span class="sr-only">{t("views.form.load_error_title")}</span>}
    >
      <div class="flex flex-col gap-3" aria-busy="true" aria-live="polite">
        <h1 id="form-title" class="sr-only">
          {t("views.common.loading")}
        </h1>
        <span class="sr-only">{t("views.common.loading")}</span>
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-9 w-2/3" />
        <Skeleton class="h-40 w-full" />
        <Skeleton class="h-40 w-full" />
      </div>
    </Show>
  );
}

/**
 * The section grid of `layout.rs` (`FormSectionView`): one column on a phone,
 * the declared count from `md` up. The four strings are literal because
 * Tailwind only emits classes it can see in the source.
 */
function sectionGridClass(cols: number, fields: number): string {
  // Frappe's standard forms pair fields in two columns. The declarations here
  // do not always carry Column Breaks, so a long one-column section would
  // otherwise be a 900px-tall stack. Keep the declared count when it already
  // splits (2–4), and give a long single-column section the same dense grid
  // from `md` up; a phone stays single-column.
  const count = Math.max(1, cols, fields >= 6 ? 2 : 1);
  if (count === 1) {
    return "grid grid-cols-1 gap-4";
  }
  if (count === 2) {
    return "grid grid-cols-1 gap-4 md:grid-cols-2";
  }
  if (count === 3) {
    return "grid grid-cols-1 gap-4 md:grid-cols-3";
  }
  return "grid grid-cols-1 gap-4 md:grid-cols-4";
}

function isDesktop(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(min-width: 1024px)").matches;
}

/** `DynMeta.title_field`, read defensively from the raw metadata object. */
function readTitleField(meta: unknown): string | null {
  if (meta === null || typeof meta !== "object") {
    return null;
  }
  const value = (meta as { title_field?: unknown }).title_field;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}


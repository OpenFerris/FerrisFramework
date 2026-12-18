/**
 * The form page: metadata + document -> `form_open` -> `FormView` -> widgets.
 *
 * The core owns the shape: labels, flags, layout, validation, the payload and
 * every write. This page wires the controllers — loading (`use-form-loader`),
 * commands and interactions (`use-form-actions`), the derived view model
 * (`use-form-projection`), tours (`use-form-tours`) and the shortcuts/leave
 * guard (`use-form-shortcuts`) — and renders. It does not validate, decide
 * permissions or build a second document.
 *
 * The loading frame (`FormSkeleton`), the banner strip (`FormBanners`) and the
 * document body (`FormBody`) are separate components; the layout helpers live
 * in `components/form/form-helpers`.
 */

import { on } from "@/lib/solid-compat";
import { useDeskModule, useWorkspaceRoute } from "@/app/workspace-route";

import { useLocation, useParams, useSearchParams } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";
import { createMemo, createSignal, createTrackedEffect, lazy, Loading, onCleanup, Show } from "solid-js";

import { MissingArtifact } from "@/components/MissingArtifact";
import { FormBody } from "@/components/form/FormBody";
import {
  DeleteDialog,
  JumpToFieldDialog,
  LeaveDialog,
  LinkedDocumentsDialog,
  RenameDialog,
  ShortcutsDialog,
} from "@/components/form/FormDialogs";
import { FormSkeleton } from "@/components/form/FormSkeleton";
import { FormTopBar, canDelete } from "@/components/form/FormTopBar";
import { FormTour } from "@/components/form/FormTour";
import { isDesktop } from "@/components/form/form-helpers";
import { useFormViewExtension } from "@/components/ext/DocViewHost";
import { Notice } from "@/components/ui/page";
import { readMobilePrefs } from "@/app/mobile";
import { pushToast } from "@/lib/effects";
import { tourTab } from "@/lib/form-tours";
import { t } from "@/app/text";
import { useFormActions } from "@/pages/form/use-form-actions";
import { useFormLoader } from "@/pages/form/use-form-loader";
import { useFormProjection } from "@/pages/form/use-form-projection";
import { useFormShortcuts } from "@/pages/form/use-form-shortcuts";
import { useFormTours } from "@/pages/form/use-form-tours";

// The layout editor and the print dialog are separate screens inside the form.
// Both are lazy so opening a document does not download either until used.
const LayoutEditor = lazy(async () => ({
  default: (await import("@/components/form/LayoutEditor")).LayoutEditor,
}));
const PrintDialog = lazy(async () => ({
  default: (await import("@/components/form/PrintDialog")).PrintDialog,
}));
const EmailDialog = lazy(async () => ({
  default: (await import("@/components/form/EmailDialog")).EmailDialog,
}));

const LAYOUT_SEGMENT = "layout";

export default function FormPage() {
  const params = useParams();
  const navigate = useViewTransitionNavigate();
  const location = useLocation();
  const [search] = useSearchParams();

  // The route values are memos, not plain functions: the loader and the
  // actions call them after an `await`, where the router context is no longer
  // under a reactive root. A memo is computed under this component's owner and
  // can be read anywhere afterwards.
  const moduleName = createMemo(() => useDeskModule());
  const workspace = useWorkspaceRoute();
  const doctype = createMemo(() => params.doctype ?? "");
  const documentName = createMemo(() => params.name ?? "");
  const isNew = createMemo(() => documentName() === "");
  const isLayout = createMemo(() => documentName() === LAYOUT_SEGMENT);
  /** The app-declared whole view for this doctype, or `null`. */
  const viewExtension = useFormViewExtension(doctype);
  const restoreToken = (): string | null => {
    const token = search.restore;
    return typeof token === "string" && token.trim() !== "" ? token : null;
  };

  // Desktop always shows the 18rem column; a phone only when the device asked
  // for it (Ajustes → Móvil), the same `use_mobile_prefs` rule as the Desk.
  const [sidebarOpen, setSidebarOpen] = createSignal(
    isDesktop() || readMobilePrefs().form_sidebar,
  );
  const [deleteOpen, setDeleteOpen] = createSignal(false);
  const [renameOpen, setRenameOpen] = createSignal(false);
  const [shortcutsOpen, setShortcutsOpen] = createSignal(false);
  const [jumpOpen, setJumpOpen] = createSignal(false);
  const [linksOpen, setLinksOpen] = createSignal(false);
  const [printOpen, setPrintOpen] = createSignal(false);
  const [emailOpen, setEmailOpen] = createSignal(false);

  // The two callbacks the controllers need before their owners exist: a load
  // resets the per-opening UI caches, and a core-driven navigation steps past
  // the unsaved-changes guard. Assigning the closures after setup is safe
  // because both only run from an effect or an event, never during render.
  let resetForLoad = () => {};
  let bypassGuard = () => {};

  const form = useFormLoader({
    moduleName,
    doctype,
    documentName,
    isNew,
    isLayout,
    search,
    onLoadStart: () => resetForLoad(),
    bypassGuard: () => bypassGuard(),
  });

  const actions = useFormActions({
    doctype,
    moduleName,
    artifact: form.artifact,
    view: form.view,
    doc: form.doc,
    metaState: form.metaState,
    lease: form.lease,
    hooks: form.hooks,
    reload: form.reload,
    runClientScriptEvent: form.runClientScriptEvent,
    isDisposed: form.isDisposed,
  });

  const projection = useFormProjection({
    view: form.view,
    metaState: form.metaState,
    metaValue: form.metaValue,
    sidebarOpen,
    isLayout,
    isNew,
    viewExtension,
    moduleName,
    doctype,
    doc: form.doc,
    activeTab: form.activeTab,
    childMeta: actions.childMeta,
    fieldProperties: actions.fieldProperties,
    reload: form.reload,
    runAction: actions.runAction,
    canRunAction: actions.canRunAction,
    send: actions.send,
    isVisible: actions.isVisible,
    isReadOnly: actions.isReadOnly,
  });

  /** An app-declared view owns the body: the field/tab tools have no target. */
  const customView = () => projection.customView() !== null;

  const scriptPorts = {
    sendText: actions.sendText,
    sendCheck: actions.sendCheck,
    setFieldProperty: actions.setFieldProperty,
  };
  const load = () => void form.load(scriptPorts);

  /* ------------------------------------------------------------------ load */

  createTrackedEffect(
    on(
      () => [moduleName(), doctype(), documentName()] as const,
      () => {
        load();
      },
    ),
  );

  /* --------------------------------------------------------------- refresh */

  createTrackedEffect(
    on(
      () => form.view()?.saving,
      (saving, previous) => {
        if (previous === true && saving === false) {
          void form.refreshDoc();
        }
      },
      { defer: true },
    ),
  );

  createTrackedEffect(
    on(
      () => form.view()?.name,
      (name, previous) => {
        if (previous !== undefined && name !== previous && name !== "") {
          void form.refreshDoc();
        }
      },
      { defer: true },
    ),
  );

  createTrackedEffect(() => {
    const current = form.view();
    if (current === null) {
      return;
    }
    const selected = form.activeTab();
    if (selected === null || !current.tabs.some(([value]) => value === selected)) {
      form.setActiveTab(current.default_tab);
    }
  });

  /* ------------------------------------------------------- tours/shortcuts */

  const tours = useFormTours({
    view: form.view,
    doctype,
    route: () => location.pathname,
    send: actions.send,
  });

  const shortcuts = useFormShortcuts({
    view: form.view,
    isLayout,
    send: actions.send,
  });

  bypassGuard = shortcuts.bypassGuard;
  resetForLoad = () => {
    actions.resetForLoad();
    projection.reset();
  };

  onCleanup(() => {
    form.dispose();
    actions.dispose();
  });

  /* ------------------------------------------------------------------- view */

  /** The print center: the server renders the document and its preview. */
  const doPrint = () => {
    const current = form.view();
    if (
      current === null ||
      current.name === "" ||
      current.is_new ||
      !projection.canPrint()
    ) {
      return;
    }
    setPrintOpen(true);
  };

  return (
    <section
      aria-label={
        isLayout()
          ? t("components.form.aria.layout_editor")
          : t("components.form.aria.document_form")
      }
      class={[
        "flex min-w-0 max-w-full flex-col overflow-x-hidden lg:h-full lg:min-h-0",
        { "ferris-content-enter": form.view() !== null },
      ]}
    >
      <Show when={form.missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={form.failure()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={t("views.common.retry")}
            onAction={load}
          />
        )}
      </Show>

      <Show
        when={form.view()}
        fallback={<FormSkeleton failure={form.failure()} missing={form.missing()} />}
      >
        {(current) => (
          <Show
            when={!isLayout()}
            fallback={
              <Loading fallback={null}>
                <LayoutEditor
                  view={current()}
                  module={moduleName()}
                  onRefresh={form.refreshMeta}
                  onNotify={pushToast}
                />
              </Loading>
            }
          >
            {/* The page has no visible title row: the breadcrumb in the shell
                bar names the page, exactly like the Desk. The surface keeps the
                form's accessible name on the enclosing `<section>`. */}
            <FormTopBar
              view={current()}
              module={moduleName()}
              workspace={workspace?.name ?? null}
              titleField={form.titleField()}
              sidebarOpen={sidebarOpen()}
              restoreToken={restoreToken()}
              canPrint={projection.canPrint()}
              customView={customView()}
              neighbors={projection.neighbors()}
              docActions={projection.docActions()}
              runner={actions.runner}
              canRunTransition={actions.canRunWorkflowTransition}
              surface={actions.surface()}
              onCommand={actions.send}
              onPrev={() => actions.goToNeighbor(projection.neighbors()?.prev ?? null)}
              onNext={() => actions.goToNeighbor(projection.neighbors()?.next ?? null)}
              onRename={() => setRenameOpen(true)}
              onDelete={() => setDeleteOpen(true)}
              onRestore={() => {
                const token = restoreToken();
                if (token !== null) {
                  actions.send({ Restore: { token } });
                }
              }}
              onPrint={doPrint}
              onEmail={() => setEmailOpen(true)}
              onExport={actions.doExport}
              onCopyJson={() => void actions.doCopy()}
              onReload={() => void form.reload()}
              onToggleSidebar={() => setSidebarOpen(!sidebarOpen())}
              onShortcuts={() => setShortcutsOpen(true)}
              onJump={() => setJumpOpen(true)}
              onLinks={() => setLinksOpen(true)}
              tours={tours.tours()}
              onStartTour={tours.startTour}
              onDeclaredAction={(action) => void actions.runDeclaredAction(action)}
              onLayout={() => {
                // The leave guard owns the "you have unsaved edits" question;
                // entering the layout editor must not discard them silently.
                void navigate(`${projection.listHref()}/layout`);
              }}
            />

            <FormBody
              view={current()}
              module={moduleName()}
              customView={projection.customView()}
              columnOccupied={projection.columnOccupied()}
              tabs={projection.tabs()}
              active={projection.active()}
              onActiveTab={(value) => form.setActiveTab(value)}
              projected={projection.projected()}
              isReadOnly={actions.isReadOnly}
              isRequired={actions.isRequired}
              formContext={projection.formContext()}
              childMetaFor={projection.childMetaFor}
              onNeedMeta={actions.ensureChildMeta}
              onCommand={actions.send}
              onText={actions.sendText}
              onCheck={actions.sendCheck}
              onSetField={actions.sendText}
              sidebarOpen={sidebarOpen()}
              doc={form.doc()}
              meta={form.metaState()}
              runner={actions.runner}
              surface={actions.surface()}
              titleField={form.titleField()}
              tagsValue={projection.tagsValue()}
              tagsReadOnly={projection.tagsReadOnly()}
              canPrint={projection.canPrint()}
              likePending={projection.likePending()}
              onToggleLike={() => void projection.toggleLike()}
              onCloseSidebar={() => setSidebarOpen(false)}
              onPrint={doPrint}
            />
          </Show>
        )}
      </Show>

      <Show when={tours.activeTour()}>
        {(tour) => (
          <FormTour
            tour={tour()}
            onClose={() => tours.closeTour()}
            onFinish={tours.finishTour}
            onReveal={(fieldname) => {
              const current = form.view();
              if (current === null) {
                return;
              }
              const tab = tourTab(current, fieldname);
              if (tab !== null) {
                form.setActiveTab(tab);
              }
            }}
            canAdvance={actions.evalRuleChecked}
          />
        )}
      </Show>

      <Show when={printOpen() && projection.hasStoredDocument() && projection.canPrint()}>
        <Loading fallback={null}>
          <PrintDialog
            open={true}
            doctype={form.view()?.doctype ?? ""}
            name={form.view()?.name ?? ""}
            doc={form.doc()}
            onClose={() => setPrintOpen(false)}
          />
        </Loading>
      </Show>
      <Show when={emailOpen() && projection.hasStoredDocument()}>
        <Loading fallback={null}>
          <EmailDialog
            open={true}
            doctype={form.view()?.doctype ?? ""}
            name={form.view()?.name ?? ""}
            onClose={() => setEmailOpen(false)}
          />
        </Loading>
      </Show>
      <DeleteDialog
        open={deleteOpen() && form.view() !== null && canDelete(form.view()!)}
        name={form.view()?.name ?? ""}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => actions.send("Delete")}
      />
      <RenameDialog
        open={renameOpen() && (form.view()?.actions.can_rename ?? false)}
        current={form.view()?.name ?? ""}
        onClose={() => setRenameOpen(false)}
        onSubmit={(name) => actions.send({ Rename: { to: name } })}
      />
      <LeaveDialog
        open={shortcuts.leaveOpen()}
        onStay={shortcuts.stay}
        onLeave={shortcuts.confirmLeave}
      />
      {/* A custom `form.view` has no `FormField` anchors and no metadata tabs,
          so neither field dialog is mounted; Ctrl/⌘+S and Ctrl/⌘+Enter still
          save and submit from `useFormShortcuts`. */}
      <Show when={!customView()}>
        <ShortcutsDialog open={shortcutsOpen()} onClose={() => setShortcutsOpen(false)} />
        <JumpToFieldDialog
          open={jumpOpen()}
          fields={form.view()?.fields ?? []}
          onClose={() => setJumpOpen(false)}
        />
      </Show>
      <LinkedDocumentsDialog
        open={linksOpen()}
        module={moduleName()}
        linked={projection.linkedDocuments()}
        onClose={() => setLinksOpen(false)}
      />
    </section>
  );
}

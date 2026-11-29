/**
 * The list page: metadata -> `list_open` -> effects -> virtual table.
 *
 * The core owns the query, the order, the columns, the selection and the
 * paging. This page paints what the last `ListView` said and dispatches
 * commands: sorting a column sends `ToggleSort`, scrolling or the footer sends
 * `NextPage`, the filter builder sends `SetFilters`/`SetQuickFilters`, and the
 * column picker sends `ToggleColumn`/`ResetColumns`. There is no second source
 * of truth for `order`, `rows`, `columns` or the selection.
 *
 * The selected names, the page size, "only my favourites" and the bulk progress
 * all travel in `ListView` (`selected`, `page_size`, `only_liked`,
 * `bulk_progress`, `bulk_failure`); `listProjection` only tolerates a stale wasm
 * artifact. The applied filters and quick rows stay here because the view does
 * not carry them: they seed the panels and write "save view".
 */

import { on } from "@/lib/solid-compat";

import { useNavigate, useParams } from "@solidjs/router";
import {
  createTrackedEffect,
  createMemo,
  createSignal,
  lazy,
  Loading,
  onCleanup,
  Show,
} from "solid-js";

import { useSession } from "@/app/session";
import { t, tOr } from "@/app/text";
import { MissingArtifact } from "@/components/MissingArtifact";
import { useFormBar, type FormBarSwitcher } from "@/components/form/form-bar";
import { BulkFailureBanner, BulkRunningBanner, ErrorBanner } from "@/components/list/ListBanners";
import { ListSkeleton, ListTable } from "@/components/list/ListTable";
import { ListToolbar } from "@/components/list/ListToolbar";
import { createListEngagement } from "@/components/list/use-engagement";
import {
  listCommand,
  pushToast,
  readPersisted,
  removePersisted,
  runListEffects,
  viewKey,
  type ListHooks,
} from "@/lib/effects";
import { createHandleLease } from "@/lib/handle-lease";
import { parseSavedView } from "@/lib/list-filters";
import { loadMeta } from "@/lib/meta-cache";
import { listProjection } from "@/lib/list-projection";
import {
  canCreate as metaCanCreate,
  filterFields as readFilterFields,
  listColumns,
  readListMeta,
  standardFilterFields,
} from "@/lib/list-meta";
import { viewModes } from "@/lib/list-views";
import { isSingle } from "@/lib/meta";
import { asRow, documentPath, rowName, type Row } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, openList, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListCommand, ListFilter, ListView, SavedViewState } from "@/types/bridge";

// A Single opens the document form in place. Loading it only when a
// Single is actually rendered keeps the form bundle out of every list.
const FormPage = lazy(() => import("@/pages/FormPage"));

// Import, bulk update and bulk delete are one-off operations from the list
// toolbar. Their dialogs (and the field editors they mount) stay out of the
// list chunk until the action is actually chosen.
const DataImportDialog = lazy(async () => ({
  default: (await import("@/components/list/DataImportDialog")).DataImportDialog,
}));
const BulkUpdateDialog = lazy(async () => ({
  default: (await import("@/components/list/BulkUpdateDialog")).BulkUpdateDialog,
}));
const BulkDeleteDialog = lazy(async () => ({
  default: (await import("@/components/list/ListDialogs")).BulkDeleteDialog,
}));

export default function ListPage() {
  const params = useParams();
  const navigate = useNavigate();
  const session = useSession();

  const moduleName = () => params.module ?? "";
  const doctype = () => params.doctype ?? "";

  const [artifact, setArtifact] = createSignal<ListArtifact | null>(null);
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [view, setView] = createSignal<ListView | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [advanced, setAdvanced] = createSignal<ListFilter[]>([]);
  const [search, setSearch] = createSignal("");
  const [quick, setQuick] = createSignal<ListFilter[]>([]);
  const [, setPersistKey] = createSignal<string | null>(null);
  const [bulkBatch, setBulkBatch] = createSignal(0);
  const [importOpen, setImportOpen] = createSignal(false);
  const [bulkUpdateOpen, setBulkUpdateOpen] = createSignal(false);
  // A Single has no list: the one document is edited in place (list_view.rs).
  const [single, setSingle] = createSignal(false);

  const lease = createHandleLease<ListArtifact>((module, opened) => {
    module.list_close(opened);
  });
  let disposed = false;
  let fetchingMore = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;

  const meta = createMemo(() => (metaRaw() === null ? null : readListMeta(metaRaw())));
  const projection = createMemo(() => listProjection(view()));
  /** The core's checked names, as a set for the row renderers. */
  const selection = createMemo<ReadonlySet<string>>(() => new Set(projection().selected));
  /** The core's like filter. */
  const onlyLiked = (): boolean => projection().onlyLiked;
  const allColumns = createMemo(() => listColumns(meta()));
  const quickFields = createMemo(() => standardFilterFields(meta()));
  const filterFields = createMemo(() => readFilterFields(meta()));
  const canCreate = createMemo(() => metaCanCreate(meta(), session.user()?.roles ?? []));
  const { engagement, likePending, toggleLike } = createListEngagement(
    doctype,
    () => view()?.rows ?? [],
  );

  let hooks: ListHooks;
  hooks = {
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    reload: () => {
      const module = artifact();
      const target = lease.current();
      if (module !== null && target !== null) {
        void listCommand(module, target, "Reload", hooks);
      }
    },
    onEnvelope: (envelope) => {
      if (disposed) {
        return;
      }
      setPersistKey(envelope.persist_key);
      setView(envelope.view);
    },
  };

  const close = () => {
    lease.releaseCurrent();
  };

  /** Seed the editor copies from the entry the core restored. */
  const seedFromSaved = (saved: SavedViewState | null): void => {
    setAdvanced(saved?.filters ?? []);
    setSearch(saved?.search ?? "");
    const valid = new Set(quickFields().map((field) => field.fieldname));
    // The core prunes a quick row whose field is no longer a standard filter;
    // seeding an invisible row would keep narrowing the list with no control.
    setQuick((saved?.extra.quick_filters ?? []).filter((filter) => valid.has(filter.field)));
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const deskModule = moduleName();
    const type = doctype();
    if (type === "") {
      setFailure(t("views.common.route_no_doctype"));
      return;
    }

    close();
    setFailure(null);
    setMissing(null);
    setView(null);
    setMetaRaw(null);
    setSingle(false);
    setAdvanced([]);
    setQuick([]);
    setBulkBatch(0);

    const loaded = await loadDesk("list");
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
      setFailure(t("views.common.metadata_failed", [["doctype", type]]));
      return;
    }
    if (isSingle(metaBody)) {
      // The Desk has no list for a Single: its one document is edited in place
      // at `/desk/:module/:doctype`, the same URL `list_view.rs` serves.
      setSingle(true);
      return;
    }
    setMetaRaw(metaBody);

    const key = viewKey(deskModule, type, "list");
    const savedText = readPersisted(key) ?? "";
    const metaJson = JSON.stringify(metaBody);
    // What the UI may seed from: a dropped entry must not leave the panels
    // showing filters the core refused to apply.
    let savedForUi = savedText;
    let envelope = openList(loaded.module, type, deskModule, "list", metaJson, savedText);
    if (!envelope.ok && envelope.error.code === "saved" && savedText !== "") {
      // A persisted view the core cannot parse (older shape, hand-edited JSON)
      // must not brick the list: drop the entry and open with defaults once.
      removePersisted(key);
      savedForUi = "";
      envelope = openList(loaded.module, type, deskModule, "list", metaJson, "");
    }
    if (!envelope.ok) {
      setFailure(
        t("views.common.list_open_failed", [
          ["code", envelope.error.code],
          ["message", envelope.error.message],
        ]),
      );
      return;
    }

    const opened = envelope.value.handle;
    // The `openList` state exists in wasm even if this generation lost the
    // race. The lease closes it and leaves a newer load's slot untouched; a
    // stale generation must not paint or run effects against it.
    if (!lease.adopt(loaded.module, opened, stale())) {
      return;
    }
    setPersistKey(envelope.value.persist_key);
    setView(envelope.value.view);
    seedFromSaved(parseSavedView(savedForUi));
    // The core computed `persist_key`; if it ever disagrees with the mirrored
    // key, the saved view was read from the wrong entry. Warn instead of
    // silently loading the wrong list on top of the right one.
    if (envelope.value.persist_key !== key) {
      console.warn(
        `[desk] persist key mismatch: core=${envelope.value.persist_key} shell=${key}`,
      );
    }
    const scoped: ListHooks = {
      ...hooks,
      onEnvelope: (next) => {
        if (!stale()) {
          setPersistKey(next.persist_key);
          setView(next.view);
        }
      },
    };
    // Still the owner? The effects are the first dispatch into the handle.
    if (stale()) {
      lease.release(loaded.module, opened);
      return;
    }
    await runListEffects(
      loaded.module,
      opened,
      envelope.value.effects,
      envelope.value.generation,
      scoped,
    );
    if (stale()) {
      lease.release(loaded.module, opened);
    }
  };

  createTrackedEffect(
    on(
      () => [moduleName(), doctype()] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
    close();
  });

  const send = (command: ListCommand): Promise<void> | undefined => {
    const module = artifact();
    const target = lease.current();
    if (module === null || target === null) {
      return undefined;
    }
    return listCommand(module, target, command, hooks);
  };

  // ── Selection ───────────────────────────────────────────────────────────
  // `ListView.selected` is the checked set; the core prunes it against the
  // loaded rows, so the page never reconciles a second copy.
  const isSelected = (name: string) => name !== "" && selection().has(name);

  const toggleRow = (name: string, checked: boolean) => {
    if (name === "") {
      return;
    }
    void send({ SelectRow: { name, selected: checked } });
  };

  // ── Commands ────────────────────────────────────────────────────────────
  const applyFilters = (filters: ListFilter[]) => {
    setAdvanced(filters);
    void send({ SetFilters: filters });
  };

  const applyQuickFilters = (filters: ListFilter[]) => {
    setQuick(filters);
    void send({ SetQuickFilters: filters });
  };

  const clearFilters = () => {
    setAdvanced([]);
    setQuick([]);
    setSearch("");
    void send("ClearFiltering");
  };


  const toggleOnlyLiked = () => {
    void send({ SetOnlyLiked: !onlyLiked() });
  };

  const nextPage = () => {
    const current = view();
    if (
      current === null ||
      current.loading ||
      current.loading_more ||
      !current.has_more ||
      fetchingMore
    ) {
      return;
    }
    fetchingMore = true;
    const pending = send("NextPage");
    if (pending === undefined) {
      fetchingMore = false;
      return;
    }
    void pending.finally(() => {
      fetchingMore = false;
    });
  };

  // ── Export / print / copy ───────────────────────────────────────────────
  const selectedRows = (): Row[] => {
    const current = view();
    if (current === null) {
      return [];
    }
    return current.rows.map(asRow).filter((row) => isSelected(rowName(row)));
  };

  const exportRows = async (rows: readonly Row[]): Promise<void> => {
    const current = view();
    if (current === null) {
      return;
    }
    const { exportDocuments } = await import("@/lib/list-actions");
    const outcome = exportDocuments(doctype(), current.columns, rows);
    if (!outcome.ok) {
      pushToast(
        outcome.reason === "empty" ? "info" : "error",
        outcome.reason === "empty"
          ? tOr("components.list.export.empty", "Nothing to export")
          : tOr("components.list.export.failed", "The file could not be downloaded"),
      );
      return;
    }
    pushToast(
      "success",
      tOr("components.list.export.done", "Exported {count} documents", [
        ["count", String(outcome.count)],
      ]),
    );
  };

  // The view persists on every change (`persist_key` from the core); the Desk
  // has no separate "save view" button, so neither does this page.

  const filtered = () =>
    advanced().length > 0 || quick().length > 0 || onlyLiked() || search().trim() !== "";

  // The shell's bar belongs to the route: a list publishes its primary action
  // and menu exactly like a form does, so the global search and the personal
  // shortcuts step aside (`form-bar.tsx` is the shared bar registry). `null`
  // restores the default bar when the page leaves.
  const bar = useFormBar();

  /**
   * The view switcher, or `null` when there is nothing to switch to.
   *
   * `view_modes` semantics: the list is the index and the other modes come from
   * the DocType's capability flags. The Desk builds the control only when the
   * list has more than one entry (`top_bar/specs.rs:172-211`), and the list
   * route is always the `list` mode.
   */
  const switcher = createMemo<FormBarSwitcher | null>(() => {
    const modes = viewModes(meta(), moduleName(), doctype());
    if (modes.length <= 1) {
      return null;
    }
    const current = modes.find((mode) => mode.id === "list") ?? modes[0];
    if (current === undefined) {
      return null;
    }
    return { label: current.label, options: modes, current };
  });

  createTrackedEffect(() => {
    // A Single is edited by `FormPage`; publishing a collection bar here races
    // the form's bar and the last writer wins.
    if (bar === null || single()) {
      return;
    }
    const current = view();
    const selected = current?.selection_count ?? 0;
    const canNew = canCreate();
    const pageRows = (): Row[] => (view()?.rows ?? []).map(asRow);
    // The Desk's list bar: the reload icon and the export dropdown, then one
    // primary that is "New" when nothing is selected and the selection menu
    // when rows are checked (`TopBarAction::SelectionMenu`). The page body is
    // left with the filters and the table; it never grows a second toolbar.
    bar.publish({
      status: null,
      doctype: doctype(),
      saving: false,
      actions: [
        {
          icon: "refresh",
          label: tOr("views.common.reload", "Reload"),
          run: () => void send("Reload"),
        },
        ...(meta()?.allowImport === true
          ? [
              {
                icon: "upload" as const,
                label: tOr("views.list.import", "Import"),
                run: () => setImportOpen(true),
              },
            ]
          : []),
        // The server's own export affordance (`DynMeta.allow_export`): when the
        // doctype forbids it the action is not drawn at all, rather than drawn
        // and then rejected. The gate is re-read on every envelope.
        ...(meta()?.allowExport === true
          ? [
              {
                // One export control, two payloads: the loaded page or the
                // checked rows, both through `exportDocuments` so the CSV is
                // identical.
                icon: "download" as const,
                label: tOr("views.list.export", "Export"),
                menu: [
                  {
                    label: tOr("views.list.export_page", "Export page"),
                    run: () => void exportRows(pageRows()),
                  },
                  {
                    label: tOr("views.list.export_selection", "Export selection"),
                    disabled: selected === 0,
                    run: () => void exportRows(selectedRows()),
                  },
                ],
              },
            ]
          : []),
      ],
      switcher: switcher(),
      primary: canNew
        ? selected > 0
          ? {
              label:
                selected === 1
                  ? tOr("views.list.selection_one", "1 action")
                  : tOr("views.list.selection_many", "{count} actions", [
                      ["count", String(selected)],
                    ]),
              disabled: false,
              menu: [
                {
                  label: tOr("views.list.bulk_edit", "Bulk edit"),
                  run: () => setBulkUpdateOpen(true),
                },
                {
                  label: tOr("views.common.delete", "Delete"),
                  destructive: true,
                  run: () => {
                    setBulkBatch(selected);
                    void send("StartBulk");
                  },
                },
              ],
            }
          : {
              label: tOr("views.common.new", "New"),
              icon: "plus" as const,
              disabled: false,
              run: () => void navigate(documentPath(moduleName(), doctype(), "new")),
            }
        : null,
      groups: [],
    });
  });
  onCleanup(() => bar?.publish(null));

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <Show when={!single()} fallback={<FormPage />}>
    <section
      aria-label={meta()?.name ?? doctype()}
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
    >

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => <ErrorBanner message={message()} onRetry={() => void load()} />}
      </Show>

      {/* The first load has no view yet: the skeleton owns the surface so the
          page does not jump from blank to a full table. */}
      <Show when={view() === null && failure() === null && missing() === null}>
        <ListSkeleton />
      </Show>

      <Show when={view()}>
        {(current) => (
          <>
            <div class="rounded-2xl border border-border/80 bg-card p-3 shadow-[var(--shadow-soft)]">
              <ListToolbar
                view={current()}
                allColumns={allColumns()}
                filters={advanced()}
                quickFilters={quick()}
                quickFields={quickFields()}
                filterFields={filterFields()}
                onApplyFilters={applyFilters}
                onClearFilters={clearFilters}
                onQuickFilters={applyQuickFilters}
                onSort={(field, desc) => void send({ SortBy: { field, desc } })}
                onToggleColumn={(fieldname, visible) =>
                  void send({ ToggleColumn: { fieldname, visible } })
                }
                onResetColumns={() => void send("ResetColumns")}
              />
            </div>

            <Show when={current().bulk_running}>
              <BulkRunningBanner
                progress={projection().bulkProgress}
                fallbackTotal={bulkBatch()}
              />
            </Show>

            {/* The core projects the failure as a catalogue key; the banner
                shows that key (translated) instead of guessing a reason. */}
            <Show when={projection().bulkFailure}>
              {(message) => <BulkFailureBanner message={message()} />}
            </Show>

            <Show when={projection().bulkFailure === null ? current().error : null}>
              {(message) => (
                <ErrorBanner message={message()} onRetry={() => void send("Reload")} />
              )}
            </Show>

            <div class="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/80 bg-card shadow-[var(--shadow-soft)]">
              <ListTable
                view={current()}
                module={moduleName()}
                doctype={doctype()}
                titleField={meta()?.titleField ?? "name"}
                selected={selection()}
                engagement={engagement()}
                likePending={likePending()}
                filtered={filtered()}
                onlyLiked={onlyLiked()}
                canCreate={canCreate()}
                onNearEnd={nextPage}
                onSort={(field) => void send({ ToggleSort: { field } })}
                onSelectAll={(checked) => void send({ SelectAllVisible: checked })}
                onSelectRow={toggleRow}
                onToggleLike={(name) => void toggleLike(name)}
                onToggleOnlyLiked={toggleOnlyLiked}
                onOpen={(name) => void navigate(documentPath(moduleName(), doctype(), name))}
                onCreate={() => void navigate(documentPath(moduleName(), doctype(), "new"))}
                onClearFilters={clearFilters}
                onLoadMore={nextPage}
              />
            </div>
          </>
        )}
      </Show>

      <Loading fallback={null}>
        <Show when={meta()}>
          {(current) => (
            <>
              <Show when={importOpen()}>
                <DataImportDialog
                  open={importOpen()}
                  doctype={doctype()}
                  meta={current()}
                  onClose={() => setImportOpen(false)}
                  onImported={() => void send("Reload")}
                />
              </Show>
              <Show when={bulkUpdateOpen()}>
                <BulkUpdateDialog
                  open={bulkUpdateOpen()}
                  doctype={doctype()}
                  names={view()?.selected ?? []}
                  meta={current()}
                  onClose={() => setBulkUpdateOpen(false)}
                  onUpdated={() => void send("Reload")}
                />
              </Show>
            </>
          )}
        </Show>

        <Show when={view()?.bulk_confirm === true}>
          <BulkDeleteDialog
            open={true}
            count={view()?.selection_count ?? 0}
            onCancel={() => void send("CancelBulk")}
            onConfirm={() => void send("ConfirmBulk")}
          />
        </Show>
      </Loading>
    </section>
    </Show>
  );
}

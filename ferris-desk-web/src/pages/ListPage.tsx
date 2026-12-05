/**
 * The list page: the route's top bar and the paint.
 *
 * The state machine — metadata, `list_open`, effects, commands, filters and the
 * persisted view — lives in `pages/list/use-list-view.ts`; the widgets live in
 * `components/list/`. This module only publishes the bar (reload, import,
 * export, the selection menu, the view switcher and the DocType's declared
 * actions) and paints the table.
 */

import { useNavigate } from "@solidjs/router";
import { createMemo, createTrackedEffect, lazy, Loading, onCleanup, Show } from "solid-js";

import { useSession } from "@/app/session";
import { tOr } from "@/app/text";
import { MissingArtifact } from "@/components/MissingArtifact";
import { useFormBar, type FormBarSwitcher } from "@/components/form/form-bar";
import { BulkFailureBanner, BulkRunningBanner, ErrorBanner } from "@/components/list/ListBanners";
import { ListSkeleton, ListTable } from "@/components/list/ListTable";
import { ListToolbar } from "@/components/list/ListToolbar";
import { createListEngagement } from "@/components/list/use-engagement";
import {
  useActionRunner,
  type ActionFacts,
  type ActionSurface,
} from "@/lib/action-runner";
import { collectionActionBar } from "@/lib/collection-actions";
import {
  collectionFacts,
  collectionSurface,
  rowActionSurface,
} from "@/lib/collection-surface";
import { visibleActions, type DeclaredAction } from "@/lib/form-doctype";
import { viewModes } from "@/lib/list-views";
import { asRow, documentPath, type Row } from "@/lib/rows";
import { useListView } from "@/pages/list/use-list-view";
import { useCustomPermissions } from "@/lib/custom-permissions";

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
  const navigate = useNavigate();
  const session = useSession();
  // The one runner the shell provides: the list's bar, its row menus and the
  // confirmation/parameter dialogs all execute through it.
  const runner = useActionRunner();
  const {
    moduleName,
    doctype,
    meta,
    metaRaw,
    artifact,
    view,
    projection,
    selection,
    onlyLiked,
    allColumns,
    quickFields,
    filterFields,
    canCreate,
    canDelete,
    canWrite,
    failure,
    missing,
    advanced,
    quick,
    search,
    bulkBatch,
    setBulkBatch,
    importOpen,
    setImportOpen,
    bulkUpdateOpen,
    setBulkUpdateOpen,
    single,
    load,
    send,
    applyFilters,
    applyQuickFilters,
    applySearch,
    clearFilters,
    toggleOnlyLiked,
    setPage,
    setPageSize,
    toggleRow,
    selectedRows,
    exportRows,
    exportFiltered,
    filtered,
  } = useListView();

  const { engagement, likePending, toggleLike } = createListEngagement(
    doctype,
    () => view()?.rows ?? [],
  );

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

  /**
   * The facts the action rules evaluate against.
   *
   * The list has no document lifecycle, so only the session identity, the
   * DocType's write/create/delete affordances and the checked count are live;
   * everything else keeps the collection defaults (`is_new`/`is_dirty` false).
   */
  const customPermissions = useCustomPermissions(doctype);
  const facts = createMemo<ActionFacts>(() =>
    collectionFacts({
      roles: session.user()?.roles ?? [],
      customPermissions: customPermissions(),
      canWrite: canWrite(),
      canCreate: canCreate(),
      canDelete: canDelete(),
      selectionCount: view()?.selection_count ?? 0,
    }),
  );

  /** A method may have changed rows; a route/widget has already left the page. */
  const refreshList = () => void send("Reload");

  /**
   * The surface a collection action receives: the checked names, the applied
   * advanced + quick filters, and the list artifact that evaluates `requires`,
   * `visible_if` and `enabled_if` (fail-open until it loads).
   */
  const surface = createMemo<ActionSurface>(() =>
    collectionSurface({
      doctype: doctype(),
      facts: facts(),
      artifact: artifact(),
      selection: projection().selected,
      filters: [...advanced(), ...quick()],
      navigate: (href) => void navigate(href),
      onRefreshList: refreshList,
    }),
  );

  /** The declared rows the DocType also offers in each row's own menu. */
  const rowActions = createMemo(() =>
    visibleActions(metaRaw()).filter(
      (action) =>
        action.rowAction &&
        action.target === "document" &&
        (action.context === "document" || action.context === "both"),
    ),
  );

  /**
   * One row's surface: its `name` and values, a zero selection and the row's
   * column types, so `doc.status` keeps its declared `Check`/numeric type.
   */
  const rowSurface = (row: Row): ActionSurface =>
    rowActionSurface({
      doctype: doctype(),
      facts: facts(),
      artifact: artifact(),
      doc: row,
      columns: view()?.columns ?? [],
      navigate: (href) => void navigate(href),
      onRefreshList: refreshList,
    });

  const runRowAction = (action: DeclaredAction, row: Row): void => {
    void runner.run(action, rowSurface(row));
  };

  const rowActionEnabled = (action: DeclaredAction, row: Row): boolean =>
    runner.available(action, rowSurface(row));

  createTrackedEffect(() => {
    // A Single is edited by `FormPage`; publishing a collection bar here races
    // the form's bar and the last writer wins.
    if (bar === null || single()) {
      return;
    }
    const current = view();
    const selected = current?.selection_count ?? 0;
    const canNew = canCreate();
    const canErase = canDelete();
    const canEdit = canWrite();
    const pageRows = (): Row[] => (view()?.rows ?? []).map(asRow);
    // The Desk's list bar: the reload icon and the export dropdown, then one
    // primary that is "New" when nothing is selected and the selection menu
    // when rows are checked (`TopBarAction::SelectionMenu`). The page body is
    // left with the filters and the table; it never grows a second toolbar.
    const pagePrimary =
      selected > 0
        ? canEdit || canErase
          ? {
              label:
                selected === 1
                  ? tOr("views.list.selection_one", "1 action")
                  : tOr("views.list.selection_many", "{count} actions", [
                      ["count", String(selected)],
                    ]),
              disabled: false,
              menu: [
                ...(canEdit
                  ? [
                      {
                        label: tOr("views.list.bulk_edit", "Bulk edit"),
                        run: () => setBulkUpdateOpen(true),
                      },
                    ]
                  : []),
                ...(canErase
                  ? [
                      {
                        label: tOr("views.common.delete", "Delete"),
                        destructive: true,
                        run: () => {
                          setBulkBatch(selected);
                          void send("StartBulk");
                        },
                      },
                    ]
                  : []),
              ],
            }
          : null
        : canNew
          ? {
              label: tOr("views.common.new", "New"),
              icon: "plus" as const,
              disabled: false,
              run: () => void navigate(documentPath(moduleName(), doctype(), "new")),
            }
          : null;
    const actionParts = collectionActionBar({
      actions: visibleActions(metaRaw()),
      surface: surface(),
      runner,
      hasPrimary: pagePrimary !== null,
    });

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
                // Three export surfaces: the filtered set from the server, and
                // the page/selection the browser already holds.
                icon: "download" as const,
                label: tOr("views.list.export", "Export"),
                menu: [
                  {
                    label: tOr(
                      "views.list.export_filtered_csv",
                      "Export filtered (CSV)",
                    ),
                    run: () => void exportFiltered("csv"),
                  },
                  {
                    label: tOr(
                      "views.list.export_filtered_json",
                      "Export filtered (JSON)",
                    ),
                    run: () => void exportFiltered("json"),
                  },
                  {
                    label: tOr("views.list.export_page", "Export page"),
                    run: () => void exportRows(pageRows()),
                  },
                  // With nothing checked there is no selection to export: the
                  // row is absent, not drawn inert.
                  ...(selected === 0
                    ? []
                    : [
                        {
                          label: tOr(
                            "views.list.export_selection",
                            "Export selection",
                          ),
                          run: () => void exportRows(selectedRows()),
                        },
                      ]),
                ],
              },
            ]
          : []),
      ],
      switcher: switcher(),
      // Same policy as every collection view: context, placement and target
      // are filtered against this surface, the runner refines the rules, and
      // the server reauthorizes the call. A declared primary only takes the
      // slot when the page's own selection/New primary is absent.
      primary: pagePrimary ?? actionParts.primary,
      buttons: actionParts.buttons,
      groups: actionParts.groups,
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
                search={search()}
                onApplyFilters={applyFilters}
                onClearFilters={clearFilters}
                onQuickFilters={applyQuickFilters}
                onSearch={applySearch}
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
                submittable={meta()?.isSubmittable ?? false}
                selected={selection()}
                engagement={engagement()}
                likePending={likePending()}
                filtered={filtered()}
                onlyLiked={onlyLiked()}
                canCreate={canCreate()}
                onPage={setPage}
                onPageSize={setPageSize}
                onSort={(field) => void send({ ToggleSort: { field } })}
                onSelectAll={(checked) => void send({ SelectAllVisible: checked })}
                onSelectRow={toggleRow}
                onToggleLike={(name) => void toggleLike(name)}
                onToggleOnlyLiked={toggleOnlyLiked}
                onOpen={(name) => void navigate(documentPath(moduleName(), doctype(), name))}
                onCreate={() => void navigate(documentPath(moduleName(), doctype(), "new"))}
                onClearFilters={clearFilters}
                rowActions={rowActions()}
                rowActionEnabled={rowActionEnabled}
                onRowAction={runRowAction}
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

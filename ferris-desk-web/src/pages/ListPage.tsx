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
 * Three things `ListView` does not expose are mirrored here, always as an
 * *editor* copy while the core stays authoritative (see the README):
 *
 * 1. the selected names (only the count and `all_page_checked` travel);
 * 2. the applied filters and quick rows (the view only carries rows, order and
 *    columns), needed to seed the panels and to write "save view";
 * 3. the bulk failure count (`BulkProgress::failure_key` is not in the view),
 *    inferred from the selection the core keeps after `BulkFinished`.
 */

import { A, useNavigate, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, onCleanup, on, Show } from "solid-js";

import { useSession } from "@/app/session";
import { tOr } from "@/app/text";
import { MissingArtifact } from "@/components/MissingArtifact";
import { BulkFailureBanner, BulkRunningBanner, ErrorBanner, type BulkReport } from "@/components/list/ListBanners";
import { BulkDeleteDialog } from "@/components/list/ListDialogs";
import { ListIcon } from "@/components/list/icons";
import { ListTable } from "@/components/list/ListTable";
import { ListToolbar, SelectionBar } from "@/components/list/ListToolbar";
import { createListEngagement } from "@/components/list/use-engagement";
import { Button } from "@/components/ui/button";
import {
  apiGet,
  errorText,
  listCommand,
  pushToast,
  readPersisted,
  removePersisted,
  runListEffects,
  viewKey,
  type ListHooks,
} from "@/lib/effects";
import { copyDocumentLink, exportDocuments, printDocument, saveListView } from "@/lib/list-actions";
import { parseSavedView } from "@/lib/list-filters";
import {
  canCreate as metaCanCreate,
  filterFields as readFilterFields,
  listColumns,
  readListMeta,
  standardFilterFields,
} from "@/lib/list-meta";
import { isSingle } from "@/lib/meta";
import FormPage from "@/pages/FormPage";
import { asRow, documentPath, rowName, type Row } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, openList, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListCommand, ListFilter, ListView, SavedViewState } from "@/types/bridge";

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
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [advanced, setAdvanced] = createSignal<ListFilter[]>([]);
  const [quick, setQuick] = createSignal<ListFilter[]>([]);
  const [onlyLiked, setOnlyLiked] = createSignal(false);
  const [persistKey, setPersistKey] = createSignal<string | null>(null);
  const [bulkBatch, setBulkBatch] = createSignal(0);
  const [bulkReport, setBulkReport] = createSignal<BulkReport | null>(null);
  // A Single has no list: the one document is edited in place (list_view.rs).
  const [single, setSingle] = createSignal(false);

  let handle: number | null = null;
  let disposed = false;
  let fetchingMore = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;
  let bulkWasRunning = false;
  let bulkOutcome: { failed: number; total: number } | null = null;

  const meta = createMemo(() => (metaRaw() === null ? null : readListMeta(metaRaw())));
  const allColumns = createMemo(() => listColumns(meta()));
  const quickFields = createMemo(() => standardFilterFields(meta()));
  const filterFields = createMemo(() => readFilterFields(meta()));
  const canCreate = createMemo(() => metaCanCreate(meta(), session.user()?.roles ?? []));
  const canPrint = createMemo(() => meta()?.allowPrint === true);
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
      if (module !== null && handle !== null) {
        void listCommand(module, handle, "Reload", hooks);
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
    const module = artifact();
    if (module !== null && handle !== null) {
      module.list_close(handle);
    }
    handle = null;
  };

  /** Seed the editor copies from the entry the core restored. */
  const seedFromSaved = (saved: SavedViewState | null): void => {
    setAdvanced(saved?.filters ?? []);
    const valid = new Set(quickFields().map((field) => field.fieldname));
    // The core prunes a quick row whose field is no longer a standard filter;
    // seeding an invisible row would keep narrowing the list with no control.
    setQuick((saved?.extra.quick_filters ?? []).filter((filter) => valid.has(filter.field)));
    setOnlyLiked(false);
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const deskModule = moduleName();
    const type = doctype();
    if (type === "") {
      setFailure("The route does not name a DocType.");
      return;
    }

    close();
    setFailure(null);
    setMissing(null);
    setView(null);
    setMetaRaw(null);
    setSelected(new Set<string>());
    setAdvanced([]);
    setQuick([]);
    setOnlyLiked(false);
    setBulkReport(null);
    setBulkBatch(0);
    bulkOutcome = null;
    bulkWasRunning = false;

    const loaded = await loadDesk("list");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    setArtifact(loaded.module);

    const metaOutcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(type)}`);
    if (stale()) {
      return;
    }
    if (!metaOutcome.ok || metaOutcome.status < 200 || metaOutcome.status >= 300) {
      setFailure(errorText(metaOutcome, `Could not load the metadata of ${type}`));
      return;
    }
    if (isSingle(metaOutcome.body)) {
      // The Desk has no list for a Single: its one document is edited in place
      // at `/desk/:module/:doctype`, the same URL `list_view.rs` serves.
      setSingle(true);
      return;
    }
    setMetaRaw(metaOutcome.body);

    const key = viewKey(deskModule, type, "list");
    const savedText = readPersisted(key) ?? "";
    const metaJson = JSON.stringify(metaOutcome.body);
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
      setFailure(`Could not open the list (${envelope.error.code}): ${envelope.error.message}`);
      return;
    }

    handle = envelope.value.handle;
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
    await runListEffects(
      loaded.module,
      envelope.value.handle,
      envelope.value.effects,
      envelope.value.generation,
      scoped,
    );
  };

  createEffect(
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
    if (module === null || handle === null) {
      return undefined;
    }
    return listCommand(module, handle, command, hooks);
  };

  // ── Selection ───────────────────────────────────────────────────────────
  // `ListView` exposes the count and "every loaded row is checked", so the
  // mirror is reconciled from those two facts; every command still carries the
  // name and the core decides.
  createEffect(() => {
    const current = view();
    if (current === null) {
      return;
    }
    if (current.selection_count === 0) {
      if (selected().size !== 0) {
        setSelected(new Set<string>());
      }
      return;
    }
    if (current.all_page_checked) {
      setSelected(
        new Set(
          current.rows.map((row) => rowName(asRow(row))).filter((name) => name !== ""),
        ),
      );
    }
  });

  // After a bulk delete the core keeps the failures selected and reloads. The
  // failed names are exactly the ones still on the reloaded page, so dropping
  // every other checked name is the honest reconciliation; the report carries
  // the count the dialog opened with and the selection the core kept.
  createEffect(() => {
    const current = view();
    if (current === null) {
      return;
    }
    if (current.bulk_running) {
      bulkWasRunning = true;
      return;
    }
    if (bulkWasRunning) {
      bulkWasRunning = false;
      bulkOutcome = { failed: current.selection_count, total: bulkBatch() };
      // `BulkFinished` starts the reload in the same command, so the usual case
      // is "wait for the answer"; if the answer already landed by the time the
      // effect runs, the reconciliation below can happen right away.
      if (current.loading) {
        return;
      }
    }
    if (bulkOutcome === null) {
      return;
    }
    const page = new Set(
      current.rows.map((row) => rowName(asRow(row))).filter((name) => name !== ""),
    );
    const kept = [...selected()].filter((name) => page.has(name));
    const report = bulkOutcome;
    bulkOutcome = null;
    setSelected(new Set(kept));
    setBulkReport(report.failed === 0 ? null : { ...report, names: kept });
  });

  const isSelected = (name: string) => name !== "" && selected().has(name);

  const toggleRow = (name: string, checked: boolean) => {
    if (name === "") {
      return;
    }
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(name);
      } else {
        next.delete(name);
      }
      return next;
    });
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
    setOnlyLiked(false);
    void send("ClearFiltering");
  };

  const toggleOnlyLiked = () => {
    const next = !onlyLiked();
    setOnlyLiked(next);
    void send({ SetOnlyLiked: next });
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

  const exportRows = (rows: readonly Row[]): void => {
    const current = view();
    if (current === null) {
      return;
    }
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

  const printRow = async (name: string): Promise<void> => {
    const outcome = await printDocument(doctype(), name);
    if (outcome.ok) {
      return;
    }
    pushToast(
      "error",
      outcome.reason === "open"
        ? tOr("components.print.blocked", "The print view could not be opened")
        : outcome.message,
    );
  };

  const copyLink = async (name: string): Promise<void> => {
    const copied = await copyDocumentLink(moduleName(), doctype(), name);
    pushToast(
      copied ? "success" : "error",
      copied
        ? tOr("components.list.row.link_copied", "Link copied")
        : tOr("components.list.row.copy_failed", "Could not copy the link"),
    );
  };

  // ── Saved view ──────────────────────────────────────────────────────────
  const saveView = (): void => {
    const current = view();
    if (current === null) {
      return;
    }
    const key = persistKey() ?? viewKey(moduleName(), doctype(), "list");
    const declared = allColumns().map((column) => column.fieldname);
    const visible = current.columns.map((column) => column.fieldname);
    const allVisible =
      declared.length > 0 &&
      visible.length === declared.length &&
      declared.every((fieldname) => visible.includes(fieldname));
    saveListView(key, {
      filters: advanced(),
      quickFilters: quick(),
      search: "",
      orderBy: current.order,
      visibleColumns: allVisible ? null : visible,
    });
    pushToast("success", tOr("components.list.view.saved", "View saved"));
  };

  const filtered = () => advanced().length > 0 || quick().length > 0 || onlyLiked();

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <Show when={!single()} fallback={<FormPage />}>
    <section aria-labelledby="list-title" class="flex min-w-0 flex-col gap-3">
      <header class="flex flex-wrap items-center gap-3">
        <div class="min-w-0">
          <h1 id="list-title" class="m-0 text-xl font-semibold tracking-tight">
            {meta()?.name ?? doctype()}
          </h1>
          <p class="m-0 text-sm text-muted-foreground">
            {moduleName()} · {tOr("desk.breadcrumb.list", "List")}
            <Show when={view()}>
              {(current) => (
                <span>
                  {" · "}
                  {tOr("views.common.documents", "{count} documents", [
                    ["count", String(current().total)],
                  ])}
                </span>
              )}
            </Show>
          </p>
        </div>
        <div class="ms-auto flex flex-wrap items-center gap-2">
          <Show when={canCreate()}>
            <A
              class={[
                "ferris-button ferris-button--default inline-flex h-9 items-center",
                "justify-center gap-2 rounded-md px-4 text-sm font-medium shadow-xs",
                "max-md:h-10",
              ].join(" ")}
              href={documentPath(moduleName(), doctype(), "new")}
            >
              <ListIcon name="plus" class="size-4" />
              {tOr("views.common.new", "New")}
            </A>
          </Show>
        </div>
      </header>

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => <ErrorBanner message={message()} onRetry={() => void load()} />}
      </Show>

      <Show when={view()}>
        {(current) => (
          <>
            <ListToolbar
              view={current()}
              allColumns={allColumns()}
              filters={advanced()}
              quickFilters={quick()}
              quickFields={quickFields()}
              filterFields={filterFields()}
              onlyLiked={onlyLiked()}
              onApplyFilters={applyFilters}
              onClearFilters={clearFilters}
              onQuickFilters={applyQuickFilters}
              onToggleOnlyLiked={toggleOnlyLiked}
              onSort={(field, desc) => void send({ SortBy: { field, desc } })}
              onToggleColumn={(fieldname, visible) =>
                void send({ ToggleColumn: { fieldname, visible } })
              }
              onResetColumns={() => void send("ResetColumns")}
              onExportPage={() => exportRows(current().rows.map(asRow))}
              onExportSelection={() => exportRows(selectedRows())}
              onReload={() => void send("Reload")}
              onSaveView={saveView}
            />

            <SelectionBar
              count={current().selection_count}
              running={current().bulk_running}
              onClear={() => void send("ClearSelection")}
              onDelete={() => {
                setBulkReport(null);
                setBulkBatch(current().selection_count);
                void send("StartBulk");
              }}
            />

            <Show when={current().bulk_running}>
              <BulkRunningBanner total={bulkBatch()} />
            </Show>

            <Show when={bulkReport()}>
              {(report) => (
                <BulkFailureBanner report={report()} onClose={() => setBulkReport(null)} />
              )}
            </Show>

            <Show when={current().error}>
              {(message) => (
                <ErrorBanner message={message()} onRetry={() => void send("Reload")} />
              )}
            </Show>

            <ListTable
              view={current()}
              module={moduleName()}
              doctype={doctype()}
              titleField={meta()?.titleField ?? "name"}
              selected={selected()}
              engagement={engagement()}
              likePending={likePending()}
              filtered={filtered()}
              canCreate={canCreate()}
              canPrint={canPrint()}
              onNearEnd={nextPage}
              onSort={(field) => void send({ ToggleSort: { field } })}
              onSelectAll={(checked) => void send({ SelectAllVisible: checked })}
              onSelectRow={toggleRow}
              onToggleLike={(name) => void toggleLike(name)}
              onPrint={(name) => void printRow(name)}
              onCopyLink={(name) => void copyLink(name)}
              onOpen={(name) => void navigate(documentPath(moduleName(), doctype(), name))}
              onCreate={() => void navigate(documentPath(moduleName(), doctype(), "new"))}
              onClearFilters={clearFilters}
              onLoadMore={nextPage}
            />
          </>
        )}
      </Show>

      <BulkDeleteDialog
        open={view()?.bulk_confirm ?? false}
        count={view()?.selection_count ?? 0}
        onCancel={() => void send("CancelBulk")}
        onConfirm={() => void send("ConfirmBulk")}
      />
    </section>
    </Show>
  );
}

/**
 * The list page's state machine: metadata -> `list_open` -> effects -> commands.
 *
 * The core owns the query, the order, the columns, the selection and the
 * paging. This hook paints nothing: it reads the DocType metadata, opens the
 * list handle, seeds the filter editor copies and dispatches every command
 * (sorting, paging, filters, columns, selection, bulk delete). The page keeps
 * the top-bar registry and the JSX; the widgets live in `components/list/`.
 *
 * The selected names, the page size, "only my favourites" and the bulk progress
 * all travel in `ListView` (`selected`, `page_size`, `only_liked`,
 * `bulk_progress`, `bulk_failure`); `listProjection` only tolerates a stale wasm
 * artifact. The applied filters and quick rows stay here because the view does
 * not carry them: they seed the panels and write "save view".
 */

import { on } from "@/lib/solid-compat";

import { useNavigate, useParams } from "@solidjs/router";
import { createMemo, createSignal, createTrackedEffect, onCleanup } from "solid-js";

import { useSession } from "@/app/session";
import { t, tOr } from "@/app/text";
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
import { parseSavedView, withoutSavedSearch } from "@/lib/list-filters";
import { loadMeta } from "@/lib/meta-cache";
import { listProjection } from "@/lib/list-projection";
import {
  canCreate as metaCanCreate,
  canDelete as metaCanDelete,
  canWrite as metaCanWrite,
  filterFields as readFilterFields,
  listColumns,
  readListMeta,
  standardFilterFields,
} from "@/lib/list-meta";
import { isSingle } from "@/lib/meta";
import { asRow, rowName, type Row } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, openList, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListCommand, ListFilter, ListView, SavedViewState } from "@/types/bridge";

export function useListView() {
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
  const canDelete = createMemo(() => metaCanDelete(meta(), session.user()?.roles ?? []));
  const canWrite = createMemo(() => metaCanWrite(meta(), session.user()?.roles ?? []));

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

  const close = (): void => {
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

  const load = async (): Promise<void> => {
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
    const savedText = withoutSavedSearch(readPersisted(key) ?? "");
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

  const applySearch = (term: string) => {
    setSearch(term);
    void send({ SetSearch: term });
  };

  const setPage = (page: number) => {
    if (!Number.isFinite(page) || page < 0) {
      return;
    }
    void send({ SetPage: Math.trunc(page) });
  };

  const setPageSize = (size: number) => {
    if (!Number.isFinite(size) || size <= 0) {
      return;
    }
    void send({ SetPageSize: Math.trunc(size) });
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

  /**
   * Export the filtered set from the server.
   *
   * The page/selection export above is client-side and deliberately small; this
   * one sends the core's applied filters, search and order to
   * `GET /api/data/export/{doctype}`, which pages the whole matching set and
   * authorizes every row. No second `fetch` is introduced: `list-actions` uses
   * the shared transport.
   */
  const exportFiltered = async (format: "csv" | "json"): Promise<void> => {
    const current = view();
    if (current === null) {
      return;
    }
    const { exportFiltered: runExport, exportFilteredAsJob } = await import(
      "@/lib/list-actions"
    );
    const input = {
      format,
      filters: [...advanced(), ...quick()],
      search: search(),
      orderBy: current.order,
      limit: 10_000,
    };

    // The background job is the primary path: it returns at once, reports
    // progress and streams the download, so a large filtered set never holds
    // the page on a request. A server without a queue falls back to the
    // synchronous export rather than failing the action.
    let announced = false;
    const outcome = await exportFilteredAsJob(doctype(), input, (progress) => {
      if (!announced && progress.state === "running") {
        announced = true;
        pushToast(
          "info",
          tOr(
            "components.list.export.queued",
            "Exporting in the background…",
          ),
        );
      }
    });
    if (outcome.ok) {
      pushToast(
        "success",
        tOr("components.list.export.filtered_done", "The filtered set was exported."),
      );
      return;
    }
    if (!outcome.unavailable) {
      pushToast("error", outcome.message);
      return;
    }
    const fallback = await runExport(doctype(), input);
    if (!fallback.ok) {
      pushToast("error", fallback.message);
      return;
    }
    pushToast(
      "success",
      tOr("components.list.export.filtered_done", "The filtered set was exported."),
    );
  };

  // The view persists on every change (`persist_key` from the core); the Desk
  // has no separate "save view" button, so neither does this page.

  const filtered = () =>
    advanced().length > 0 || quick().length > 0 || onlyLiked() || search().trim() !== "";

  return {
    moduleName,
    doctype,
    meta,
    /** The raw `DynMeta` payload: the bar reads declared actions from it. */
    metaRaw,
    /** The `list` artifact, so the bar can evaluate action rules with it. */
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
  };
}

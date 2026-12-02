/**
 * The saved-report controller: everything `SavedReportsSection` does except
 * paint it.
 *
 * It owns the list (fetch, selection, delete), the builder's open state and the
 * run/export paths for the three executable types:
 *
 * * `List Report` — parses the versioned definition in `Report.query` and calls
 *   the generic list endpoint (`lib/report-builder.ts`).
 * * `Query Report` — the server owns the SQL. The controller reads the
 *   definition and its declared filters from `GET /api/report/{name}`, keeps
 *   one value per filter and posts them to `POST /api/report/{name}/run`
 *   (`lib/query-report.ts`).
 * * `Script Report` — the server owns a Rhai script and declares its filters in
 *   `Report.filters`. The controller reads that declaration from the same
 *   definition route, paints one control per filter, validates the required
 *   ones locally and posts the values to `/api/report/{name}/run`. A script
 *   that declares no filters keeps running as soon as it is selected. Export
 *   goes through the server's CSV route too; the script never leaves the
 *   server.
 *
 * `Custom Report` is listed and never run.
 *
 * `disposed` and the two tokens keep a late answer from painting over a newer
 * DocType, selection or run.
 */

import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";

import { useSession } from "@/app/session";
import { tOr } from "@/app/text";
import {
  definitionErrorText,
  requiredFilterText,
} from "@/components/collections/report/report-text";
import type { JsonValue } from "@/types/bridge";
import { pushToast } from "@/lib/effects";
import { canDelete, canWrite, readListMeta } from "@/lib/list-meta";
import {
  fetchQueryReport,
  missingDeclaredFilters,
  queryReportDefaults,
  queryReportFields,
  queryReportPayload,
  runQueryReport,
  type QueryReportDefinition,
} from "@/lib/query-report";
import { exportSavedReport } from "@/lib/report-export";
import type { ReportColumn } from "@/lib/report";
import {
  cancelPreparedReport,
  fetchPreparedPage,
  fetchPreparedReport,
  prepareReport,
  type PreparedReport,
} from "@/lib/prepared-report";
import {
  isGroupedReport,
  isListReport,
  isQueryReport,
  isScriptReport,
  parseReportDefinition,
  reportAggregateRequest,
  reportListRequest,
  type ReportExportFormat,
  type SavedReport,
} from "@/lib/report-builder";
import {
  reportDefinitionColumns,
  reportDefinitionFields,
  reportDefinitionGroupFields,
} from "@/lib/report-columns";
import {
  deleteSavedReport,
  fetchDocTypeMeta,
  fetchReportAggregate,
  fetchReportMeta,
  fetchReportRows,
  fetchSavedReports,
} from "@/lib/report-builder-data";

export interface SavedReportsSectionProps {
  doctype: string;
  /** The raw `DynMeta` the page already fetched, if it has landed. */
  meta: unknown;
  /** Bumped by the shell's Reload action while a saved report is active. */
  refreshToken: number;
  onActiveChange: (active: boolean) => void;
}

export function useSavedReports(props: SavedReportsSectionProps) {
  const session = useSession();

  const [reports, setReports] = createSignal<SavedReport[]>([]);
  const [reportsLoading, setReportsLoading] = createSignal(true);
  const [reportsFailure, setReportsFailure] = createSignal<string | null>(null);
  const [reportMeta, setReportMeta] = createSignal<unknown>(null);
  /** Metadata fetched here when the page's own copy has not landed yet. */
  const [localMeta, setLocalMeta] = createSignal<unknown>(null);
  const [selected, setSelected] = createSignal<SavedReport | null>(null);
  const [columns, setColumns] = createSignal<ReportColumn[]>([]);
  const [rows, setRows] = createSignal<JsonValue[]>([]);
  const [total, setTotal] = createSignal(0);
  /** Aggregates over the whole grouped scan, keyed by alias. */
  const [totals, setTotals] = createSignal<Record<string, JsonValue> | null>(null);
  /** The current List Report ran through the grouped aggregate endpoint. */
  const [grouped, setGrouped] = createSignal(false);
  /** Source rows the grouped scan covered (the group count is `total`). */
  const [scanned, setScanned] = createSignal(0);
  /** The grouped answer hit the scan/group bound. */
  const [truncated, setTruncated] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [definitionError, setDefinitionError] = createSignal<string | null>(null);
  const [builderOpen, setBuilderOpen] = createSignal(false);
  /** The List Report being edited; `null` while creating a new one. */
  const [editing, setEditing] = createSignal<SavedReport | null>(null);
  const [deletingName, setDeletingName] = createSignal<string | null>(null);
  /** The selected Query Report's definition (never its SQL). */
  const [queryDefinition, setQueryDefinition] = createSignal<QueryReportDefinition | null>(null);
  /** One control value per declared filter. */
  const [queryValues, setQueryValues] = createSignal<Record<string, string>>({});
  /** Whether the current values have been sent to the runner. */
  const [queryHasRun, setQueryHasRun] = createSignal(false);
  /** The prepared run the current view is following, if any. */
  const [prepared, setPrepared] = createSignal<PreparedReport | null>(null);
  /** A prepare request or its poll is in flight; the UI stays interactive. */
  const [preparing, setPreparing] = createSignal(false);
  const [preparedPage, setPreparedPage] = createSignal(1);
  const [preparedPages, setPreparedPages] = createSignal(0);

  let disposed = false;
  let reportsToken = 0;
  let runToken = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  /** How often the prepared run's status is read while it is not terminal. */
  const PREPARED_POLL_MS = 1500;

  const stopPreparedPolling = (): void => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  /** Forget the followed run and stop its poll; the server-side job keeps going. */
  const resetPrepared = (): void => {
    stopPreparedPolling();
    setPrepared(null);
    setPreparing(false);
    setPreparedPage(1);
    setPreparedPages(0);
  };

  const effectiveMeta = () =>
    reportDefinitionFields(props.meta).length > 0 ? props.meta : localMeta();
  const fields = createMemo(() => reportDefinitionFields(effectiveMeta()));
  const fieldsReady = () => fields().length > 0;
  const allowExport = () => readListMeta(effectiveMeta()).allowExport;
  const selectedIsQuery = () => {
    const report = selected();
    return report !== null && isQueryReport(report.reportType);
  };
  const selectedIsScript = () => {
    const report = selected();
    return report !== null && isScriptReport(report.reportType);
  };
  /**
   * A Query/Script Report's export is the server's own CSV of that report,
   * gated by `Permission::Report` on its source DocType; the list's
   * `allow_export` column does not describe it.
   */
  const exportAllowed = () => selectedIsQuery() || selectedIsScript() || allowExport();
  const queryFields = createMemo(() => {
    const definition = queryDefinition();
    return definition === null ? [] : queryReportFields(definition, fields());
  });
  const mayDelete = () => {
    const roles = session.user()?.roles ?? [];
    return canDelete(readListMeta(reportMeta()), roles);
  };
  const mayEdit = () => {
    const roles = session.user()?.roles ?? [];
    return canWrite(readListMeta(reportMeta()), roles);
  };

  const refresh = async (doctype: string): Promise<void> => {
    const type = doctype.trim();
    if (type === "") {
      setReports([]);
      setReportsFailure(null);
      setReportsLoading(false);
      return;
    }
    const token = ++reportsToken;
    setReportsLoading(true);
    setReportsFailure(null);
    const [metaResult, listResult] = await Promise.all([
      fetchReportMeta(),
      fetchSavedReports(type),
    ]);
    if (disposed || token !== reportsToken) {
      return;
    }
    setReportMeta(metaResult.ok ? metaResult.value : null);
    if (listResult.ok) {
      setReports(listResult.value);
      setReportsFailure(null);
      const current = selected();
      if (current !== null && !listResult.value.some((report) => report.name === current.name)) {
        setSelected(null);
      }
    } else {
      setReports([]);
      setReportsFailure(listResult.message);
    }
    setReportsLoading(false);
  };

  /** Clear the query-only state when the selection or the DocType changes. */
  const resetQuery = (): void => {
    setQueryDefinition(null);
    setQueryValues({});
    setQueryHasRun(false);
    resetPrepared();
  };

  /** Clear every result signal before a new run or selection. */
  const resetResult = (): void => {
    setColumns([]);
    setRows([]);
    setTotal(0);
    setTotals(null);
    setGrouped(false);
    setScanned(0);
    setTruncated(false);
    setFailure(null);
    setDefinitionError(null);
  };

  /** Read the server-side definition and paint its declared filters. */
  const loadQuery = async (report: SavedReport): Promise<boolean> => {
    const token = ++runToken;
    setLoading(true);
    resetResult();
    setQueryHasRun(false);
    const result = await fetchQueryReport(report.name);
    if (disposed || token !== runToken) {
      return false;
    }
    if (!result.ok) {
      setQueryDefinition(null);
      setDefinitionError(result.message);
      setLoading(false);
      return false;
    }
    setQueryDefinition(result.value);
    setQueryValues(queryReportDefaults(queryReportFields(result.value, fields())));
    setLoading(false);
    return true;
  };

  /**
   * Run a Query or Script Report through the server's runner.
   *
   * Both types publish a definition: a Query Report's filters are its SQL
   * placeholders, a Script Report's are its `Report.filters` declaration. The
   * Desk never binds SQL and never builds the script's payload by hand: it
   * posts the declared filters and paints the columns and rows the engine
   * returns. A blank required filter is reported here because the server would
   * answer `422` anyway — the message names it.
   */
  const runDeclared = async (report: SavedReport): Promise<void> => {
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    let definition = queryDefinition();
    let fresh = false;
    if (definition === null || definition.name !== report.name) {
      setLoading(true);
      setFailure(null);
      setDefinitionError(null);
      const loaded = await fetchQueryReport(report.name);
      if (stale()) {
        return;
      }
      if (!loaded.ok) {
        setQueryDefinition(null);
        setDefinitionError(loaded.message);
        setLoading(false);
        return;
      }
      definition = loaded.value;
      fresh = true;
      setQueryDefinition(definition);
    }

    const resolved = queryReportFields(definition, fields());
    if (fresh) {
      setQueryValues(queryReportDefaults(resolved));
    }
    const missing = missingDeclaredFilters(report.reportType, resolved, queryValues());
    if (missing.length > 0) {
      setFailure(requiredFilterText(missing));
      setQueryHasRun(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    resetResult();
    resetPrepared();
    setQueryHasRun(false);
    const result = await runQueryReport(
      report.name,
      queryReportPayload(resolved, queryValues()),
    );
    if (stale()) {
      return;
    }
    if (result.ok) {
      setColumns(result.value.columns);
      setRows(result.value.rows);
      setTotal(result.value.rows.length);
      setQueryHasRun(true);
    } else {
      setFailure(result.message);
    }
    setLoading(false);
  };

  /**
   * Load one page of the prepared result into the same table state the direct
   * run uses, so the view renders the columns the server stored.
   */
  const loadPreparedPage = async (
    id: string,
    page: number,
    token: number,
  ): Promise<void> => {
    const result = await fetchPreparedPage(id, page);
    if (disposed || token !== runToken) {
      return;
    }
    if (!result.ok) {
      setFailure(result.message);
      return;
    }
    setColumns(result.value.columns);
    setRows(result.value.rows);
    setTotal(result.value.totalRows);
    setPreparedPage(page);
    setPreparedPages(result.value.totalPages);
    setQueryHasRun(true);
  };

  /**
   * Follow a prepared run without blocking the view: poll its status and, when
   * it completes, load the first page. The previous result stays visible while
   * the job runs.
   */
  const pollPrepared = (id: string, token: number): void => {
    stopPreparedPolling();
    setPreparing(true);
    const tick = async (): Promise<void> => {
      const result = await fetchPreparedReport(id);
      if (disposed || token !== runToken) {
        return;
      }
      if (!result.ok) {
        setPreparing(false);
        setFailure(result.message);
        return;
      }
      setPrepared(result.value);
      if (result.value.status === "completed") {
        setPreparing(false);
        await loadPreparedPage(id, 1, token);
        return;
      }
      if (result.value.status === "failed") {
        setPreparing(false);
        return;
      }
      pollTimer = setTimeout(() => void tick(), PREPARED_POLL_MS);
    };
    void tick();
  };

  /**
   * Queue a Query or Script Report with the current declared filters.
   *
   * The request only validates and queues; the worker executes it as this
   * caller. The UI keeps rendering the previous table and shows the run's
   * status in a small progress panel.
   */
  const prepareSaved = async (report: SavedReport): Promise<void> => {
    if (preparing()) {
      return;
    }
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    let definition = queryDefinition();
    if (definition === null || definition.name !== report.name) {
      setLoading(true);
      setFailure(null);
      setDefinitionError(null);
      const loaded = await fetchQueryReport(report.name);
      if (stale()) {
        return;
      }
      if (!loaded.ok) {
        setQueryDefinition(null);
        setDefinitionError(loaded.message);
        setLoading(false);
        return;
      }
      definition = loaded.value;
      setQueryDefinition(definition);
      setQueryValues(queryReportDefaults(queryReportFields(definition, fields())));
    }

    const resolved = queryReportFields(definition, fields());
    const missing = missingDeclaredFilters(report.reportType, resolved, queryValues());
    if (missing.length > 0) {
      setFailure(requiredFilterText(missing));
      setLoading(false);
      return;
    }

    resetResult();
    resetPrepared();
    setPreparing(true);
    const result = await prepareReport(
      report.name,
      queryReportPayload(resolved, queryValues()),
    );
    if (stale()) {
      return;
    }
    setLoading(false);
    if (!result.ok) {
      setPreparing(false);
      setFailure(result.message);
      return;
    }
    setPrepared(result.value);
    pollPrepared(result.value.id, token);
  };

  /** Cancel the followed run and forget its rows. */
  const cancelPrepared = async (): Promise<void> => {
    const current = prepared();
    if (current === null) {
      return;
    }
    stopPreparedPolling();
    const result = await cancelPreparedReport(current.id);
    if (!result.ok) {
      pushToast("error", result.message);
      return;
    }
    resetPrepared();
    resetResult();
  };

  /** Move between the stored pages of the completed run. */
  const goPreparedPage = (page: number): void => {
    const current = prepared();
    if (current === null || current.status !== "completed") {
      return;
    }
    if (page < 1 || page > preparedPages()) {
      return;
    }
    void loadPreparedPage(current.id, page, runToken);
  };

  /**
   * Load a Script Report's declaration, then run it when it declares nothing.
   *
   * A script with no declared filters has nothing to set, so it keeps the old
   * "select and it runs" behaviour. One with filters waits for the Run button,
   * exactly like a Query Report, so a required control is never posted blank.
   */
  const loadScript = async (report: SavedReport): Promise<void> => {
    const loaded = await loadQuery(report);
    if (!loaded) {
      return;
    }
    if (queryFields().length === 0) {
      await runDeclared(report);
    }
  };

  const runSaved = async (report: SavedReport): Promise<void> => {
    if (isQueryReport(report.reportType) || isScriptReport(report.reportType)) {
      await runDeclared(report);
      return;
    }
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    setLoading(true);
    resetResult();

    const parsed = parseReportDefinition(report.query);
    if (!parsed.ok) {
      setDefinitionError(definitionErrorText(parsed.error));
      setLoading(false);
      return;
    }

    let meta = effectiveMeta();
    if (reportDefinitionFields(meta).length === 0) {
      const loaded = await fetchDocTypeMeta(props.doctype);
      if (stale()) {
        return;
      }
      if (!loaded.ok) {
        setFailure(loaded.message);
        setLoading(false);
        return;
      }
      meta = loaded.value;
      setLocalMeta(meta);
    }

    if (isGroupedReport(parsed.definition)) {
      const groupFields = reportDefinitionGroupFields(meta, parsed.definition);
      if (!groupFields.ok) {
        setDefinitionError(definitionErrorText(groupFields.error));
        setLoading(false);
        return;
      }
      const result = await fetchReportAggregate(
        props.doctype,
        reportAggregateRequest(parsed.definition),
      );
      if (stale()) {
        return;
      }
      if (result.ok) {
        setColumns(result.value.columns);
        setRows(result.value.rows);
        setTotals(result.value.totals);
        setGrouped(true);
        setTotal(result.value.groups);
        setScanned(result.value.scanned);
        setTruncated(result.value.truncated);
      } else {
        setFailure(result.message);
      }
      setLoading(false);
      return;
    }

    const resolved = reportDefinitionColumns(meta, parsed.definition);
    if (!resolved.ok) {
      setDefinitionError(definitionErrorText(resolved.error));
      setLoading(false);
      return;
    }
    setColumns(resolved.columns);

    const result = await fetchReportRows(props.doctype, reportListRequest(parsed.definition));
    if (stale()) {
      return;
    }
    if (result.ok) {
      setRows(result.value.data);
      setTotal(result.value.total);
    } else {
      setFailure(result.message);
    }
    setLoading(false);
  };

  createEffect(
    () => props.doctype,
    (doctype) => {
      runToken += 1;
      setSelected(null);
      resetQuery();
      resetResult();
      setLoading(false);
      setReports([]);
      setReportsFailure(null);
      setReportsLoading(true);
      setLocalMeta(null);
      void refresh(doctype);
    },
  );

  createEffect(
    () => selected(),
    (report) => {
      props.onActiveChange(report !== null);
      runToken += 1;
      resetResult();
      resetQuery();
      if (report === null) {
        setLoading(false);
        return;
      }
      if (isQueryReport(report.reportType)) {
        // The filters come from the server; nothing runs until they are set.
        void loadQuery(report);
        return;
      }
      if (isScriptReport(report.reportType)) {
        // A script with declared filters waits; one with none runs now.
        void loadScript(report);
        return;
      }
      if (isListReport(report.reportType)) {
        void runSaved(report);
        return;
      }
      setLoading(false);
    },
  );

  let firstRefresh = true;
  createEffect(
    () => props.refreshToken,
    () => {
      if (firstRefresh) {
        firstRefresh = false;
        return;
      }
      void refresh(props.doctype);
      const report = selected();
      if (report === null) {
        return;
      }
      // A reload must not replace a prepared result with a blocking direct
      // run: refresh the page it is showing, or resume its poll.
      const run = prepared();
      if (run !== null) {
        if (run.status === "completed") {
          void loadPreparedPage(run.id, preparedPage(), runToken);
          return;
        }
        if (run.status === "queued" || run.status === "running") {
          pollPrepared(run.id, runToken);
        }
        return;
      }
      if (isQueryReport(report.reportType)) {
        if (queryHasRun()) {
          void runDeclared(report);
        } else {
          void loadQuery(report);
        }
        return;
      }
      if (isScriptReport(report.reportType)) {
        if (queryHasRun()) {
          void runDeclared(report);
        } else {
          void loadScript(report);
        }
        return;
      }
      if (isListReport(report.reportType)) {
        void runSaved(report);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
    stopPreparedPolling();
  });

  const closeBuilder = (): void => {
    setBuilderOpen(false);
    setEditing(null);
  };

  const openNew = (): void => {
    setEditing(null);
    setBuilderOpen(true);
  };

  const openEdit = (report: SavedReport): void => {
    if (!isListReport(report.reportType)) {
      return;
    }
    setEditing(report);
    setBuilderOpen(true);
  };

  const saved = (report: SavedReport): void => {
    const wasEditing = editing() !== null;
    closeBuilder();
    pushToast(
      "success",
      wasEditing
        ? tOr("views.report.builder.updated", "Report “{name}” updated.", [
            ["name", report.reportName],
          ])
        : tOr("views.report.builder.saved", "Report “{name}” saved.", [
            ["name", report.reportName],
          ]),
    );
    void refresh(props.doctype);
    setSelected(report);
  };

  const remove = async (report: SavedReport): Promise<void> => {
    if (deletingName() !== null) {
      return;
    }
    setDeletingName(report.name);
    const result = await deleteSavedReport(report.name);
    setDeletingName(null);
    if (!result.ok) {
      pushToast("error", result.message);
      return;
    }
    pushToast("success", tOr("views.report.builder.deleted", "Report deleted."));
    if (selected()?.name === report.name) {
      setSelected(null);
    }
    if (editing()?.name === report.name) {
      closeBuilder();
    }
    void refresh(props.doctype);
  };

  const exportReport = (format: ReportExportFormat): void => {
    const report = selected();
    if (report === null) {
      return;
    }
    void exportSavedReport({
      report,
      format,
      columns: columns(),
      rows: rows(),
      totals: totals(),
      allowExport: allowExport(),
      queryDefinition: queryDefinition(),
      queryValues: queryValues(),
      fields: fields(),
    });
  };

  const clearQueryFilters = (): void => {
    const definition = queryDefinition();
    setQueryValues(
      definition === null ? {} : queryReportDefaults(queryReportFields(definition, fields())),
    );
  };

  return {
    reports,
    reportsLoading,
    reportsFailure,
    selected,
    setSelected,
    columns,
    rows,
    total,
    totals,
    grouped,
    scanned,
    truncated,
    loading,
    failure,
    definitionError,
    builderOpen,
    setBuilderOpen,
    editing,
    openNew,
    openEdit,
    closeBuilder,
    deletingName,
    queryValues,
    setQueryValues,
    queryHasRun,
    queryFields,
    fields,
    fieldsReady,
    exportAllowed,
    mayDelete,
    mayEdit,
    prepared,
    preparing,
    preparedPage,
    preparedPages,
    refresh,
    runSaved,
    prepareSaved,
    cancelPrepared,
    goPreparedPage,
    exportReport,
    remove,
    saved,
    clearQueryFilters,
  };
}

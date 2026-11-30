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
 * * `Script Report` — the server owns a Rhai script. It has no `:placeholders`,
 *   so the controller posts `{ filters: {} }` to the same run route and paints
 *   the columns and rows the engine answers; export goes through the server's
 *   CSV route too. The script never leaves the server.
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
  missingQueryFilters,
  queryReportDefaults,
  queryReportFields,
  queryReportPayload,
  runQueryReport,
  type QueryReportDefinition,
} from "@/lib/query-report";
import { exportSavedReport } from "@/lib/report-export";
import type { ReportColumn } from "@/lib/report";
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

  let disposed = false;
  let reportsToken = 0;
  let runToken = 0;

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
   * Run a Query Report through the server's runner.
   *
   * The Desk never binds SQL: it posts the declared filters and paints the
   * columns and rows the engine returns. A blank declared filter is reported
   * here because the binder would reject it anyway — the message names it.
   */
  const runQuery = async (report: SavedReport): Promise<void> => {
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    let definition = queryDefinition();
    let fresh = false;
    if (definition === null || definition.name !== report.name) {
      setLoading(true);
      setFailure(null);
      setDefinitionError(null);
      const loaded = await fetchQueryReport(report.name);      if (stale()) {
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
    const missing = missingQueryFilters(resolved, queryValues());
    if (missing.length > 0) {
      setFailure(requiredFilterText(missing));
      setQueryHasRun(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    resetResult();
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
   * Run a Script Report through the server's runner.
   *
   * A Script Report declares no `:placeholders` (its filters are the Rhai
   * script's own business), so the payload is `{ filters: {} }`. The result
   * shape is the same `{ columns, rows }` a Query Report answers, and the script
   * itself never reaches the browser.
   */
  const runScript = async (report: SavedReport): Promise<void> => {
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    setLoading(true);
    resetResult();
    const result = await runQueryReport(report.name, {});
    if (stale()) {
      return;
    }
    if (result.ok) {
      setColumns(result.value.columns);
      setRows(result.value.rows);
      setTotal(result.value.rows.length);
    } else {
      setFailure(result.message);
    }
    setLoading(false);
  };

  const runSaved = async (report: SavedReport): Promise<void> => {
    if (isQueryReport(report.reportType)) {
      await runQuery(report);
      return;
    }
    if (isScriptReport(report.reportType)) {
      await runScript(report);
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
      if (isListReport(report.reportType) || isScriptReport(report.reportType)) {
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
      if (isQueryReport(report.reportType)) {
        if (queryHasRun()) {
          void runQuery(report);
        } else {
          void loadQuery(report);
        }
        return;
      }
      if (isListReport(report.reportType) || isScriptReport(report.reportType)) {
        void runSaved(report);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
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
    refresh,
    runSaved,
    exportReport,
    remove,
    saved,
    clearQueryFilters,
  };
}

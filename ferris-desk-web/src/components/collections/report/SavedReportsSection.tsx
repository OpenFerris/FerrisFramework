/**
 * The Reports section of the report route.
 *
 * It owns the saved-report lifecycle (list, select, run, export, create,
 * delete) while `ReportPage` keeps the generic DocType report untouched for
 * when no saved report is selected. The page hides its generic body while this
 * section reports an active selection through `onActiveChange`.
 *
 * Two types run:
 *
 * * `List Report` — this section parses the versioned definition in
 *   `Report.query` and calls the generic list endpoint (`lib/report-builder.ts`).
 * * `Query Report` — the server owns the SQL. The section reads the definition
 *   and its declared filters from `GET /api/report/{name}`, paints one control
 *   per filter and posts the values to `POST /api/report/{name}/run`
 *   (`lib/query-report.ts`).
 *
 * `Script Report` and `Custom Report` are listed and never run.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { useSession } from "@/app/session";
import { tOr } from "@/app/text";
import { ReportBuilderDialog } from "@/components/collections/report/ReportBuilderDialog";
import { SavedReportResult } from "@/components/collections/report/SavedReportResult";
import { SavedReportsPanel } from "@/components/collections/report/SavedReportsPanel";
import type { JsonValue, ListColumn } from "@/types/bridge";
import { pushToast } from "@/lib/effects";
import { buildCsv, csvFilename, downloadText } from "@/lib/list-export";
import { canDelete, readListMeta } from "@/lib/list-meta";
import {
  isListReport,
  isQueryReport,
  parseReportDefinition,
  reportDefinitionColumns,
  reportDefinitionFields,
  reportListRequest,
  type SavedReport,
} from "@/lib/report-builder";
import {
  deleteSavedReport,
  fetchDocTypeMeta,
  fetchReportMeta,
  fetchReportRows,
  fetchSavedReports,
} from "@/lib/report-builder-data";
import {
  exportQueryReport,
  fetchQueryReport,
  missingQueryFilters,
  queryReportDefaults,
  queryReportFields,
  queryReportPayload,
  runQueryReport,
  type QueryReportDefinition,
} from "@/lib/query-report";
import type { ReportColumn } from "@/lib/report";
import {
  csvColumns,
  definitionErrorText,
  recordsOf,
  requiredFilterText,
} from "@/components/collections/report/report-text";

export interface SavedReportsSectionProps {
  doctype: string;
  /** The raw `DynMeta` the page already fetched, if it has landed. */
  meta: unknown;
  /** Bumped by the shell's Reload action while a saved report is active. */
  refreshToken: number;
  onActiveChange: (active: boolean) => void;
}

export function SavedReportsSection(props: SavedReportsSectionProps) {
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
  const [loading, setLoading] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [definitionError, setDefinitionError] = createSignal<string | null>(null);
  const [builderOpen, setBuilderOpen] = createSignal(false);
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
  /**
   * A Query Report's export is the server's own CSV of that report, gated by
   * `Permission::Report` on its source DocType; the list's `allow_export`
   * column does not describe it.
   */
  const exportAllowed = () => selectedIsQuery() || allowExport();
  const queryFields = createMemo(() => {
    const definition = queryDefinition();
    return definition === null ? [] : queryReportFields(definition, fields());
  });
  const mayDelete = () => {
    const roles = session.user()?.roles ?? [];
    return canDelete(readListMeta(reportMeta()), roles);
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

  /** Read the server-side definition and paint its declared filters. */
  const loadQuery = async (report: SavedReport): Promise<boolean> => {
    const token = ++runToken;
    setLoading(true);
    setFailure(null);
    setDefinitionError(null);
    setColumns([]);
    setRows([]);
    setTotal(0);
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
    const missing = missingQueryFilters(resolved, queryValues());
    if (missing.length > 0) {
      setFailure(requiredFilterText(missing));
      setQueryHasRun(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    setFailure(null);
    setDefinitionError(null);
    setColumns([]);
    setRows([]);
    setTotal(0);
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

  const runSaved = async (report: SavedReport): Promise<void> => {
    if (isQueryReport(report.reportType)) {
      await runQuery(report);
      return;
    }
    const token = ++runToken;
    const stale = (): boolean => disposed || token !== runToken;
    setLoading(true);
    setFailure(null);
    setDefinitionError(null);
    setColumns([]);
    setRows([]);
    setTotal(0);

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

    const resolved = reportDefinitionColumns(meta, parsed.definition);
    if (!resolved.ok) {
      setDefinitionError(definitionErrorText(resolved.error));
      setLoading(false);
      return;
    }
    setColumns(resolved.columns);

    const result = await fetchReportRows(
      props.doctype,
      reportListRequest(parsed.definition),
    );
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
      setColumns([]);
      setRows([]);
      setTotal(0);
      setFailure(null);
      setDefinitionError(null);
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
      setColumns([]);
      setRows([]);
      setTotal(0);
      setFailure(null);
      setDefinitionError(null);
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
      if (!isListReport(report.reportType)) {
        setLoading(false);
        return;
      }
      void runSaved(report);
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
      if (isListReport(report.reportType)) {
        void runSaved(report);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
  });

  const created = (report: SavedReport): void => {
    setBuilderOpen(false);
    pushToast(
      "success",
      tOr("views.report.builder.saved", "Report “{name}” saved.", [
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
    void refresh(props.doctype);
  };

  /** Query Report export: the server's own CSV, so it re-runs its SQL safely. */
  const exportQuery = async (report: SavedReport): Promise<void> => {
    const definition = queryDefinition();
    if (definition === null) {
      return;
    }
    const resolved = queryReportFields(definition, fields());
    const missing = missingQueryFilters(resolved, queryValues());
    if (missing.length > 0) {
      pushToast("error", requiredFilterText(missing));
      return;
    }
    const result = await exportQueryReport(
      report.name,
      queryReportPayload(resolved, queryValues()),
    );
    if (!result.ok) {
      pushToast("error", result.message);
      return;
    }
    if (result.value.trim() === "") {
      pushToast(
        "error",
        tOr("views.report.export_empty", "There is nothing to export."),
      );
      return;
    }
    const saved = downloadText(csvFilename(report.reportName), "text/csv", result.value);
    if (!saved) {
      pushToast(
        "error",
        tOr(
          "views.report.builder.export_failed",
          "The browser could not start the download.",
        ),
      );
    }
  };

  const exportReport = (): void => {
    const report = selected();
    if (report === null) {
      return;
    }
    if (isQueryReport(report.reportType)) {
      void exportQuery(report);
      return;
    }
    if (!allowExport()) {
      return;
    }
    const csv = buildCsv(csvColumns(columns()), recordsOf(rows()));
    if (csv === "") {
      pushToast(
        "error",
        tOr("views.report.export_empty", "There is nothing to export."),
      );
      return;
    }
    const saved = downloadText(csvFilename(report.reportName), "text/csv", csv);
    if (!saved) {
      pushToast(
        "error",
        tOr(
          "views.report.builder.export_failed",
          "The browser could not start the download.",
        ),
      );
    }
  };

  const clearQueryFilters = (): void => {
    const definition = queryDefinition();
    setQueryValues(
      definition === null ? {} : queryReportDefaults(queryReportFields(definition, fields())),
    );
  };

  return (
    <>
      <SavedReportsPanel
        reports={reports()}
        loading={reportsLoading()}
        failure={reportsFailure()}
        selectedName={selected()?.name ?? null}
        canDelete={mayDelete()}
        deletingName={deletingName()}
        fieldsReady={fieldsReady()}
        onSelect={(report) => setSelected(report)}
        onRefresh={() => void refresh(props.doctype)}
        onNew={() => setBuilderOpen(true)}
        onDelete={(report) => void remove(report)}
      />

      <Show when={selected()}>
        {(report) => (
          <SavedReportResult
            report={report()}
            doctype={props.doctype}
            columns={columns()}
            rows={rows()}
            total={total()}
            loading={loading()}
            failure={failure()}
            definitionError={definitionError()}
            allowExport={exportAllowed()}
            queryFields={queryFields()}
            queryValues={queryValues()}
            queryHasRun={queryHasRun()}
            onQueryFilter={(fieldname, value) =>
              setQueryValues((current) => ({ ...current, [fieldname]: value }))
            }
            onQueryClear={clearQueryFilters}
            onRun={() => void runSaved(report())}
            onExport={exportReport}
            onBack={() => setSelected(null)}
          />
        )}
      </Show>

      <ReportBuilderDialog
        open={builderOpen()}
        doctype={props.doctype}
        fields={fields()}
        onClose={() => setBuilderOpen(false)}
        onCreated={created}
      />
    </>
  );
}

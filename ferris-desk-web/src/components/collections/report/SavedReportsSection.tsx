/**
 * The Reports section of the report route.
 *
 * It owns the saved-report lifecycle (list, select, run, export, create,
 * delete) while `ReportPage` keeps the generic DocType report untouched for
 * when no saved report is selected. The page hides its generic body while this
 * section reports an active selection through `onActiveChange`.
 *
 * Everything goes through the generic resource API; see
 * `lib/report-builder.ts` for the stored JSON schema and
 * `lib/report-builder-data.ts` for the endpoints.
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
  parseReportDefinition,
  reportDefinitionColumns,
  reportDefinitionFields,
  reportListRequest,
  type ReportDefinitionError,
  type SavedReport,
} from "@/lib/report-builder";
import {
  deleteSavedReport,
  fetchDocTypeMeta,
  fetchReportMeta,
  fetchReportRows,
  fetchSavedReports,
} from "@/lib/report-builder-data";
import type { ReportColumn } from "@/lib/report";

export interface SavedReportsSectionProps {
  doctype: string;
  /** The raw `DynMeta` the page already fetched, if it has landed. */
  meta: unknown;
  /** Bumped by the shell's Reload action while a saved report is active. */
  refreshToken: number;
  onActiveChange: (active: boolean) => void;
}

function definitionErrorText(error: ReportDefinitionError): string {
  switch (error.code) {
    case "empty":
      return tOr(
        "views.report.builder.error_empty",
        "The saved report has no definition.",
      );
    case "invalid_json":
      return tOr(
        "views.report.builder.error_invalid_json",
        "The saved definition is not valid JSON.",
      );
    case "not_object":
      return tOr(
        "views.report.builder.error_not_object",
        "The saved definition must be a JSON object.",
      );
    case "unsupported_version":
      return tOr(
        "views.report.builder.error_version",
        "Unsupported report definition version: {version}.",
        [["version", error.version]],
      );
    case "columns_missing":
      return tOr(
        "views.report.builder.error_columns",
        "The saved report has no valid column list.",
      );
    case "column_invalid":
      return tOr(
        "views.report.builder.error_column",
        "The saved report names an invalid column: {field}.",
        [["field", error.field]],
      );
    case "filters_invalid":
      return tOr(
        "views.report.builder.error_filters",
        "The saved report's filters are not a list.",
      );
    case "filter_invalid":
      return tOr(
        "views.report.builder.error_filter",
        "Filter {index} is incomplete or malformed.",
        [["index", String(error.index + 1)]],
      );
    case "filter_operator":
      return tOr(
        "views.report.builder.error_filter_operator",
        "Filter {index} uses an unknown operator: {op}.",
        [
          ["index", String(error.index + 1)],
          ["op", error.op],
        ],
      );
    case "sort_invalid":
      return tOr(
        "views.report.builder.error_sort",
        "The saved sort is invalid: {field}.",
        [["field", error.field === "" ? "—" : error.field]],
      );
    case "limit_invalid":
      return tOr(
        "views.report.builder.error_limit",
        "The saved page limit is invalid: {value}.",
        [["value", error.value]],
      );
    case "unknown_columns":
      return tOr(
        "views.report.builder.error_unknown_columns",
        "The saved report uses fields this DocType no longer has: {fields}.",
        [["fields", error.fields.join(", ")]],
      );
  }
}

function csvColumns(columns: readonly ReportColumn[]): ListColumn[] {
  return columns.map((column) => ({
    ...column,
    width: null,
    sortable: false,
    options: null,
  }));
}

function recordsOf(rows: readonly JsonValue[]): Record<string, JsonValue>[] {
  return rows.filter(
    (row): row is Record<string, JsonValue> =>
      row !== null && typeof row === "object" && !Array.isArray(row),
  );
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

  let disposed = false;
  let reportsToken = 0;
  let runToken = 0;

  const effectiveMeta = () =>
    reportDefinitionFields(props.meta).length > 0 ? props.meta : localMeta();
  const fields = createMemo(() => reportDefinitionFields(effectiveMeta()));
  const fieldsReady = () => fields().length > 0;
  const allowExport = () => readListMeta(effectiveMeta()).allowExport;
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

  const runSaved = async (report: SavedReport): Promise<void> => {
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
      if (report === null) {
        setLoading(false);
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
      if (report !== null && isListReport(report.reportType)) {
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

  const exportCsv = (): void => {
    const report = selected();
    if (report === null || !allowExport()) {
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
            allowExport={allowExport()}
            onRun={() => void runSaved(report())}
            onExport={exportCsv}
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

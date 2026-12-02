/**
 * The Reports section of the report route.
 *
 * It paints the saved-report list, the selected report and its builder;
 * `ReportPage` keeps the generic DocType report untouched for when no saved
 * report is selected, and hides its body while this section reports an active
 * selection through `onActiveChange`.
 *
 * The lifecycle itself — list, selection, run, export, create and delete, with
 * the filters/results state and the stale-answer guards — lives in
 * `use-saved-reports.ts`, next to this file.
 */

import { Show } from "solid-js";

import { ReportBuilderDialog } from "@/components/collections/report/ReportBuilderDialog";
import { SavedReportResult } from "@/components/collections/report/SavedReportResult";
import { SavedReportsPanel } from "@/components/collections/report/SavedReportsPanel";
import {
  useSavedReports,
  type SavedReportsSectionProps,
} from "@/components/collections/report/use-saved-reports";

export type { SavedReportsSectionProps } from "@/components/collections/report/use-saved-reports";

export function SavedReportsSection(props: SavedReportsSectionProps) {
  const reports = useSavedReports(props);

  return (
    <>
      <SavedReportsPanel
        reports={reports.reports()}
        loading={reports.reportsLoading()}
        failure={reports.reportsFailure()}
        selectedName={reports.selected()?.name ?? null}
        canEdit={reports.mayEdit()}
        canDelete={reports.mayDelete()}
        deletingName={reports.deletingName()}
        fieldsReady={reports.fieldsReady()}
        onSelect={(report) => reports.setSelected(report)}
        onRefresh={() => void reports.refresh(props.doctype)}
        onNew={reports.openNew}
        onEdit={reports.openEdit}
        onDelete={(report) => void reports.remove(report)}
      />

      <Show when={reports.selected()}>
        {(report) => (
          <SavedReportResult
            report={report()}
            doctype={props.doctype}
            columns={reports.columns()}
            rows={reports.rows()}
            total={reports.total()}
            totals={reports.totals()}
            grouped={reports.grouped()}
            scanned={reports.scanned()}
            truncated={reports.truncated()}
            loading={reports.loading()}
            failure={reports.failure()}
            definitionError={reports.definitionError()}
            allowExport={reports.exportAllowed()}
            queryFields={reports.queryFields()}
            queryValues={reports.queryValues()}
            queryHasRun={reports.queryHasRun()}
            prepared={reports.prepared()}
            preparing={reports.preparing()}
            preparedPage={reports.preparedPage()}
            preparedPages={reports.preparedPages()}
            onQueryFilter={(fieldname, value) =>
              reports.setQueryValues((current) => ({ ...current, [fieldname]: value }))
            }
            onQueryClear={reports.clearQueryFilters}
            onRun={() => void reports.runSaved(report())}
            onPrepare={() => void reports.prepareSaved(report())}
            onCancelPrepared={() => void reports.cancelPrepared()}
            onPreparedPage={reports.goPreparedPage}
            onExport={reports.exportReport}
            onBack={() => reports.setSelected(null)}
          />
        )}
      </Show>

      <ReportBuilderDialog
        open={reports.builderOpen()}
        doctype={props.doctype}
        fields={reports.fields()}
        editing={reports.editing()}
        onClose={reports.closeBuilder}
        onSaved={reports.saved}
      />
    </>
  );
}

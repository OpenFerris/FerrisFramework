/**
 * The Reports panel: the saved `Report` documents for the current DocType.
 *
 * It reads rows through `POST /api/resource/Report/list` (filtered by
 * `ref_doctype`) and never keeps a second store. Every `Report` type is
 * listed; List, Query and Script reports are executable, and a Custom report
 * keeps that fact visible so it is never mistaken for a button that runs.
 *
 * Deleting always asks first. The action is offered only when the `Report`
 * metadata grants `delete` to one of the caller's roles (the same rule
 * `canCreate` uses); the server still authorizes the individual document.
 */

import { createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { ariaBool } from "@/lib/aria";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ListIcon } from "@/components/list/icons";
import { isExecutableReport, isListReport, type SavedReport } from "@/lib/report-builder";

export interface SavedReportsPanelProps {
  reports: readonly SavedReport[];
  loading: boolean;
  failure: string | null;
  selectedName: string | null;
  /** The `Report` metadata grants write to the caller. */
  canEdit: boolean;
  /** The `Report` metadata grants delete to the caller. */
  canDelete: boolean;
  /** A delete request is in flight for this document. */
  deletingName: string | null;
  /** The current DocType metadata already supplies buildable fields. */
  fieldsReady: boolean;
  onSelect: (report: SavedReport) => void;
  onRefresh: () => void;
  onNew: () => void;
  onEdit: (report: SavedReport) => void;
  onDelete: (report: SavedReport) => void;
}

export function SavedReportsPanel(props: SavedReportsPanelProps) {
  const [pendingDelete, setPendingDelete] = createSignal<SavedReport | null>(null);

  const confirmDelete = (): void => {
    const report = pendingDelete();
    if (report === null) {
      return;
    }
    setPendingDelete(null);
    props.onDelete(report);
  };

  return (
    <section
      class="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
      aria-labelledby="saved-reports-title"
      data-print-hide
    >
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <h2 id="saved-reports-title" class="text-base font-semibold tracking-tight text-foreground">
            {tOr("views.report.builder.title", "Reports")}
          </h2>
          <p class="text-sm text-muted-foreground">
            {tOr(
              "views.report.builder.description",
              "Saved report definitions for this DocType. List, Query and Script reports run here.",
            )}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={props.loading}
            onClick={props.onRefresh}
          >
            <ListIcon name="refresh" class="size-4" />
            {tOr("views.report.builder.refresh", "Refresh")}
          </Button>
          <Button
            size="sm"
            disabled={!props.fieldsReady}
            title={
              props.fieldsReady
                ? undefined
                : tOr(
                    "views.report.builder.fields_loading",
                    "The DocType fields are still loading; try again in a moment.",
                  )
            }
            onClick={props.onNew}
          >
            <ListIcon name="plus" class="size-4" />
            {tOr("views.report.builder.new", "New report")}
          </Button>
        </div>
      </div>

      <Show when={props.loading}>
        <div class="flex flex-col gap-2" role="status" aria-live="polite">
          <span class="text-sm text-muted-foreground">
            {tOr("views.report.builder.loading", "Loading reports…")}
          </span>
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-4/5" />
        </div>
      </Show>

      <Show when={!props.loading && props.failure}>
        {(message) => (
          <div
            class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button variant="outline" size="sm" onClick={props.onRefresh}>
              {tOr("views.common.retry", "Retry")}
            </Button>
          </div>
        )}
      </Show>

      <Show when={!props.loading && !props.failure && props.reports.length === 0}>
        <p class="rounded-lg border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">
          {tOr(
            "views.report.builder.empty",
            "No saved reports for this DocType yet. Create one with New report.",
          )}
        </p>
      </Show>

      <Show when={!props.loading && !props.failure && props.reports.length > 0}>
        <ul class="flex flex-col gap-2">
          <For each={props.reports}>
            {(report) => {
              const executable = isExecutableReport(report.reportType);
              const selected = () => props.selectedName === report.name;
              return (
                <li class="flex items-center gap-1 rounded-lg border border-border/70 bg-background p-1">
                  <button
                    type="button"
                    class="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent hover:text-accent-foreground"
                    aria-pressed={ariaBool(selected())}
                    aria-current={selected() ? "true" : undefined}
                    onClick={() => props.onSelect(report)}
                  >
                    <span class="min-w-0 flex-1 truncate font-medium">
                      {report.reportName}
                    </span>
                    <Badge variant={executable ? "secondary" : "warning"}>
                      {report.reportType === ""
                        ? tOr("views.report.builder.unknown_type", "Unknown type")
                        : report.reportType}
                    </Badge>
                    <Show when={!executable}>
                      <span class="text-xs text-muted-foreground">
                        {tOr("views.report.builder.not_executable_short", "Not executable")}
                      </span>
                    </Show>
                    <Show when={selected()}>
                      <Badge variant="outline">
                        {tOr("views.report.builder.selected", "Selected")}
                      </Badge>
                    </Show>
                  </button>
                  <Show when={isListReport(report.reportType)}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={tOr("views.report.builder.edit", "Edit report")}
                      title={
                        props.canEdit
                          ? tOr("views.report.builder.edit", "Edit report")
                          : tOr(
                              "views.report.builder.edit_forbidden",
                              "You may not edit this report.",
                            )
                      }
                      disabled={!props.canEdit}
                      onClick={() => props.onEdit(report)}
                    >
                      <ListIcon name="pencil" class="size-4" />
                    </Button>
                  </Show>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tOr("views.report.builder.delete", "Delete report")}
                    title={
                      props.canDelete
                        ? tOr("views.report.builder.delete", "Delete report")
                        : tOr(
                            "views.report.builder.delete_forbidden",
                            "You may not delete this report.",
                          )
                    }
                    disabled={!props.canDelete || props.deletingName !== null}
                    onClick={() => setPendingDelete(report)}
                  >
                    <ListIcon name="trash" class="size-4" />
                  </Button>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>

      <Dialog
        open={pendingDelete() !== null}
        title={tOr("views.report.builder.delete_title", "Delete “{name}”?", [
          ["name", pendingDelete()?.reportName ?? ""],
        ])}
        description={tOr(
          "views.report.builder.delete_body",
          "The saved report definition will be deleted. This cannot be undone.",
        )}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              {tOr("common.cancel", "Cancel")}
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              {tOr("views.common.delete", "Delete")}
            </Button>
          </>
        }
      >
        <p class="text-sm text-muted-foreground">
          {tOr(
            "views.report.builder.delete_confirm",
            "Only the report definition is removed; the DocType's documents are untouched.",
          )}
        </p>
      </Dialog>
    </section>
  );
}

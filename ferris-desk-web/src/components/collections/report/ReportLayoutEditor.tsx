/**
 * Ordering and page-limit controls of the List Report builder.
 *
 * Same controls the list paints: a field select, a direction and the 1..1000
 * page limit the server clamps. An absent sort means the server's newest-first
 * default; an absent limit means `DEFAULT_REPORT_LIMIT`.
 */

import { For } from "solid-js";

import { tOr } from "@/app/text";
import { Input, Select } from "@/components/ui/input";
import { labelOf, type ListMetaField } from "@/lib/list-meta";
import {
  DEFAULT_REPORT_LIMIT,
  MAX_REPORT_LIMIT,
  type ReportSortDirection,
} from "@/lib/report-builder";

export interface ReportLayoutEditorProps {
  fields: readonly ListMetaField[];
  sortField: string;
  sortDirection: ReportSortDirection;
  limitText: string;
  onSortField: (field: string) => void;
  onSortDirection: (direction: ReportSortDirection) => void;
  onLimit: (text: string) => void;
}

export function ReportLayoutEditor(props: ReportLayoutEditorProps) {
  return (
    <div class="flex flex-col gap-3 sm:flex-row">
      <label class="flex flex-1 flex-col gap-1.5 text-sm">
        <span class="font-medium">
          {tOr("views.report.builder.sort", "Sort")}
        </span>
        <Select
          class="h-8!"
          value={props.sortField}
          onChange={(event) => props.onSortField(event.currentTarget.value)}
        >
          <option value="">
            {tOr("views.report.builder.sort_default", "Default (newest first)")}
          </option>
          <For each={props.fields}>
            {(field) => <option value={field.fieldname}>{labelOf(field)}</option>}
          </For>
        </Select>
      </label>

      <label class="flex flex-col gap-1.5 text-sm sm:w-40">
        <span class="font-medium">
          {tOr("views.report.builder.direction", "Direction")}
        </span>
        <Select
          class="h-8!"
          value={props.sortDirection}
          disabled={props.sortField === ""}
          onChange={(event) =>
            props.onSortDirection(
              event.currentTarget.value === "desc" ? "desc" : "asc",
            )
          }
        >
          <option value="asc">
            {tOr("views.report.builder.asc", "Ascending")}
          </option>
          <option value="desc">
            {tOr("views.report.builder.desc", "Descending")}
          </option>
        </Select>
      </label>

      <label class="flex flex-col gap-1.5 text-sm sm:w-40">
        <span class="font-medium">
          {tOr("views.report.builder.limit", "Page limit")}
        </span>
        <Input
          type="number"
          min="1"
          max={String(MAX_REPORT_LIMIT)}
          step="1"
          value={props.limitText}
          placeholder={String(DEFAULT_REPORT_LIMIT)}
          onInput={(event) => props.onLimit(event.currentTarget.value)}
        />
        <span class="text-[11px] text-muted-foreground">
          {tOr("views.report.builder.limit_help", "Leave blank for {count} rows.", [
            ["count", String(DEFAULT_REPORT_LIMIT)],
          ])}
        </span>
      </label>
    </div>
  );
}

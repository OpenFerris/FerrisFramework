/**
 * Frappe's Data Import, wired to `POST /api/data/import/{doctype}`.
 *
 * The server accepts an array of JSON objects (one per row) and reports the
 * failed rows without sinking the batch. This dialog turns a CSV or JSON file
 * into that array, previews it, and shows the server's report. Nothing is
 * written until the operator presses Import.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/input";
import { apiRequest, errorText } from "@/lib/effects";
import { CsvError, csvRecords, parseCsv } from "@/lib/csv";
import { canonicalDecimal } from "@/lib/decimal";
import type { ListMeta, ListMetaField } from "@/lib/list-meta";
import type { JsonValue } from "@/types/bridge";

export interface DataImportDialogProps {
  open: boolean;
  doctype: string;
  meta: ListMeta;
  onClose: () => void;
  onImported: () => void;
}

interface ImportReport {
  inserted: number;
  updated: number;
  errors: Array<{ row: number; error: string }>;
}

function valueFor(field: ListMetaField | undefined, raw: string): JsonValue {
  if (field === undefined) {
    return raw;
  }
  const type = field.fieldtype;
  if (type === "Check") {
    const text = raw.trim().toLowerCase();
    return ["1", "true", "yes", "y", "on"].includes(text);
  }
  if (type === "Int") {
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) ? parsed : raw;
  }
  if (type === "Currency" || type === "Percent") {
    return canonicalDecimal(raw) ?? raw;
  }
  if (["Float", "Rating"].includes(type)) {
    const parsed = Number(raw.trim());
    return Number.isFinite(parsed) && raw.trim() !== "" ? parsed : raw;
  }
  if (type === "JSON" && raw.trim() !== "") {
    try {
      return JSON.parse(raw) as JsonValue;
    } catch {
      return raw;
    }
  }
  return raw;
}

function mapped(
  rows: readonly Record<string, string>[],
  mapping: Readonly<Record<string, string>>,
  fields: readonly ListMetaField[],
): JsonValue[] {
  const byName = new Map(fields.map((field) => [field.fieldname, field]));
  return rows.map((row) => {
    const out: Record<string, JsonValue> = {};
    for (const [key, raw] of Object.entries(row)) {
      const target = mapping[key] ?? "";
      if (target === "") {
        continue;
      }
      out[target] = valueFor(byName.get(target), raw);
    }
    return out;
  });
}

/** Best-effort identity mapping: fieldname first, then the visible label. */
function initialMapping(headers: readonly string[], fields: readonly ListMetaField[]): Record<string, string> {
  const byName = new Map(fields.map((field) => [field.fieldname, field]));
  const byLabel = new Map(
    fields
      .filter((field) => field.label !== null && field.label !== "")
      .map((field) => [field.label?.trim().toLowerCase() ?? "", field.fieldname]),
  );
  const out: Record<string, string> = {};
  for (const header of headers) {
    if (header === "") {
      continue;
    }
    if (header === "name" || byName.has(header)) {
      out[header] = header;
      continue;
    }
    const label = byLabel.get(header.trim().toLowerCase());
    out[header] = label ?? "";
  }
  return out;
}

function fieldLabel(field: ListMetaField): string {
  return field.label !== null && field.label !== "" ? field.label : field.fieldname;
}

export function DataImportDialog(props: DataImportDialogProps) {
  const [fileName, setFileName] = createSignal("");
  const [headers, setHeaders] = createSignal<string[]>([]);
  const [rawRows, setRawRows] = createSignal<Array<Record<string, string>>>([]);
  const [mapping, setMapping] = createSignal<Record<string, string>>({});
  const [rows, setRows] = createSignal<JsonValue[]>([]);
  const [mode, setMode] = createSignal<"insert" | "upsert">("insert");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [report, setReport] = createSignal<ImportReport | null>(null);

  const reset = (): void => {
    setFileName("");
    setHeaders([]);
    setRawRows([]);
    setMapping({});
    setRows([]);
    setError(null);
    setBusy(false);
    setReport(null);
  };

  // A reopened dialog starts on a clean slate; a previous report must not look
  // like the result of the file the operator just chose.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        reset();
      }
    },
  );

  const read = async (file: File | undefined): Promise<void> => {
    setError(null);
    setReport(null);
    setHeaders([]);
    setRawRows([]);
    setMapping({});
    setRows([]);
    if (file === undefined) {
      setFileName("");
      return;
    }
    setFileName(file.name);
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith(".json")) {
        const parsed: unknown = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
            ? ((parsed as { data: unknown[] }).data)
            : null;
        if (list === null) {
          throw new Error("JSON must be an array of objects");
        }
        const objects = list.filter(
          (row): row is Record<string, JsonValue> =>
            row !== null && typeof row === "object" && !Array.isArray(row),
        );
        if (objects.length !== list.length) {
          throw new Error("every JSON row must be an object");
        }
        setHeaders([...new Set(objects.flatMap((row) => Object.keys(row)))]);
        setRawRows([]);
        setMapping({});
        setRows(objects);
      } else {
        const table = parseCsv(text);
        const records = csvRecords(table);
        const nextMapping = initialMapping(table.headers, props.meta.fields);
        setHeaders(table.headers);
        setRawRows(records);
        setMapping(nextMapping);
        setRows(mapped(records, nextMapping, props.meta.fields));
      }
    } catch (cause) {
      setError(
        cause instanceof CsvError || cause instanceof Error
          ? cause.message
          : tOr("views.list.import_invalid", "Could not read the file."),
      );
    }
  };

  const run = async (): Promise<void> => {
    if (busy() || rows().length === 0) {
      return;
    }
    if (rows().length > 1000) {
      setError(tOr("views.list.import_too_many", "At most 1000 rows per import."));
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/data/import/${encodeURIComponent(props.doctype)}`,
      body: { rows: rows(), mode: mode() },
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, tOr("views.list.import_failed", "The import failed.")));
      return;
    }
    const body = outcome.body as ImportReport;
    setReport({
      inserted: body.inserted ?? 0,
      updated: body.updated ?? 0,
      errors: Array.isArray(body.errors) ? body.errors : [],
    });
    props.onImported();
  };

  const previewHeaders = (): string[] => {
    if (rawRows().length === 0) {
      return headers().slice(0, 12);
    }
    return [...new Set(Object.values(mapping()).filter((target) => target !== ""))].slice(0, 12);
  };

  const changeMapping = (header: string, target: string): void => {
    const next = { ...mapping(), [header]: target };
    setMapping(next);
    setRows(mapped(rawRows(), next, props.meta.fields));
  };

  return (
    <Dialog
      open={props.open}
      title={tOr("views.list.import_title", "Import into {doctype}", [
        ["doctype", props.doctype],
      ])}
      description={tOr(
        "views.list.import_description",
        "Upload a CSV or JSON file. CSV headers must be fieldnames; export a page first for a template.",
      )}
      onClose={props.onClose}
      class="sm:max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {tOr("common.close", "Close")}
          </Button>
          <Button
            variant="default"
            disabled={busy() || rows().length === 0}
            onClick={() => void run()}
          >
            {busy() ? tOr("views.list.importing", "Importing…") : tOr("views.list.import_run", "Import")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium">{tOr("views.list.import_file", "File")}</span>
          <Input
            type="file"
            accept=".csv,.json,text/csv,application/json"
            onChange={(event) => void read(event.currentTarget.files?.[0])}
          />
          <Show when={fileName() !== ""}>
            <span class="text-xs text-muted-foreground">{fileName()}</span>
          </Show>
        </label>

        <div class="flex flex-wrap items-end gap-3">
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">{tOr("views.list.import_mode", "Mode")}</span>
            <Select
              value={mode()}
              onChange={(event) => setMode(event.currentTarget.value === "upsert" ? "upsert" : "insert")}
            >
              <option value="insert">{tOr("views.list.import_insert", "Insert new documents")}</option>
              <option value="upsert">{tOr("views.list.import_upsert", "Update when a row has a name")}</option>
            </Select>
          </label>
          <span class="pb-2 text-sm tabular-nums text-muted-foreground">
            {tOr("views.list.import_rows", "{count} rows", [["count", String(rows().length)]])}
          </span>
        </div>

        <Show when={error()}>
          {(message) => (
            <p class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>

        <Show when={report()}>
          {(result) => (
            <div class="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm" role="status">
              <p class="font-medium text-foreground">
                {tOr("views.list.import_done", "Imported: {inserted} new, {updated} updated.", [
                  ["inserted", String(result().inserted)],
                  ["updated", String(result().updated)],
                ])}
              </p>
              <Show when={result().errors.length > 0}>
                <p class="text-destructive">
                  {tOr("views.list.import_errors", "{count} rows failed.", [
                    ["count", String(result().errors.length)],
                  ])}
                </p>
                <ul class="max-h-32 overflow-auto text-xs text-muted-foreground">
                  {result().errors.slice(0, 20).map((row) => (
                    <li>
                      #{row.row + 1}: {row.error}
                    </li>
                  ))}
                </ul>
              </Show>
            </div>
          )}
        </Show>

        <Show when={rawRows().length > 0}>
          <div class="flex flex-col gap-2">
            <p class="text-xs font-medium text-foreground">
              {tOr("views.list.import_map", "Column mapping")}
            </p>
            <div class="max-h-48 overflow-auto rounded-lg border">
              <table class="w-full border-collapse text-left text-xs">
                <thead class="bg-muted">
                  <tr>
                    <th scope="col" class="px-2 py-1.5 font-medium">
                      {tOr("views.list.import_column", "CSV column")}
                    </th>
                    <th scope="col" class="px-2 py-1.5 font-medium">
                      {tOr("views.list.import_target", "Desk field")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {headers().map((header) => (
                    <tr class="border-t border-border/60">
                      <td class="max-w-48 truncate px-2 py-1.5">{header}</td>
                      <td class="px-2 py-1">
                        <Select
                          value={mapping()[header] ?? ""}
                          onChange={(event) => changeMapping(header, event.currentTarget.value)}
                        >
                          <option value="">
                            {tOr("views.list.import_skip", "Ignore column")}
                          </option>
                          {props.meta.fields
                            .filter(
                              (field) =>
                                !["Tab Break", "Section Break", "Column Break"].includes(
                                  field.fieldtype,
                                ),
                            )
                            .map((field) => (
                              <option value={field.fieldname}>{fieldLabel(field)}</option>
                            ))}
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Show>

        <div class="flex flex-col gap-2">
          <p class="text-xs font-medium text-foreground">{tOr("views.list.import_preview", "Preview")}</p>
          <Show
            when={rows().length > 0}
            fallback={
              <p class="rounded-lg border border-dashed px-3 py-5 text-center text-xs text-muted-foreground">
                {tOr("views.list.import_empty", "Choose a CSV or JSON file to preview.")}
              </p>
            }
          >
            <div class="max-h-56 overflow-auto rounded-lg border">
              <table class="w-full min-w-max border-collapse text-left text-xs">
                <thead class="sticky top-0 bg-muted">
                  <tr>
                    {previewHeaders().map((header) => (
                      <th scope="col" class="px-2 py-1.5 font-medium">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows().slice(0, 5).map((row) => (
                    <tr class="border-t border-border/60">
                      {previewHeaders().map((header) => (
                        <td class="max-w-48 truncate px-2 py-1.5">
                          {(() => {
                            const value = (row as Record<string, JsonValue>)[header];
                            return typeof value === "string" ? value : JSON.stringify(value ?? "");
                          })()}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Show>
        </div>
      </div>
    </Dialog>
  );
}

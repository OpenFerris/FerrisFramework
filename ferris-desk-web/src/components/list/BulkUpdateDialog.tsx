/**
 * Frappe's Bulk Update, wired to `POST /api/data/bulk-update/{doctype}`.
 *
 * Several fields and values applied to every selected document; the server
 * authorizes each document on its own and returns per-row failures. This is the
 * safe alternative to editing the table row by row when a field changes for a
 * selection.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/input";
import { apiRequest, errorText } from "@/lib/effects";
import { canonicalDecimal } from "@/lib/decimal";
import type { ListMeta, ListMetaField } from "@/lib/list-meta";
import type { JsonValue } from "@/types/bridge";

export interface BulkUpdateDialogProps {
  open: boolean;
  doctype: string;
  names: readonly string[];
  meta: ListMeta;
  onClose: () => void;
  onUpdated: () => void;
}

const LAYOUT = new Set(["Tab Break", "Section Break", "Column Break"]);

function editable(meta: ListMeta): ListMetaField[] {
  return meta.fields.filter(
    (field) => !LAYOUT.has(field.fieldtype) && field.fieldname !== "name",
  );
}

function cast(field: ListMetaField | undefined, raw: string): JsonValue {
  if (field === undefined) {
    return raw;
  }
  if (field.fieldtype === "Check") {
    return raw === "true";
  }
  if (field.fieldtype === "Int") {
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : raw;
  }
  if (field.fieldtype === "Currency" || field.fieldtype === "Percent") {
    return canonicalDecimal(raw) ?? raw;
  }
  if (["Float", "Rating"].includes(field.fieldtype)) {
    const value = Number(raw);
    return Number.isFinite(value) && raw.trim() !== "" ? value : raw;
  }
  if (field.fieldtype === "JSON" && raw.trim() !== "") {
    try {
      return JSON.parse(raw) as JsonValue;
    } catch {
      return raw;
    }
  }
  return raw;
}

interface EditRow {
  key: number;
  fieldname: string;
  value: string;
}

export function BulkUpdateDialog(props: BulkUpdateDialogProps) {
  const fields = () => editable(props.meta);
  const [rows, setRows] = createSignal<EditRow[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [result, setResult] = createSignal<{ updated: number; failed: number } | null>(null);
  let nextKey = 1;

  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    fields().find((candidate) => candidate.fieldname === fieldname);

  const blankRow = (): EditRow => {
    const used = new Set(rows().map((row) => row.fieldname));
    const candidate = fields().find((field) => !used.has(field.fieldname)) ?? fields()[0];
    return {
      key: nextKey++,
      fieldname: candidate?.fieldname ?? "",
      value: candidate?.fieldtype === "Check" ? "true" : "",
    };
  };

  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        setRows([]);
        setError(null);
        setResult(null);
        setBusy(false);
        return;
      }
      setRows([blankRow()]);
    },
  );

  const addRow = (): void => {
    setRows([...rows(), blankRow()]);
  };

  const updateRow = (key: number, patch: Partial<EditRow>): void => {
    setRows(rows().map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const removeRow = (key: number): void => {
    setRows(rows().filter((row) => row.key !== key));
  };

  const run = async (): Promise<void> => {
    if (busy() || props.names.length === 0) {
      return;
    }
    const values: Record<string, JsonValue> = {};
    for (const row of rows()) {
      const chosen = fieldFor(row.fieldname);
      if (chosen === undefined) {
        continue;
      }
      values[chosen.fieldname] = cast(chosen, row.value);
    }
    if (Object.keys(values).length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/data/bulk-update/${encodeURIComponent(props.doctype)}`,
      body: {
        names: [...props.names],
        values,
      },
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, tOr("views.list.bulk_failed", "The update failed.")));
      return;
    }
    const body = outcome.body as { updated?: unknown; errors?: unknown };
    const updated = typeof body.updated === "number" ? body.updated : 0;
    const failed = Array.isArray(body.errors) ? body.errors.length : 0;
    setResult({ updated, failed });
    props.onUpdated();
  };

  const valueControl = (row: EditRow) => {
    const field = fieldFor(row.fieldname);
    if (field?.fieldtype === "Check") {
      return (
        <Select
          value={row.value}
          onChange={(event) => updateRow(row.key, { value: event.currentTarget.value })}
        >
          <option value="true">{tOr("components.list.filter.yes", "Yes")}</option>
          <option value="false">{tOr("components.list.filter.no", "No")}</option>
        </Select>
      );
    }
    if (field?.fieldtype === "Select") {
      return (
        <Select
          value={row.value}
          onChange={(event) => updateRow(row.key, { value: event.currentTarget.value })}
        >
          <option value="">—</option>
          {(field.options ?? "")
            .split("\n")
            .map((option) => option.trim())
            .filter((option) => option !== "")
            .map((option) => (
              <option value={option}>{option}</option>
            ))}
        </Select>
      );
    }
    return (
      <Input
        type={
          field?.fieldtype === "Date"
            ? "date"
            : ["Int", "Float", "Currency", "Percent", "Rating"].includes(
                  field?.fieldtype ?? "",
                )
              ? "number"
              : "text"
        }
        value={row.value}
        onInput={(event) => updateRow(row.key, { value: event.currentTarget.value })}
      />
    );
  };

  return (
    <Dialog
      open={props.open}
      title={
        props.names.length === 1
          ? tOr("views.list.bulk_title_one", "Edit {count} document", [
              ["count", String(props.names.length)],
            ])
          : tOr("views.list.bulk_title", "Edit {count} documents", [
              ["count", String(props.names.length)],
            ])
      }
      description={tOr(
        "views.list.bulk_description",
        "Set one or more fields on every selected document. Each document is checked for write permission.",
      )}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {tOr("common.close", "Close")}
          </Button>
          <Button
            variant="default"
            disabled={busy() || rows().length === 0 || props.names.length === 0}
            onClick={() => void run()}
          >
            {busy() ? tOr("views.list.bulk_applying", "Applying…") : tOr("views.list.bulk_apply", "Apply")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
        <Show
          when={fields().length > 0}
          fallback={
            <p class="rounded-lg border border-dashed px-3 py-5 text-center text-xs text-muted-foreground">
              {tOr("views.list.bulk_no_fields", "This DocType has no editable field.")}
            </p>
          }
        >
          <For each={rows()}>
            {(row) => (
              <div class="flex items-end gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
                  <span class="font-medium">{tOr("views.list.bulk_field", "Field")}</span>
                  <Select
                    value={row.fieldname}
                    onChange={(event) => {
                      const fieldname = event.currentTarget.value;
                      const chosen = fieldFor(fieldname);
                      updateRow(row.key, {
                        fieldname,
                        value: chosen?.fieldtype === "Check" ? "true" : "",
                      });
                    }}
                  >
                    {fields().map((candidate) => (
                      <option value={candidate.fieldname}>
                        {candidate.label !== null && candidate.label !== ""
                          ? candidate.label
                          : candidate.fieldname}
                      </option>
                    ))}
                  </Select>
                </label>

                <label class="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
                  <span class="font-medium">{tOr("views.list.bulk_value", "Value")}</span>
                  {valueControl(row)}
                </label>

                <Show when={rows().length > 1}>
                  <Button
                    variant="outline"
                    class="mb-0.5 shrink-0"
                    aria-label={tOr("views.list.bulk_remove_field", "Remove field")}
                    onClick={() => removeRow(row.key)}
                  >
                    −
                  </Button>
                </Show>
              </div>
            )}
          </For>

          <div>
            <Button variant="outline" onClick={addRow}>
              + {tOr("views.list.bulk_add_field", "Add field")}
            </Button>
          </div>
        </Show>

        <Show when={error()}>
          {(message) => (
            <p class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>

        <Show when={result()}>
          {(report) => (
            <p class="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm" role="status">
              {tOr("views.list.bulk_done", "Updated {count} documents.", [
                ["count", String(report().updated)],
              ])}
              <Show when={report().failed > 0}>
                {" "}
                <span class="text-destructive">
                  {tOr("views.list.bulk_errors", "{count} documents failed.", [
                    ["count", String(report().failed)],
                  ])}
                </span>
              </Show>
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}

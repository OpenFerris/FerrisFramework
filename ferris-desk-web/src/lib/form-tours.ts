/**
 * Form Tours: the guided tours stored as `Form Tour` documents.
 *
 * The server already reads the stored rows through
 * `GET /api/doctype/form-tours/{doctype}`; this module is the typed client and
 * the defensive parser. A site without the metadata DocType gets an empty list,
 * which is the same contract as the endpoint.
 */

import { apiGet } from "@/lib/effects";

export interface FormTourStep {
  fieldname: string;
  title: string;
  description: string;
  /** Popover placement hint (`bottom`, `top`, `left`, `right`). */
  position: string;
  /** `eval:` expression that must be true to advance; empty means always. */
  nextCondition: string;
  isTableField: boolean;
  parentField: string;
}

export interface FormTour {
  name: string;
  title: string;
  referenceDoctype: string;
  saveOnCompletion: boolean;
  showFirstDocumentTour: boolean;
  includeNameField: boolean;
  steps: FormTourStep[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function step(value: unknown): FormTourStep | null {
  const item = record(value);
  if (item === null) {
    return null;
  }
  const fieldname = text(item["fieldname"]);
  const title = text(item["title"]);
  if (fieldname === "" || title === "") {
    return null;
  }
  return {
    fieldname,
    title,
    description: text(item["description"]),
    position: text(item["position"]) || "bottom",
    nextCondition: text(item["next_condition"]),
    isTableField: flag(item["is_table_field"]),
    parentField: text(item["parent_field"]),
  };
}

/** Parse the endpoint body, dropping malformed rows instead of failing the form. */
export function parseFormTours(body: unknown): FormTour[] {
  const envelope = record(body);
  const rows = envelope !== null && Array.isArray(envelope["tours"]) ? envelope["tours"] : [];
  return rows.flatMap((value) => {
    const item = record(value);
    if (item === null) {
      return [];
    }
    const name = text(item["name"]);
    const title = text(item["title"]);
    if (name === "" || title === "") {
      return [];
    }
    return [
      {
        name,
        title,
        referenceDoctype: text(item["reference_doctype"]),
        saveOnCompletion: flag(item["save_on_completion"]),
        showFirstDocumentTour: flag(item["show_first_document_tour"]),
        includeNameField: flag(item["include_name_field"]),
        steps: Array.isArray(item["steps"])
          ? item["steps"].flatMap((entry) => {
              const parsed = step(entry);
              return parsed === null ? [] : [parsed];
            })
          : [],
      },
    ];
  });
}

/** The tours declared for a DocType, oldest API failure yielding an empty list. */
export async function fetchFormTours(doctype: string): Promise<FormTour[]> {
  const clean = doctype.trim();
  if (clean === "") {
    return [];
  }
  const outcome = await apiGet(`/api/doctype/form-tours/${encodeURIComponent(clean)}`);
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return [];
  }
  return parseFormTours(outcome.body);
}

/** Whether a step has a target currently in the document. */
export function tourTarget(step: FormTourStep): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const field = step.parentField !== "" ? step.parentField : step.fieldname;
  // Prefer the field row: the outline then frames the label and the control,
  // like Frappe's tour, rather than only the input.
  return (
    document.querySelector<HTMLElement>(`[data-fieldname="${CSS.escape(field)}"]`) ??
    document.getElementById(`field-${field}`)
  );
}

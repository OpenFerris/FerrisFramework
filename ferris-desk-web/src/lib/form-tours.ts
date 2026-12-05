/**
 * Form Tours: the guided tours stored as `Form Tour` documents.
 *
 * The server already reads the stored rows through
 * `GET /api/doctype/form-tours/{doctype}`; this module is the typed client and
 * the defensive parser. A site without the metadata DocType gets an empty list,
 * which is the same contract as the endpoint.
 */

import type { FormView } from "@/types/bridge";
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
  hideButtons: boolean;
}

export interface FormTour {
  name: string;
  title: string;
  referenceDoctype: string;
  /** A tour the site disabled is stored metadata, but never shown. */
  enabled: boolean;
  /** Optional Desk path; empty applies to every form of the DocType. */
  route: string;
  /** Optional document name; empty applies to every document of the DocType. */
  referenceName: string;
  isStandard: boolean;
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
    hideButtons: flag(item["hide_buttons"]),
  };
}

/** `enabled` is a default-on flag: only an explicit false disables a tour. */
function enabledFlag(value: unknown): boolean {
  return value === undefined || value === null ? true : flag(value);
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
        enabled: enabledFlag(item["enabled"]),
        route: text(item["route"]),
        referenceName: text(item["reference_name"]),
        isStandard: flag(item["is_standard"]),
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

/** An empty route is global; a trailing `*` matches a path prefix. */
export function routeMatches(pattern: string, pathname: string): boolean {
  const clean = pattern.trim();
  if (clean === "") {
    return true;
  }
  if (clean.endsWith("*")) {
    return pathname.startsWith(clean.slice(0, -1));
  }
  return pathname === clean;
}

/**
 * Whether a stored tour applies to the open route and document.
 *
 * `referenceName` narrows a tour to one existing document: on a new form, or on
 * a different name, it does not apply.
 */
export function tourApplies(
  tour: FormTour,
  pathname: string,
  view: { name: string; isNew: boolean },
): boolean {
  if (!tour.enabled || !routeMatches(tour.route, pathname)) {
    return false;
  }
  if (tour.referenceName !== "") {
    return !view.isNew && view.name === tour.referenceName;
  }
  return true;
}

/** The tab a field is rendered in, or `null` when the view does not declare it. */
export function tourTab(view: FormView, fieldname: string): string | null {
  const index = view.fields.findIndex((field) => field.fieldname === fieldname);
  if (index < 0) {
    return null;
  }
  for (const section of view.sections) {
    for (const item of section.items) {
      const itemIndex = "Field" in item ? item.Field : item.Table;
      if (itemIndex === index) {
        return section.tab;
      }
    }
  }
  return null;
}

/** Whether a step has a target currently in the document. */
export function tourTarget(step: FormTourStep): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  // A child-table cell lives inside the table field's row. Prefer the matching
  // descendant, then frame the whole table when the cell is not painted yet.
  if (step.isTableField && step.parentField !== "") {
    const parent = document.querySelector<HTMLElement>(
      `[data-fieldname="${CSS.escape(step.parentField)}"]`,
    );
    if (parent === null) {
      return null;
    }
    return (
      parent.querySelector<HTMLElement>(`[data-fieldname="${CSS.escape(step.fieldname)}"]`) ??
      parent
    );
  }
  const field = step.parentField !== "" ? step.parentField : step.fieldname;
  // Prefer the field row: the outline then frames the label and the control,
  // like Frappe's tour, rather than only the input.
  return (
    document.querySelector<HTMLElement>(`[data-fieldname="${CSS.escape(field)}"]`) ??
    document.getElementById(`field-${field}`)
  );
}

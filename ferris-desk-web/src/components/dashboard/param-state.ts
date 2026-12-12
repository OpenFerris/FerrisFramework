
/**
 * The `FieldState` a widget parameter produces.
 *
 * A parameter is edited through the form controls but it is not a document
 * field: the mapping below is the same one the reference panel uses
 * (`params/fieldtype.rs`), and it exists so `depends_on` can be evaluated by
 * the core's own rule engine against the parameter draft. The dashboard never
 * implements that language a second time.
 *
 * Widget parameters carry a plain string, so the value is spelled the way the
 * form model expects it (`text` plus the `checked` flag a `Check` reads).
 */

import type { FieldState } from "@/types/bridge";

import { paramFieldtype, type WidgetParam } from "@/lib/dashboard";

/** A parameter value as the form field model spells it. */
export function fieldValue(value: string) {
  return { text: value, checked: value === "1" };
}

/**
 * The `options` string the chosen control reads.
 *
 * A `Select` joins its values with newlines (the same shape `DynField` has);
 * a Legacy `doctype` parameter always points at `DocType`; `Link`, `Table
 * MultiSelect`, `Currency`, `Barcode` and `HTML` take their first option.
 */
export function optionsFor(param: WidgetParam, fieldtype: string): string | null {
  if (fieldtype === "Select") {
    return param.options.length === 0 ? null : param.options.join("\n");
  }
  if (fieldtype === "Link" && param["value-type"] === "doctype") {
    return "DocType";
  }
  if (
    fieldtype === "Link" ||
    fieldtype === "Dynamic Link" ||
    fieldtype === "Table MultiSelect" ||
    fieldtype === "Currency" ||
    fieldtype === "Barcode" ||
    fieldtype === "HTML"
  ) {
    return param.options[0] ?? null;
  }
  return null;
}

/** The `FieldState` a parameter produces, seeded with its stored value. */
export function paramFieldState(param: WidgetParam, value: string): FieldState {
  const fieldtype = paramFieldtype(param);
  return {
    fieldname: param.name,
    label: (param.label ?? "").trim() || param.name,
    fieldtype,
    options: optionsFor(param, fieldtype),
    link_filters: null,
    reqd: param.required,
    read_only: param.read_only,
    placeholder: param.placeholder ?? null,
    description: param.description ?? null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: param.depends_on ?? null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    defaulted: false,
    value: fieldValue(value),
    error: null,
  };
}

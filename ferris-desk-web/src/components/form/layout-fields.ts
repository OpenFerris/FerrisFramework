/**
 * Field catalogue and layout queries shared by the layout editor's panels.
 *
 * `Draft` is the inspector's editable copy of one field, seeded from the
 * effective metadata; the constants are the types the create dialog and the
 * inspector offer. The queries read the flat field list (breaks included) so
 * the canvas can point at the `Tab Break`/`Section Break`/`Column Break` that
 * opens a block, without the caller walking the list itself.
 */

import { itemIndex } from "@/lib/form-layout";
import type { FieldState, FormSection } from "@/types/bridge";

export const FIELD_TYPES = [
  "Data",
  "Text",
  "Small Text",
  "Long Text",
  "Text Editor",
  "Markdown Editor",
  "Code",
  "HTML Editor",
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Check",
  "Select",
  "Date",
  "Datetime",
  "Time",
  "Week",
  "Color",
  "Password",
  "Email",
  "Phone",
  "URL",
  "JSON",
  "Attach",
  "Attach Image",
  "Image",
  "Attachment Gallery",
  "Geolocation",
  "Signature",
  "Barcode",
  "Rating",
  "Duration",
  "Table MultiSelect",
  "Link",
  "Dynamic Link",
  "Table",
  "HTML",
  "Heading",
  "Button",
  "Widget",
  "Read Only",
  "Tab Break",
  "Section Break",
  "Column Break",
] as const;

export interface Draft {
  label: string;
  fieldtype: string;
  options: string;
  defaultValue: string;
  description: string;
  dependsOn: string;
  placeholder: string;
  reqd: boolean;
  hidden: boolean;
  readOnly: boolean;
  bold: boolean;
  allowOnSubmit: boolean;
  fetchFrom: string;
  fetchIfEmpty: boolean;
  precision: string;
  maxLength: string;
  minValue: string;
  maxValue: string;
  /** Listing properties, seeded from the effective metadata. */
  inListView: boolean;
  inStandardFilter: boolean;
  unique: boolean;
  /** Advanced properties the engine applies but the first section omits. */
  inGlobalSearch: boolean;
  ignoreUserPermissions: boolean;
  permlevel: string;
  mask: boolean;
}

export const EMPTY_DRAFT: Draft = {
  label: "",
  fieldtype: "Data",
  options: "",
  defaultValue: "",
  description: "",
  dependsOn: "",
  placeholder: "",
  reqd: false,
  hidden: false,
  readOnly: false,
  bold: false,
  allowOnSubmit: false,
  fetchFrom: "",
  fetchIfEmpty: false,
  precision: "",
  maxLength: "",
  minValue: "",
  maxValue: "",
  inListView: false,
  inStandardFilter: false,
  unique: false,
  inGlobalSearch: false,
  ignoreUserPermissions: false,
  permlevel: "",
  mask: false,
};

export function isBreak(field: FieldState): boolean {
  return (
    field.fieldtype === "Tab Break" ||
    field.fieldtype === "Section Break" ||
    field.fieldtype === "Column Break"
  );
}

/** The `Section Break` that opens a section, walking back from its first item. */
export function sectionBreakFor(
  sections: readonly FormSection[],
  fields: readonly FieldState[],
  tab: string,
  heading: string,
): FieldState | undefined {
  const sectionIndex = sections.findIndex(
    (section) => section.tab === tab && section.heading === heading,
  );
  if (sectionIndex < 0) {
    return undefined;
  }
  const section = sections[sectionIndex];
  const first = section?.items[0];
  if (first === undefined) {
    return undefined;
  }
  for (let index = itemIndex(first) - 1; index >= 0; index -= 1) {
    const field = fields[index];
    if (field === undefined) {
      break;
    }
    if (field.fieldtype === "Section Break") {
      return field;
    }
    if (field.fieldtype === "Tab Break") {
      break;
    }
  }
  return undefined;
}

/** The `Tab Break` named after a tab, when the metadata declares one. */
export function tabBreakFor(
  fields: readonly FieldState[],
  tab: string,
): FieldState | undefined {
  return fields.find(
    (field) => field.fieldtype === "Tab Break" && field.fieldname.trim() === tab,
  );
}

/** The column breaks of one section, in reading order, for direct selection. */
export function columnBreaksFor(
  sections: readonly FormSection[],
  fields: readonly FieldState[],
  tab: string,
  heading: string,
): FieldState[] {
  const breakField = sectionBreakFor(sections, fields, tab, heading);
  const start = breakField === undefined ? 0 : fields.indexOf(breakField) + 1;
  if (start < 0) {
    return [];
  }
  const out: FieldState[] = [];
  for (let index = start; index < fields.length; index += 1) {
    const field = fields[index];
    if (field === undefined) {
      break;
    }
    // The next section or tab closes the run: a column break there belongs
    // to the following section.
    if (field.fieldtype === "Section Break" || field.fieldtype === "Tab Break") {
      break;
    }
    if (field.fieldtype === "Column Break") {
      out.push(field);
    }
  }
  return out;
}

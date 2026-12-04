
/**
 * Widget-parameter conditions and layout.
 *
 * The settings panel is not a second form engine. `depends_on` is evaluated by
 * the core's own rule language through `evaluateRule` (the same wasm export the
 * form uses); this module only decides what the current draft makes visible and
 * how declarations group into tabs, sections and columns.
 *
 * Layout markers are ordinary `WidgetParam`s:
 * - `Tab Break` opens a tab; parameters before the first one sit in the
 *   implicit tab (an empty label renders as the catalogue's "General").
 * - `Section Break` opens a section in the current tab; parameters before the
 *   first one sit in the implicit section.
 * - `Column Break` starts another column, so N breaks mean N+1 columns (the
 *   sheet caps the painted columns at two — see `WidgetSettings`).
 * - `Heading` is a heading inside its section; `HTML` is skipped, exactly as
 *   the form renderer skips it.
 *
 * The contract (`WidgetParam`) has no `collapsible` flag, so the convention
 * lives in the marker's `options`, the only free-form metadata it carries:
 * `["collapsible"]` makes the section collapsible, and `["collapsed"]` also
 * starts it closed (it implies collapsible). A section without either flag
 * renders as before.
 *
 * A hidden marker hides its whole group: a `Section Break` whose condition is
 * false removes its fields from the panel *and* from required validation, so a
 * conditionally hidden required parameter can never block "Apply".
 */

import type { FieldState } from "@/types/bridge";

import {
  paramCarriesValue,
  paramControl,
  paramFieldtype,
  type WidgetParam,
} from "@/lib/dashboard";
import { paramFieldState } from "./param-state";

/** The only bridge the panel needs to the core: `eval_rule`. */
export type RuleEvaluator = (expression: string, fieldsJson: string) => boolean;

/** The three layout markers. */
const LAYOUT_MARKERS: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
]);

/** The form's grid supports four columns; the contract's markers add more. */
const MAX_SECTION_COLUMNS = 4;

export type ParamEntry =
  | { kind: "param"; param: WidgetParam }
  | { kind: "heading"; label: string };

export interface ParamSection {
  /** Empty for the implicit section; the painter shows the "General" label. */
  label: string;
  columns: number;
  collapsible: boolean;
  /** Initial state; `SectionCard` owns the live one. */
  collapsed: boolean;
  entries: ParamEntry[];
}

export interface ParamTab {
  /** Empty for the implicit tab; unique across the declaration. */
  key: string;
  label: string;
  sections: ParamSection[];
}

/* -------------------------------------------------------------------------- */
/* Conditions                                                                 */
/* -------------------------------------------------------------------------- */

/** A `FieldState` per declaration, seeded from the draft. */
export function paramFieldStates(
  params: readonly WidgetParam[],
  values: Readonly<Record<string, string>>,
): FieldState[] {
  return params.map((param) =>
    paramFieldState(param, values[param.name] ?? param.default ?? ""),
  );
}

/**
 * The parameter names the current draft makes visible.
 *
 * Hidden declarations (`param.hidden`) never appear; every other `depends_on`
 * is handed to the core unchanged, against the whole draft, so a condition may
 * read any other parameter by name or with the `doc.` prefix.
 */
export function visibleParamNames(
  params: readonly WidgetParam[],
  values: Readonly<Record<string, string>>,
  evaluate: RuleEvaluator,
): Set<string> {
  const fields = paramFieldStates(params, values);
  const fieldsJson = JSON.stringify(fields);
  const visible = new Set<string>();
  params.forEach((param, index) => {
    const field = fields[index];
    if (param.hidden || field === undefined) {
      return;
    }
    if (field.depends_on === null || evaluate(field.depends_on, fieldsJson)) {
      visible.add(param.name);
    }
  });
  return visible;
}

/* -------------------------------------------------------------------------- */
/* Layout                                                                     */
/* -------------------------------------------------------------------------- */

/** The declared columns of a `Section Break` and its collapsible flags. */
export function paramSectionFlags(param: WidgetParam): {
  collapsible: boolean;
  collapsed: boolean;
} {
  const flags = new Set(param.options.map((option) => option.trim().toLowerCase()));
  const collapsible = flags.has("collapsible") || flags.has("collapsed");
  return { collapsible, collapsed: collapsible && flags.has("collapsed") };
}

/**
 * Group the visible parameters into tabs, sections and columns.
 *
 * A declaration without layout markers keeps the historical shape: one
 * implicit tab and one section per `group`. A declaration with markers follows
 * them. Empty tabs, sections and groups are dropped, so a condition that hides
 * every field of a tab does not paint an empty strip.
 */
export function buildParamLayout(
  params: readonly WidgetParam[],
  isVisible: (param: WidgetParam) => boolean,
): ParamTab[] {
  const declaredLayout = params.some((param) =>
    LAYOUT_MARKERS.has(paramFieldtype(param)),
  );
  return declaredLayout
    ? markerLayout(params, isVisible)
    : groupLayout(params, isVisible);
}

/** The parameters the panel actually paints, in reading order. */
export function paintedParams(tabs: readonly ParamTab[]): WidgetParam[] {
  const out: WidgetParam[] = [];
  for (const tab of tabs) {
    for (const section of tab.sections) {
      for (const entry of section.entries) {
        if (entry.kind === "param") {
          out.push(entry.param);
        }
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

export type ParamErrorCode = "required" | "number" | "json";

/**
 * Validate the painted parameters only.
 *
 * The caller passes `paintedParams(...)`, never the raw declaration: a required
 * parameter hidden by `depends_on` (or by a hidden section) is not on screen and
 * must not block "Apply". Layout markers and display-only fields carry no
 * value and are skipped, exactly as `applyParams` skips them.
 */
export function validateParamValues(
  params: readonly WidgetParam[],
  values: Readonly<Record<string, string>>,
): Record<string, ParamErrorCode> {
  const errors: Record<string, ParamErrorCode> = {};
  for (const param of params) {
    if (!paramCarriesValue(param) || param.read_only) {
      continue;
    }
    const value = values[param.name] ?? "";
    if (param.required && value.trim() === "") {
      errors[param.name] = "required";
      continue;
    }
    const control = paramControl(param);
    if (value.trim() !== "" && control === "number" && !Number.isFinite(Number(value))) {
      errors[param.name] = "number";
    }
    if (value.trim() !== "" && control === "json") {
      try {
        JSON.parse(value);
      } catch {
        errors[param.name] = "json";
      }
    }
  }
  return errors;
}

/* -------------------------------------------------------------------------- */
/* Builders                                                                   */
/* -------------------------------------------------------------------------- */

interface TabDraft {
  key: string;
  label: string;
  hidden: boolean;
  sections: SectionDraft[];
}

interface SectionDraft {
  label: string;
  columns: number;
  collapsible: boolean;
  collapsed: boolean;
  hidden: boolean;
  entries: ParamEntry[];
}

function newSection(
  label: string,
  columns: number,
  flags: { collapsible: boolean; collapsed: boolean },
  hidden: boolean,
): SectionDraft {
  return { label, columns, ...flags, hidden, entries: [] };
}

function markerLayout(
  params: readonly WidgetParam[],
  isVisible: (param: WidgetParam) => boolean,
): ParamTab[] {
  const tabs: TabDraft[] = [];
  let tabIndex = 0;
  let tab: TabDraft = { key: "", label: "", hidden: false, sections: [] };
  let section = newSection("", 1, { collapsible: false, collapsed: false }, false);
  tab.sections.push(section);
  tabs.push(tab);

  for (const param of params) {
    const fieldtype = paramFieldtype(param);
    if (fieldtype === "Tab Break") {
      tab = {
        key: param.name.trim() !== "" ? param.name : `tab-${tabIndex}`,
        label: paramLabel(param),
        hidden: !isVisible(param),
        sections: [],
      };
      tabIndex += 1;
      section = newSection("", 1, { collapsible: false, collapsed: false }, false);
      tab.sections.push(section);
      tabs.push(tab);
      continue;
    }
    if (fieldtype === "Section Break") {
      section = newSection(
        paramLabel(param),
        1,
        paramSectionFlags(param),
        !isVisible(param),
      );
      tab.sections.push(section);
      continue;
    }
    if (fieldtype === "Column Break") {
      if (isVisible(param) && !section.hidden && !tab.hidden) {
        section.columns = Math.min(MAX_SECTION_COLUMNS, section.columns + 1);
      }
      continue;
    }
    if (fieldtype === "HTML" || !isVisible(param) || section.hidden || tab.hidden) {
      continue;
    }
    if (fieldtype === "Heading") {
      section.entries.push({ kind: "heading", label: paramLabel(param) });
    } else {
      section.entries.push({ kind: "param", param });
    }
  }

  return finish(tabs);
}

/**
 * The marker-free shape: a section per `group`, the implicit section last.
 *
 * `Heading` rows keep their place inside the current group; layout breaks
 * cannot appear here because their presence selects `markerLayout`.
 */
function groupLayout(
  params: readonly WidgetParam[],
  isVisible: (param: WidgetParam) => boolean,
): ParamTab[] {
  const sections: SectionDraft[] = [];
  let current: SectionDraft | null = null;

  const ensure = (label: string): SectionDraft => {
    if (current === null || current.label !== label) {
      current = newSection(label, 1, { collapsible: false, collapsed: false }, false);
      sections.push(current);
    }
    return current;
  };

  for (const param of params) {
    const fieldtype = paramFieldtype(param);
    if (fieldtype === "HTML" || !isVisible(param)) {
      continue;
    }
    const label = (param.group ?? "").trim();
    if (fieldtype === "Heading") {
      ensure(label).entries.push({ kind: "heading", label: paramLabel(param) });
      continue;
    }
    ensure(label).entries.push({ kind: "param", param });
  }

  if (sections.length === 0) {
    return [];
  }
  return [{ key: "", label: "", sections: sections.map(finishSection) }];
}

function finish(tabs: readonly TabDraft[]): ParamTab[] {
  const out: ParamTab[] = [];
  for (const tab of tabs) {
    if (tab.hidden) {
      continue;
    }
    const sections = tab.sections
      .filter((section) => !section.hidden && section.entries.length > 0)
      .map(finishSection);
    if (sections.length > 0) {
      out.push({ key: tab.key, label: tab.label, sections });
    }
  }
  // A single tab paints no strip (`FormBody` does the same), so its label
  // would be lost. Give it to the implicit first section instead.
  if (out.length === 1 && out[0]!.label !== "") {
    const first = out[0]!.sections[0];
    if (first !== undefined && first.label === "") {
      first.label = out[0]!.label;
    }
  }
  return out;
}

function finishSection(section: SectionDraft): ParamSection {
  return {
    label: section.label,
    columns: section.columns,
    collapsible: section.collapsible,
    collapsed: section.collapsed,
    entries: section.entries,
  };
}

function paramLabel(param: WidgetParam): string {
  return (param.label ?? "").trim() || param.name;
}

/**
 * The parts of `DynMeta` the form page renders but `FormView` does not project.
 *
 * `FormView` is the core's rendering contract: labels, flags, layout and the
 * document. Three pieces of the reference form read the raw metadata instead,
 * exactly like the Leptos Desk:
 *
 * - the declared `DocType Action` rows (sidebar and "⋯" menu);
 * - the effective per-field properties the layout editor inspects;
 * - the collection views a DocType declares, for the settings tabs.
 *
 * `DynMeta` belongs to Core and has no generated TypeScript file, so every
 * reader here is defensive: a missing key is an empty value, never a throw.
 */

import type { WidgetParam } from "@/components/dashboard/types";
import type {
  ActionContext,
  ActionPlacement,
  ActionRefresh,
  ActionResultView,
  ActionTarget,
  ActionVariant,
  DeclaredAction,
} from "@/lib/action-model";

export type { DeclaredAction } from "@/lib/action-model";

/**
 * The subset the surfaces ported before the action rework still read.
 *
 * New code consumes `DeclaredAction`; `actionKind`/`actionLabel` accept either
 * shape because a parsed row is structurally one. Kept so the form sidebar and
 * the collection bar keep compiling until B2/B4 migrate them.
 */
export interface DocTypeAction {
  name: string;
  label: string;
  actionType: string;
  action: string;
  group: string | null;
  hidden: boolean;
}

export type ActionKind =
  | { kind: "route"; href: string }
  | { kind: "method"; name: string }
  | { kind: "widget"; app: string | null; widget: string };

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (typeof value !== "string") {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  return (allowed as readonly string[]).includes(normalized) ? (normalized as T) : fallback;
}

const CONTEXTS = ["document", "collection", "both", "global"] as const;
const TARGETS = ["document", "selection", "query", "none"] as const;
const PLACEMENTS = ["menu", "toolbar", "primary", "button"] as const;
const VARIANTS = ["default", "primary", "danger"] as const;
const REFRESHES = ["auto", "document", "list", "none"] as const;
const RESULT_VIEWS = ["toast", "dialog", "none"] as const;

/**
 * The wire spells the two combined contexts out; the model keeps one value.
 *
 * Unknown or missing values fall back to `document`, the DocType default, so a
 * malformed row still renders instead of disappearing.
 */
function readContext(value: unknown): ActionContext {
  if (typeof value !== "string") {
    return "document";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "document + collection" || normalized === "both") {
    return "both";
  }
  return oneOf(normalized, CONTEXTS, "document");
}

/** What an action receives when its row does not name a target. */
function derivedTarget(context: ActionContext): ActionTarget {
  if (context === "collection") {
    return "selection";
  }
  if (context === "global") {
    return "none";
  }
  return "document";
}

/** One `Widget Param` row, shared with dashboard widgets. */
function readWidgetParam(entry: unknown): WidgetParam | null {
  const param = record(entry);
  if (param === null) {
    return null;
  }
  const name = text(param["name"]);
  if (name === "") {
    return null;
  }
  // `value-type` is the WIT spelling; `value_type` is accepted defensively for
  // a hand-written fixture.
  const valueType =
    text(param["value-type"]) !== ""
      ? text(param["value-type"])
      : text(param["value_type"]);
  return {
    name,
    label: optionalText(param["label"]),
    "value-type": valueType !== "" ? valueType : "string",
    default: optionalText(param["default"]),
    options: list(param["options"]).filter(
      (option): option is string => typeof option === "string",
    ),
    required: param["required"] === true,
    description: optionalText(param["description"]),
    group: optionalText(param["group"]),
    placeholder: optionalText(param["placeholder"]),
    depends_on: optionalText(param["depends_on"]),
    read_only: param["read_only"] === true,
    hidden: param["hidden"] === true,
  };
}

function readParams(value: unknown): WidgetParam[] {
  return list(value).flatMap((entry) => {
    const param = readWidgetParam(entry);
    return param === null ? [] : [param];
  });
}

/**
 * The declared actions, hidden rows included (the caller filters).
 *
 * Every wire field is read defensively: the response is metadata, and a row
 * written before the rework must still produce a usable `DeclaredAction` with
 * the documented defaults (`context: document`, `target: document`,
 * `placement: menu`, `variant: default`, `refresh: auto`,
 * `resultView: toast`).
 */
export function readActions(meta: unknown): DeclaredAction[] {
  const source = record(meta);
  if (source === null) {
    return [];
  }
  const metaDoctype = text(source["name"]);
  return list(source["actions"]).flatMap((entry) => {
    const action = record(entry);
    if (action === null) {
      return [];
    }
    const label = text(action["label"]);
    const order = action["order"];
    const successMessage = text(action["success_message"]);
    const context = readContext(action["context"]);
    const target = oneOf(action["target"], TARGETS, derivedTarget(context));
    return [
      {
        name: text(action["name"]),
        doctype: text(action["document_type"]) || metaDoctype,
        label,
        actionType: text(action["action_type"]) || "Server Action",
        action: text(action["action"]),
        context,
        target,
        placement: oneOf(action["placement"], PLACEMENTS, "menu"),
        group: text(action["group"]),
        order: typeof order === "number" && Number.isFinite(order) ? order : 0,
        icon: text(action["icon"]),
        variant: oneOf(action["variant"], VARIANTS, "default"),
        description: text(action["description"]),
        requires: text(action["requires"]),
        visibleIf: text(action["visible_if"]),
        enabledIf: text(action["enabled_if"]),
        showDisabled: action["show_disabled"] === true,
        confirm: action["confirm"] === true,
        confirmMessage: text(action["confirm_message"]),
        params: readParams(action["params"]),
        // The storage default is the label; resolve it here so every surface
        // paints the same success text.
        successMessage: successMessage.trim() !== "" ? successMessage : label,
        refresh: oneOf(action["refresh"], REFRESHES, "auto"),
        resultView: oneOf(action["result_view"], RESULT_VIEWS, "toast"),
        rowAction: action["row_action"] === true,
        hidden: action["hidden"] === true,
        app: text(action["app"]),
        managed: action["managed"] === true,
      },
    ];
  });
}

/** The rows the UI offers: declared, not hidden, and naming something. */
export function visibleActions(meta: unknown): DeclaredAction[] {
  return readActions(meta).filter(
    (action) => !action.hidden && action.action.trim() !== "",
  );
}

/**
 * How one row is executed, mirroring `topbar/menu.rs::menu_actions`.
 *
 * A `Route` navigates; a `Widget` names an app world (`app/widget`,
 * `app:widget` or a bare widget); everything else is a server method.
 */
export function actionKind(action: DocTypeAction): ActionKind | null {
  const value = action.action.trim();
  if (value === "") {
    return null;
  }
  const type = action.actionType.toLowerCase();
  if (type === "route" || type === "url") {
    return { kind: "route", href: value };
  }
  if (type === "widget") {
    const separator = value.search(/[/:]/);
    if (separator < 0) {
      return { kind: "widget", app: null, widget: value };
    }
    const app = value.slice(0, separator).trim();
    const widget = value.slice(separator + 1).trim();
    if (widget === "") {
      return null;
    }
    return { kind: "widget", app: app === "" ? null : app, widget };
  }
  return { kind: "method", name: value };
}

/** The label a row shows: its own, else the thing it invokes. */
export function actionLabel(action: DocTypeAction): string {
  const label = action.label.trim();
  return label !== "" ? label : action.action;
}

export interface ConnectionDocument {
  name: string;
  title: string | null;
}

export interface ConnectionGroup {
  linkDoctype: string;
  linkFieldname: string;
  group: string | null;
  count: number;
  documents: ConnectionDocument[];
}

/** `GET /api/doctype/connections/{doctype}/{name}` -> its groups. */
export function readConnections(body: unknown): ConnectionGroup[] {
  const source = record(body);
  if (source === null) {
    return [];
  }
  return list(source["connections"]).flatMap((entry) => {
    const group = record(entry);
    if (group === null) {
      return [];
    }
    return [
      {
        linkDoctype: text(group["link_doctype"]),
        linkFieldname: text(group["link_fieldname"]),
        group: typeof group["group"] === "string" ? group["group"] : null,
        count: typeof group["count"] === "number" ? group["count"] : 0,
        documents: list(group["documents"]).flatMap((raw) => {
          const document = record(raw);
          if (document === null) {
            return [];
          }
          const name = text(document["name"]);
          if (name === "") {
            return [];
          }
          return [
            {
              name,
              title:
                typeof document["title"] === "string" && document["title"].trim() !== ""
                  ? document["title"]
                  : null,
            },
          ];
        }),
      },
    ];
  });
}

/** One raw field of the effective metadata, when the endpoint sent it. */
export function readMetaField(
  meta: unknown,
  fieldname: string,
): Record<string, unknown> | null {
  const source = record(meta);
  if (source === null) {
    return null;
  }
  for (const entry of list(source["fields"])) {
    const field = record(entry);
    if (field !== null && text(field["fieldname"]) === fieldname) {
      return field;
    }
  }
  return null;
}

/** A field-flag property, read from the effective metadata (`false` if absent). */
export function metaFlag(meta: unknown, fieldname: string, property: string): boolean {
  return readMetaField(meta, fieldname)?.[property] === true;
}

/** A text/number property, read from the effective metadata. */
export function metaText(meta: unknown, fieldname: string, property: string): string {
  const value = readMetaField(meta, fieldname)?.[property];
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

export type ViewKind = "list" | "kanban" | "calendar" | "tree" | "gantt" | "report";

/**
 * The collection views the DocType declares, in the reference's fixed order.
 *
 * `list` is always present: it is the collection index of every DocType and
 * where the ordering/search settings apply.
 */
export function availableViews(meta: unknown): ViewKind[] {
  const source = record(meta) ?? {};
  const views: ViewKind[] = ["list"];
  if (source["in_kanban"] === true) {
    views.push("kanban");
  }
  if (source["in_calendar"] === true) {
    views.push("calendar");
  }
  if (source["in_tree_view"] === true) {
    views.push("tree");
  }
  if (source["in_gantt"] === true) {
    views.push("gantt");
  }
  if (source["in_report_view"] === true) {
    views.push("report");
  }
  return views;
}

export interface FieldOption {
  name: string;
  label: string;
}

function labelled(value: Record<string, unknown>): FieldOption {
  const name = text(value["fieldname"]);
  const label = text(value["label"]);
  return { name, label: label.trim() === "" ? name : label };
}

function metaFields(meta: unknown): Array<Record<string, unknown>> {
  const source = record(meta);
  if (source === null) {
    return [];
  }
  return list(source["fields"]).flatMap((entry) => {
    const field = record(entry);
    return field === null ? [] : [field];
  });
}

/** Fields a reader can use as a title/label. */
export function labelFields(meta: unknown): FieldOption[] {
  return metaFields(meta)
    .filter(
      (field) =>
        !["Section Break", "Column Break", "Tab Break", "Table", "HTML"].includes(
          text(field["fieldtype"]),
        ),
    )
    .map(labelled);
}

/** `Select` fields with more than one option, and `Link` fields. */
export function groupingFields(meta: unknown): FieldOption[] {
  return metaFields(meta)
    .filter((field) => {
      const type = text(field["fieldtype"]);
      if (type === "Link") {
        return true;
      }
      if (type !== "Select") {
        return false;
      }
      const options = text(field["options"]);
      return options.split(/\r?\n/).filter((option) => option.trim() !== "").length >= 2;
    })
    .map(labelled);
}

export function dateFields(meta: unknown): FieldOption[] {
  return metaFields(meta)
    .filter((field) => ["Date", "Datetime"].includes(text(field["fieldtype"])))
    .map(labelled);
}

export function selfLinkFields(meta: unknown): FieldOption[] {
  const source = record(meta) ?? {};
  const doctype = text(source["name"]);
  return metaFields(meta)
    .filter(
      (field) =>
        text(field["fieldtype"]) === "Link" && text(field["options"]).trim() === doctype,
    )
    .map(labelled);
}

export function progressFields(meta: unknown): FieldOption[] {
  return metaFields(meta)
    .filter((field) =>
      ["Percent", "Int", "Float"].includes(text(field["fieldtype"])),
    )
    .map(labelled);
}

/** The module segment of a DocType, for a Connections link. */
export function metaModule(meta: unknown): string {
  const source = record(meta);
  return source === null ? "" : text(source["module"]);
}

export const VIEW_LABELS: Record<ViewKind, string> = {
  list: "components.form.view.list",
  kanban: "components.form.view.kanban",
  calendar: "components.form.view.calendar",
  tree: "components.form.view.tree",
  gantt: "components.form.view.gantt",
  report: "components.form.view.report",
};

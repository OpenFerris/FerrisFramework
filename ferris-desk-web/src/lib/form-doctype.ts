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

/** The declared actions, hidden rows included (the caller filters). */
export function readActions(meta: unknown): DocTypeAction[] {
  const source = record(meta);
  if (source === null) {
    return [];
  }
  return list(source["actions"]).flatMap((entry) => {
    const action = record(entry);
    if (action === null) {
      return [];
    }
    return [
      {
        name: text(action["name"]),
        label: text(action["label"]),
        actionType: text(action["action_type"]),
        action: text(action["action"]),
        group: typeof action["group"] === "string" ? action["group"] : null,
        hidden: action["hidden"] === true,
      },
    ];
  });
}

/** The rows the UI offers: declared, not hidden, and naming something. */
export function visibleActions(meta: unknown): DocTypeAction[] {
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

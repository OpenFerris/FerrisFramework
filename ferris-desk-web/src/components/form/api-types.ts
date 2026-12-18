/**
 * Structural types for the engagement endpoints.
 *
 * `ts-rs` covers the form/list DTOs in `../bindings`; the collaboration
 * payloads live in `ferris-schema::contract::{engagement,activity,collaboration}`
 * and have no exported TypeScript file yet. These mirrors are minimal and
 * defensive on purpose: every optional field defaults, and the components
 * parse the server's JSON through `readRecord`/`readArray` instead of trusting
 * a cast. See the M3 report: generating these with the rest of `bindings/` is
 * the follow-up.
 */

export interface DocComment {
  id: string;
  doctype: string;
  docname: string;
  commented_by: string;
  body: string;
  created_at: string;
  parent: string | null;
}

export type ActivityKind =
  | "create"
  | "update"
  | "submit"
  | "cancel"
  | "amend"
  | "delete"
  | "comment"
  | "reply"
  | "like"
  | "email";

export interface ActivityEntry {
  kind: ActivityKind;
  actor: string;
  at: string;
  detail: string | null;
  fields: string[];
}

export interface Assignment {
  id: string;
  doctype: string;
  docname: string;
  assigned_to: string;
  assigned_by: string;
  created_at: string;
}

export interface Attachment {
  id: string;
  doctype: string;
  docname: string;
  file_name: string;
  file_url: string;
  file_size: number;
}

export interface Share {
  id: string;
  doctype: string;
  docname: string;
  user: string;
  read: boolean;
  write: boolean;
  share: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function parseComments(body: unknown): DocComment[] {
  return list(body).flatMap((entry) => {
    const item = record(entry);
    if (item === null) {
      return [];
    }
    return [
      {
        id: text(item["id"]),
        doctype: text(item["doctype"]),
        docname: text(item["docname"]),
        commented_by: text(item["commented_by"]),
        body: text(item["body"]),
        created_at: text(item["created_at"]),
        parent: typeof item["parent"] === "string" ? item["parent"] : null,
      },
    ];
  });
}

export function parseActivity(body: unknown): ActivityEntry[] {
  const kinds = new Set<string>([
    "create",
    "update",
    "submit",
    "cancel",
    "amend",
    "delete",
    "comment",
    "reply",
    "like",
    "email",
  ]);
  return list(body).flatMap((entry) => {
    const item = record(entry);
    if (item === null) {
      return [];
    }
    const kind = text(item["kind"]);
    return [
      {
        kind: (kinds.has(kind) ? kind : "update") as ActivityKind,
        actor: text(item["actor"]),
        at: text(item["at"]),
        detail: typeof item["detail"] === "string" ? item["detail"] : null,
        fields: list(item["fields"]).filter((field): field is string => typeof field === "string"),
      },
    ];
  });
}

export function parseAssignments(body: unknown): Assignment[] {
  return list(body).flatMap((entry) => {
    const item = record(entry);
    if (item === null) {
      return [];
    }
    return [
      {
        id: text(item["id"]),
        doctype: text(item["doctype"]),
        docname: text(item["docname"]),
        assigned_to: text(item["assigned_to"]),
        assigned_by: text(item["assigned_by"]),
        created_at: text(item["created_at"]),
      },
    ];
  });
}

export function parseAttachments(body: unknown): Attachment[] {
  return list(body).flatMap((entry) => {
    const item = record(entry);
    if (item === null) {
      return [];
    }
    return [
      {
        id: text(item["id"]),
        doctype: text(item["doctype"]),
        docname: text(item["docname"]),
        file_name: text(item["file_name"]),
        file_url: text(item["file_url"]),
        file_size: typeof item["file_size"] === "number" ? item["file_size"] : 0,
      },
    ];
  });
}

export function parseShares(body: unknown): Share[] {
  return list(body).flatMap((entry) => {
    const item = record(entry);
    if (item === null) {
      return [];
    }
    return [
      {
        id: text(item["id"]),
        doctype: text(item["doctype"]),
        docname: text(item["docname"]),
        user: text(item["user"]),
        read: flag(item["read"]),
        write: flag(item["write"]),
        share: flag(item["share"]),
      },
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* Runtime customization                                                      */
/* -------------------------------------------------------------------------- */

/** `ferris_schema::contract::customization::CustomFieldSpec`. */
export interface CustomFieldSpec {
  fieldname: string;
  label?: string;
  fieldtype: string;
  options?: string;
  insert_after?: string;
  reqd: boolean;
  default?: string;
  hidden: boolean;
  read_only: boolean;
}

/** `ferris_schema::contract::customization::PropertySetterSpec`. */
export interface PropertySetterSpec {
  fieldname: string | null;
  property: string;
  value: string;
}

/** `ferris_schema::contract::customization::Customization`. */
export interface Customization {
  fields: CustomFieldSpec[];
  properties: PropertySetterSpec[];
}

export function parseCustomization(body: unknown): Customization {
  const root = record(body) ?? {};
  return {
    fields: list(root["fields"]).flatMap((entry) => {
      const item = record(entry);
      if (item === null) {
        return [];
      }
      return [
        {
          fieldname: text(item["fieldname"]),
          label: typeof item["label"] === "string" ? item["label"] : undefined,
          fieldtype: text(item["fieldtype"]),
          options: typeof item["options"] === "string" ? item["options"] : undefined,
          insert_after:
            typeof item["insert_after"] === "string" ? item["insert_after"] : undefined,
          reqd: flag(item["reqd"]),
          default: typeof item["default"] === "string" ? item["default"] : undefined,
          hidden: flag(item["hidden"]),
          read_only: flag(item["read_only"]),
        },
      ];
    }),
    properties: list(root["properties"]).flatMap((entry) => {
      const item = record(entry);
      if (item === null) {
        return [];
      }
      return [
        {
          fieldname: typeof item["fieldname"] === "string" ? item["fieldname"] : null,
          property: text(item["property"]),
          value: text(item["value"]),
        },
      ];
    }),
  };
}

/**
 * The JSON-safe body of a spec.
 *
 * `CustomFieldSpec`'s optional keys are `string | undefined`, while `JsonValue`
 * has no `undefined`; serializing once removes the absent keys exactly as the
 * server would receive them.
 */
export function jsonBody(value: unknown): import("@bindings/serde_json/JsonValue").JsonValue {
  return JSON.parse(JSON.stringify(value)) as import("@bindings/serde_json/JsonValue").JsonValue;
}

/** Read one object/array body without a cast the compiler cannot check. */
export function asRecordOf(value: unknown): Record<string, unknown> | null {
  return record(value);
}

export function asListOf(value: unknown): unknown[] {
  return list(value);
}

export function asText(value: unknown): string {
  return text(value);
}

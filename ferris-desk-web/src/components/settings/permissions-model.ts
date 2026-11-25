/**
 * Role permissions: the pure matrix state.
 *
 * `ferris-web/src/views/settings_docperm/mod.rs` keeps two snapshots — `saved`
 * (what the server answered) and `draft` (what the checkboxes show) — and
 * derives "dirty", "which rows to upsert" and "which rows to delete" from the
 * pair. This module is that state machine without Leptos, so the rules that
 * decide whether a role is deleted wholesale can be tested directly.
 *
 * The custom-permission types (`/api/doctype/permissions/{doctype}/manage`) use
 * the same `DocPermState` role list but a different row shape; they are parsed
 * here too because the API adapter and the card share the contract.
 */

export const PERMISSION_RIGHTS = [
  "read",
  "write",
  "create",
  "delete",
  "submit",
  "cancel",
  "amend",
  "print",
  "email",
  "share",
  "report",
  "import",
  "export",
] as const;

export type PermissionRight = (typeof PERMISSION_RIGHTS)[number];

/** Catalogue key + English fallback, in the matrix's column order. */
export const RIGHT_LABELS: Record<
  PermissionRight,
  { key: string; fallback: string }
> = {
  read: { key: "views.docperm.right.read", fallback: "Read" },
  write: { key: "views.docperm.right.write", fallback: "Write" },
  create: { key: "views.docperm.right.create", fallback: "Create" },
  delete: { key: "views.docperm.right.delete", fallback: "Delete" },
  submit: { key: "views.docperm.right.submit", fallback: "Submit" },
  cancel: { key: "views.docperm.right.cancel", fallback: "Cancel" },
  amend: { key: "views.docperm.right.amend", fallback: "Amend" },
  print: { key: "views.docperm.right.print", fallback: "Print" },
  email: { key: "views.docperm.right.email", fallback: "Email" },
  share: { key: "views.docperm.right.share", fallback: "Share" },
  report: { key: "views.docperm.right.report", fallback: "Report" },
  import: { key: "views.docperm.right.import", fallback: "Import" },
  export: { key: "views.docperm.right.export", fallback: "Export" },
};

/**
 * One persisted `DocPerm` row, mirroring `ferris-auth`'s wire shape. `doctype`
 * is the `DocType` the rule applies to (the server's `doc_type` field).
 */
export interface DocPermRow {
  doctype: string;
  role: string;
  permlevel: number;
  read: boolean;
  write: boolean;
  create: boolean;
  delete: boolean;
  submit: boolean;
  cancel: boolean;
  amend: boolean;
  print: boolean;
  email: boolean;
  share: boolean;
  report: boolean;
  import: boolean;
  export: boolean;
  if_owner: boolean;
  apply_to_all_doctypes: boolean;
}

/** A blank level-0 row for one role. */
export function blankDocPermRow(doctype: string, role: string): DocPermRow {
  return {
    doctype,
    role,
    permlevel: 0,
    read: false,
    write: false,
    create: false,
    delete: false,
    submit: false,
    cancel: false,
    amend: false,
    print: false,
    email: false,
    share: false,
    report: false,
    import: false,
    export: false,
    if_owner: false,
    apply_to_all_doctypes: false,
  };
}

export function getRight(row: DocPermRow, right: PermissionRight): boolean {
  return row[right];
}

/** An immutable copy with one right changed. */
export function setRight(
  row: DocPermRow,
  right: PermissionRight,
  value: boolean,
): DocPermRow {
  return { ...row, [right]: value };
}

/** Whether the row grants anything at all (an empty row is deleted, not kept). */
export function rowHasRights(row: DocPermRow): boolean {
  return row.if_owner || PERMISSION_RIGHTS.some((right) => row[right]);
}

/* -------------------------------------------------------------------------- */
/* Defensive parsing                                                           */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** One stored row, or `null` when it has no role to key it by. */
export function parseDocPermRow(value: unknown): DocPermRow | null {
  if (!isRecord(value)) {
    return null;
  }
  const role = text(value.role).trim();
  if (role === "") {
    return null;
  }
  const row = blankDocPermRow(text(value.doctype), role);
  row.permlevel = Math.max(0, count(value.permlevel));
  row.if_owner = flag(value.if_owner);
  row.apply_to_all_doctypes = flag(value.apply_to_all_doctypes);
  for (const right of PERMISSION_RIGHTS) {
    row[right] = flag(value[right]);
  }
  return row;
}

export function parseDocPermRows(value: unknown): DocPermRow[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(parseDocPermRow)
    .filter((row): row is DocPermRow => row !== null);
}

/* -------------------------------------------------------------------------- */
/* Custom permission types                                                     */
/* -------------------------------------------------------------------------- */

export interface CustomPermissionGrant {
  perm_type: string;
  role: string;
  granted: boolean;
}

export interface PermissionMatrix {
  doctype: string;
  roles: string[];
  perm_types: string[];
  grants: CustomPermissionGrant[];
  /** Whether the caller may change the matrix (System Manager only). */
  editable: boolean;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
}

/** The `PermissionMatrix` endpoint's body; malformed parts become empty. */
export function parsePermissionMatrix(value: unknown): PermissionMatrix {
  const source = isRecord(value) ? value : {};
  const grants: CustomPermissionGrant[] = [];
  if (Array.isArray(source.grants)) {
    for (const entry of source.grants) {
      if (!isRecord(entry)) {
        continue;
      }
      const role = text(entry.role);
      const permType = text(entry.perm_type);
      if (role === "" || permType === "") {
        continue;
      }
      grants.push({ role, perm_type: permType, granted: flag(entry.granted) });
    }
  }
  return {
    doctype: text(source.doctype),
    roles: strings(source.roles),
    perm_types: strings(source.perm_types),
    grants,
    editable: flag(source.editable),
  };
}

/* -------------------------------------------------------------------------- */
/* The editable matrix                                                         */
/* -------------------------------------------------------------------------- */

export interface DocPermState {
  doctype: string;
  roles: string[];
  draft: Record<string, DocPermRow>;
  saved: Record<string, DocPermRow>;
  /** Rows at `permlevel > 0`, which this screen does not edit. */
  fieldLevelRows: number;
  /**
   * Roles that own at least one hidden row. `DELETE` removes every level for a
   * role, so these roles must never take that path.
   */
  fieldLevelRoles: string[];
}

/**
 * Combine the role list with the stored rows, exactly like
 * `MatrixState::assemble`: rows for a role the matrix endpoint did not list are
 * kept, and non-zero permission levels are counted but never edited.
 */
export function assembleDocPermState(
  doctype: string,
  matrix: PermissionMatrix,
  rows: DocPermRow[],
): DocPermState {
  const roles = new Set<string>(matrix.roles);
  const saved: Record<string, DocPermRow> = {};
  let fieldLevelRows = 0;
  const fieldLevelRoles = new Set<string>();

  for (const row of rows) {
    if (row.doctype !== "" && row.doctype !== doctype) {
      continue;
    }
    if (row.permlevel === 0) {
      roles.add(row.role);
      saved[row.role] = row;
    } else {
      fieldLevelRows += 1;
      fieldLevelRoles.add(row.role);
    }
  }

  const ordered = [...roles].sort();
  const draft: Record<string, DocPermRow> = {};
  for (const role of ordered) {
    draft[role] = saved[role] ?? blankDocPermRow(doctype, role);
  }
  return {
    doctype,
    roles: ordered,
    draft,
    saved,
    fieldLevelRows,
    fieldLevelRoles: [...fieldLevelRoles],
  };
}

export function draftRow(state: DocPermState, role: string): DocPermRow {
  return state.draft[role] ?? blankDocPermRow(state.doctype, role);
}

export function savedRow(state: DocPermState, role: string): DocPermRow {
  return state.saved[role] ?? blankDocPermRow(state.doctype, role);
}

function sameRow(left: DocPermRow, right: DocPermRow): boolean {
  if (left.permlevel !== right.permlevel || left.if_owner !== right.if_owner) {
    return false;
  }
  return PERMISSION_RIGHTS.every((right_) => left[right_] === right[right_]);
}

export function isDocPermDirty(state: DocPermState): boolean {
  return state.roles.some((role) => !sameRow(draftRow(state, role), savedRow(state, role)));
}

/** One immutable copy with a role's draft row edited. */
export function setDocPermRow(
  state: DocPermState,
  role: string,
  update: (row: DocPermRow) => DocPermRow,
): DocPermState {
  const current = draftRow(state, role);
  return { ...state, draft: { ...state.draft, [role]: update(current) } };
}

export interface DocPermChange {
  role: string;
  row: DocPermRow;
  /** Whether the server already stored a level-0 row for this role. */
  hadSavedRow: boolean;
}

/** Every role the user changed, in matrix order. */
export function docPermChanges(state: DocPermState): DocPermChange[] {
  const changes: DocPermChange[] = [];
  for (const role of state.roles) {
    const draft = draftRow(state, role);
    if (!sameRow(draft, savedRow(state, role))) {
      changes.push({ role, row: draft, hadSavedRow: state.saved[role] !== undefined });
    }
  }
  return changes;
}

/** Throw the draft away and go back to the server snapshot. */
export function restoreDocPermDraft(state: DocPermState): DocPermState {
  const draft: Record<string, DocPermRow> = {};
  for (const role of state.roles) {
    draft[role] = savedRow(state, role);
  }
  return { ...state, draft };
}

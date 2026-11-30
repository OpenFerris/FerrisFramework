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
  "set_user_permissions",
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
  set_user_permissions: {
    key: "views.docperm.right.set_user_permissions",
    fallback: "Set User Permissions",
  },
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
  set_user_permissions: boolean;
  if_owner: boolean;
  apply_to_all_doctypes: boolean;
}

/** A blank row for one role at `permlevel` (default: the ordinary level 0). */
export function blankDocPermRow(
  doctype: string,
  role: string,
  permlevel = 0,
): DocPermRow {
  return {
    doctype,
    role,
    permlevel,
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
    set_user_permissions: false,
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

/** Every permission level the Desk's matrix can create or edit. */
export const PERMLEVELS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

/**
 * A row's key. `(doctype, role, permlevel)` is the server's natural key;
 * `doctype` is fixed for one loaded matrix, so the in-memory key is the pair.
 * The level prefix makes the delimiter unambiguous no matter what a role is
 * called: keys are only ever looked up whole, never split.
 */
export function docPermKey(role: string, permlevel: number): string {
  return `${permlevel}:${role}`;
}

export interface DocPermState {
  doctype: string;
  /** Roles the matrix endpoint named, plus any role that owns a stored row. */
  roles: string[];
  /** Draft rows keyed by {@link docPermKey}; absent means "same as saved". */
  draft: Record<string, DocPermRow>;
  /** Every stored row for the DocType, all levels included. */
  saved: Record<string, DocPermRow>;
  /** Keys the user explicitly removed; the save DELETEs just those levels. */
  removed: string[];
}

/**
 * Combine the role list with the stored rows. Every level is kept: one role can
 * hold one rule per level, and the screen switches between them. Rows for a
 * role the matrix endpoint did not list are kept as well.
 */
export function assembleDocPermState(
  doctype: string,
  matrix: PermissionMatrix,
  rows: DocPermRow[],
): DocPermState {
  const roles = new Set<string>(matrix.roles);
  const saved: Record<string, DocPermRow> = {};

  for (const row of rows) {
    if (row.doctype !== "" && row.doctype !== doctype) {
      continue;
    }
    roles.add(row.role);
    saved[docPermKey(row.role, row.permlevel)] = row;
  }

  return {
    doctype,
    roles: [...roles].sort(),
    draft: {},
    saved,
    removed: [],
  };
}

/** Every permission level that currently has at least one stored row. */
export function storedPermlevels(state: DocPermState): number[] {
  const levels = new Set<number>();
  for (const row of Object.values(state.saved)) {
    levels.add(row.permlevel);
  }
  return [...levels].sort((left, right) => left - right);
}

/** The stored rows at one level, in role order. */
export function savedRowsAtLevel(state: DocPermState, permlevel: number): DocPermRow[] {
  return Object.values(state.saved)
    .filter((row) => row.permlevel === permlevel)
    .sort((left, right) => left.role.localeCompare(right.role));
}

/** Whether a stored row has been marked for removal but not saved yet. */
export function isRowRemoved(
  state: DocPermState,
  role: string,
  permlevel: number,
): boolean {
  return state.removed.includes(docPermKey(role, permlevel));
}

export function draftRow(
  state: DocPermState,
  role: string,
  permlevel: number,
): DocPermRow {
  const key = docPermKey(role, permlevel);
  return state.draft[key] ?? state.saved[key] ?? blankDocPermRow(state.doctype, role, permlevel);
}

export function savedRow(
  state: DocPermState,
  role: string,
  permlevel: number,
): DocPermRow {
  const key = docPermKey(role, permlevel);
  return state.saved[key] ?? blankDocPermRow(state.doctype, role, permlevel);
}

function sameRow(left: DocPermRow, right: DocPermRow): boolean {
  if (left.permlevel !== right.permlevel || left.if_owner !== right.if_owner) {
    return false;
  }
  return PERMISSION_RIGHTS.every((right_) => left[right_] === right[right_]);
}

export function isDocPermDirty(state: DocPermState): boolean {
  if (state.removed.length > 0) {
    return true;
  }
  return Object.entries(state.draft).some(([key, draft]) => {
    const saved = state.saved[key];
    return !sameRow(draft, saved ?? blankDocPermRow(state.doctype, draft.role, draft.permlevel));
  });
}

/** One immutable copy with one `(role, level)` draft row edited. */
export function setDocPermRow(
  state: DocPermState,
  role: string,
  permlevel: number,
  update: (row: DocPermRow) => DocPermRow,
): DocPermState {
  const key = docPermKey(role, permlevel);
  const current = draftRow(state, role, permlevel);
  return {
    ...state,
    draft: { ...state.draft, [key]: { ...update(current), permlevel } },
    // Editing a row the user had removed brings it back instead of leaving a
    // contradictory "edit this and delete it" draft.
    removed: state.removed.filter((removed) => removed !== key),
  };
}

/**
 * Mark one stored `(role, level)` row for deletion. Other levels of the same
 * role are untouched, and a save sends `?permlevel=` so the server agrees.
 */
export function removeDocPermRow(
  state: DocPermState,
  role: string,
  permlevel: number,
): DocPermState {
  const key = docPermKey(role, permlevel);
  const draft = { ...state.draft };
  delete draft[key];
  return {
    ...state,
    draft,
    removed: state.removed.includes(key) ? state.removed : [...state.removed, key],
  };
}

/** Undo a pending removal without touching the stored row. */
export function restoreDocPermRow(
  state: DocPermState,
  role: string,
  permlevel: number,
): DocPermState {
  const key = docPermKey(role, permlevel);
  return { ...state, removed: state.removed.filter((removed) => removed !== key) };
}

export interface DocPermChange {
  role: string;
  permlevel: number;
  row: DocPermRow;
  /** Whether the server already stored this exact level for this role. */
  hadSavedRow: boolean;
  /** A save must DELETE this level rather than upsert a row. */
  delete: boolean;
}

/**
 * Every change the draft represents, in level/role order.
 *
 * A row the user emptied is deleted instead of upserted: an all-false row has
 * no meaning and would hide behind the matrix as if it granted something. An
 * explicit removal is a delete even when the stored row was already empty.
 */
export function docPermChanges(state: DocPermState): DocPermChange[] {
  const changes: DocPermChange[] = [];

  for (const key of state.removed) {
    const saved = state.saved[key];
    if (saved === undefined) {
      continue;
    }
    changes.push({
      role: saved.role,
      permlevel: saved.permlevel,
      row: saved,
      hadSavedRow: true,
      delete: true,
    });
  }

  for (const [key, draft] of Object.entries(state.draft)) {
    if (state.removed.includes(key)) {
      continue;
    }
    const saved = state.saved[key];
    if (sameRow(draft, saved ?? blankDocPermRow(state.doctype, draft.role, draft.permlevel))) {
      continue;
    }
    const hadSavedRow = saved !== undefined;
    const empty = !rowHasRights(draft);
    if (empty && !hadSavedRow) {
      // A blank row the user opened and never filled is not a change.
      continue;
    }
    changes.push({
      role: draft.role,
      permlevel: draft.permlevel,
      row: draft,
      hadSavedRow,
      delete: empty,
    });
  }

  return changes.sort(
    (left, right) =>
      left.permlevel - right.permlevel || left.role.localeCompare(right.role),
  );
}

/** Throw the draft away and go back to the server snapshot. */
export function restoreDocPermDraft(state: DocPermState): DocPermState {
  return { ...state, draft: {}, removed: [] };
}

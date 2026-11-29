/**
 * Settings endpoints: the only network code the Settings pages own.
 *
 * Everything here goes through `lib/effects.ts` (`apiRequest`/`apiGet`), so the
 * session's CSRF token, the 401 observer and the "server's own message"
 * contract are shared with the rest of the Desk. Nothing in this module
 * invents a default when the server refuses: failures carry the response's
 * message verbatim, ready for a `role="alert"`.
 *
 * Routes used (see `ferris-server/src/router/`, `ferris-api/src/router/routes.rs`
 * and `ferris-api/src/mfa.rs`):
 *
 *   GET    /api/desk-layout                            the signed-in Desk catalogue
 *   GET    /api/workspaces                             workspace page list (hidden included)
 *   POST   /api/workspace/{name}/reset                 reapply a standard declaration
 *   DELETE /api/workspace/{name}                       delete a non-standard page
 *   GET    /api/resource/DocType/{name}                custom flag + meta_json
 *   POST   /api/doctype                                create a custom DocType
 *   PUT    /api/doctype/{name}                         edit a custom DocType
 *   GET    /api/doctype/permissions/{doctype}/manage   custom permission types
 *   PUT    /api/doctype/permissions/{doctype}/manage   grant/revoke one type
 *   GET    /api/authz/role-permissions?doctype=…       stored DocPerm rows
 *   POST   /api/authz/role-permissions                 upsert one row
 *   DELETE /api/authz/role-permissions/{doctype}/{role}
 *   GET    /health                                     liveness
 *   GET    /api/notification-settings                  per-user flags
 *   PUT    /api/notification-settings
 *   GET    /api/auth/session                           who is signed in
 *   GET    /api/resource/User/{id}                     mfa_enabled
 *   POST   /api/auth/mfa/{enable,activate,disable}     password re-auth + code
 *   POST   /api/auth/logout-all                        close every session
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";
import {
  parseDeskLayout,
  parseNotificationSettings,
  type NotificationSettings,
} from "@/app/types";
import type { JsonValue } from "@/types/bridge";

import { apiGet, apiRequest, errorText, type FetchOutcome, type FetchSuccess } from "@/lib/effects";
import {
  doctypePayload,
  parseDoctypeDraft,
  type DoctypeDraft,
  type FieldTypeOption,
} from "@/lib/settings";
import {
  parseDocPermRows,
  parsePermissionMatrix,
  type DocPermRow,
  type PermissionMatrix,
} from "./permissions-model";
import {
  parseWorkspacePages,
  workspaceFormBase,
  type WorkspacePageRow,
} from "./workspaces-model";

/** A settings read/write: the parsed value, or the server's refusal verbatim. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };

function isSuccess(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function requestFailed<T>(outcome: FetchOutcome, fallback: string): Outcome<T> {
  return { ok: false, message: errorText(outcome, fallback) };
}

/** Shared by the security endpoints in `security-api.ts`. */
export async function getJson(path: string, fallback: string): Promise<Outcome<unknown>> {
  const outcome = await apiGet(path);
  if (!isSuccess(outcome)) {
    return requestFailed(outcome, fallback);
  }
  return { ok: true, value: outcome.body };
}

/** Shared by the security endpoints in `security-api.ts`. */
export async function mutate(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: JsonValue | null,
  fallback: string,
): Promise<Outcome<unknown>> {
  const outcome = await apiRequest({ method, path, body });
  if (!isSuccess(outcome)) {
    return requestFailed(outcome, fallback);
  }
  return { ok: true, value: outcome.body };
}

/* -------------------------------------------------------------------------- */
/* Catalogue and diagnostics                                                   */
/* -------------------------------------------------------------------------- */

/** `/api/desk-layout` summarised for the pickers and the General diagnostics. */
export interface DeskCatalogue {
  doctypes: string[];
  workspaces: number;
  entries: number;
}

function collectDoctypes(value: unknown, into: Set<string>): void {
  if (!isRecord(value)) {
    return;
  }
  const doctype = text(value.doctype).trim();
  if (doctype !== "") {
    into.add(doctype);
  }
  if (Array.isArray(value.items)) {
    for (const item of value.items) {
      collectDoctypes(item, into);
    }
  }
}

/**
 * The DocTypes the Desk actually exposes, from the signed-in user's layout.
 *
 * This is the same read the Leptos pickers and diagnostics make
 * (`session::desk_layout()` -> `GET /api/desk-layout`, not the unarranged
 * `/api/modules` seed): a custom `DocType` that no workspace links to is not
 * listed, which is why the builder also accepts a typed name.
 */
export async function fetchDeskCatalogue(): Promise<Outcome<DeskCatalogue>> {
  const result = await getJson("/api/desk-layout", t("views.settings.error.catalogue"));
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const workspaces = Array.isArray(body.workspaces) ? body.workspaces : [];
  const doctypes = new Set<string>();
  let entries = 0;
  for (const workspace of workspaces) {
    if (!isRecord(workspace)) {
      continue;
    }
    collectDoctypes(workspace, doctypes);
    if (Array.isArray(workspace.items)) {
      entries += workspace.items.length;
    }
  }
  return {
    ok: true,
    value: {
      doctypes: [...doctypes].sort((left, right) => left.localeCompare(right)),
      workspaces: workspaces.length,
      entries,
    },
  };
}

/** `GET /health` — the public liveness answer, `status` or the server's body. */
export async function fetchHealthStatus(): Promise<Outcome<string>> {
  const result = await getJson("/health", t("views.settings.error.unreachable"));
  if (!result.ok) {
    return result;
  }
  const status = isRecord(result.value) ? text(result.value.status) : "";
  return { ok: true, value: status === "" ? "ok" : status };
}

/* -------------------------------------------------------------------------- */
/* Workspace pages                                                             */
/* -------------------------------------------------------------------------- */

/** The Workspaces tab's one read: the rows plus where the generic form lives. */
export interface WorkspaceCatalogue {
  rows: WorkspacePageRow[];
  /** The list route of the generic `Workspace` form (`/desk/Build/Workspace`). */
  formBase: string;
}

/**
 * `GET /api/workspaces` — every page the caller may see, hidden ones included.
 *
 * The body is the `DeskModule[]` shape, so the same parser the navigation uses
 * (`parseDeskLayout`) reads it; the form route is taken from the `Workspace`
 * DocType link the feed itself carries, with a constant fallback.
 */
export async function fetchWorkspacePages(): Promise<Outcome<WorkspaceCatalogue>> {
  const result = await getJson(
    "/api/workspaces",
    t("views.settings.workspaces.error_load"),
  );
  if (!result.ok) {
    return result;
  }
  const modules = parseDeskLayout({ workspaces: result.value }).workspaces ?? [];
  return {
    ok: true,
    value: {
      rows: parseWorkspacePages(result.value),
      formBase: workspaceFormBase(modules),
    },
  };
}

/** `POST /api/workspace/{name}/reset` — reapply the app's declaration. */
export async function resetWorkspacePage(name: string): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    `/api/workspace/${pathSegment(name)}/reset`,
    null,
    t("views.settings.workspaces.error_reset", [["name", name]]),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `DELETE /api/workspace/{name}` — the server refuses a `standard` page. */
export async function deleteWorkspacePage(name: string): Promise<Outcome<null>> {
  const result = await mutate(
    "DELETE",
    `/api/workspace/${pathSegment(name)}`,
    null,
    t("views.settings.workspaces.error_delete", [["name", name]]),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/* -------------------------------------------------------------------------- */
/* DocType builder                                                             */
/* -------------------------------------------------------------------------- */

/** `GET /api/doctype/fieldtypes` — the canonical vocabulary, once per screen. */
export async function fetchFieldTypes(): Promise<Outcome<FieldTypeOption[]>> {
  const result = await getJson(
    "/api/doctype/fieldtypes",
    t("views.settings.error.load_fieldtypes"),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const entries = Array.isArray(body.fieldtypes) ? body.fieldtypes : [];
  const fieldtypes: FieldTypeOption[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const name = text(entry.name).trim();
    if (name === "") {
      continue;
    }
    fieldtypes.push({
      name,
      layout: entry.layout === true,
      virtual: entry.virtual === true,
    });
  }
  return { ok: true, value: fieldtypes };
}

/** `GET /api/doctype/modules` — the module names the builder offers. */
export async function fetchModuleCatalogue(): Promise<Outcome<string[]>> {
  const result = await getJson(
    "/api/doctype/modules",
    t("views.settings.error.load_modules"),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const entries = Array.isArray(body.modules) ? body.modules : [];
  const modules = entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  modules.sort((left, right) => left.localeCompare(right));
  return { ok: true, value: modules };
}

export interface DocTypeDeletion {
  /** Document rows the server dropped with the table. */
  documents: number;
  /** Metadata rows the server reports as removed, already humanised. */
  cleared: string[];
}

/**
 * `DELETE /api/doctype/{name}?force=true` — delete a **custom** DocType.
 *
 * The server refuses a compiled, referenced or non-empty DocType; its message
 * is what the screen shows, verbatim. `force` is the operator's confirmation
 * that the documents may be destroyed.
 */
export async function deleteDocType(
  name: string,
  force: boolean,
): Promise<Outcome<DocTypeDeletion>> {
  const path = `/api/doctype/${pathSegment(name)}${force ? "?force=true" : ""}`;
  const result = await mutate(
    "DELETE",
    path,
    null,
    t("views.settings.error.delete_doctype", [["name", name]]),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const documents =
    typeof body.documents === "number" && Number.isFinite(body.documents)
      ? body.documents
      : 0;
  const cleared = Array.isArray(body.cleared)
    ? body.cleared.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { ok: true, value: { documents, cleared } };
}

export interface LoadedDocType {
  /** Whether the stored row says `custom = true`; compiled ones are read-only. */
  custom: boolean;
  /** The full stored metadata; `null` for a compiled declaration. */
  draft: DoctypeDraft | null;
}

/**
 * `GET /api/resource/DocType/{name}`.
 *
 * The `DocType` document carries both the `custom` flag and the lossless
 * `meta_json`, which `GET /api/doctype/meta/{name}` does not expose. An edit
 * needs the full body so flags the builder does not show survive the save.
 */
export async function loadDocType(name: string): Promise<Outcome<LoadedDocType>> {
  const result = await getJson(
    `/api/resource/DocType/${pathSegment(name)}`,
    t("views.settings.error.load_doctype", [["name", name]]),
  );
  if (!result.ok) {
    return result;
  }
  if (!isRecord(result.value)) {
    return { ok: false, message: t("views.settings.error.no_doctype_row", [["name", name]]) };
  }
  if (result.value.custom !== true) {
    return { ok: true, value: { custom: false, draft: null } };
  }
  const metaJson = text(result.value.meta_json);
  if (metaJson.trim() === "") {
    return {
      ok: false,
      message: t("views.settings.error.no_stored_metadata", [["name", name]]),
    };
  }
  let meta: unknown;
  try {
    meta = JSON.parse(metaJson);
  } catch {
    return { ok: false, message: t("views.settings.error.invalid_metadata", [["name", name]]) };
  }
  return { ok: true, value: { custom: true, draft: parseDoctypeDraft(meta) } };
}

function parseSavedDraft(value: unknown): Outcome<DoctypeDraft> {
  if (!isRecord(value)) {
    return { ok: false, message: t("views.settings.error.no_metadata") };
  }
  return { ok: true, value: parseDoctypeDraft(value) };
}

/** `POST /api/doctype` — create a runtime DocType. */
export async function createDocType(draft: DoctypeDraft): Promise<Outcome<DoctypeDraft>> {
  const result = await mutate(
    "POST",
    "/api/doctype",
    doctypePayload(draft),
    t("views.settings.error.create_doctype"),
  );
  return result.ok ? parseSavedDraft(result.value) : result;
}

/** `PUT /api/doctype/{name}` — edit an existing **custom** DocType. */
export async function updateDocType(
  name: string,
  draft: DoctypeDraft,
): Promise<Outcome<DoctypeDraft>> {
  const result = await mutate(
    "PUT",
    `/api/doctype/${pathSegment(name)}`,
    doctypePayload(draft),
    t("views.settings.error.save_doctype"),
  );
  return result.ok ? parseSavedDraft(result.value) : result;
}

/* -------------------------------------------------------------------------- */
/* Permissions                                                                 */
/* -------------------------------------------------------------------------- */

/** Read both halves of the role matrix: the role list and the stored rows. */
export async function loadRolePermissions(
  doctype: string,
): Promise<Outcome<{ matrix: PermissionMatrix; rows: DocPermRow[] }>> {
  const [matrixResult, rowsResult] = await Promise.all([
    getJson(
      `/api/doctype/permissions/${pathSegment(doctype)}/manage`,
      t("views.settings.error.load_permissions", [["doctype", doctype]]),
    ),
    getJson(
      `/api/authz/role-permissions?doctype=${pathSegment(doctype)}`,
      t("views.settings.error.load_role_permissions", [["doctype", doctype]]),
    ),
  ]);
  if (!matrixResult.ok) {
    return matrixResult;
  }
  if (!rowsResult.ok) {
    return rowsResult;
  }
  return {
    ok: true,
    value: {
      matrix: parsePermissionMatrix(matrixResult.value),
      rows: parseDocPermRows(rowsResult.value),
    },
  };
}

/** `GET /api/doctype/permissions/{doctype}/manage` alone. */
export async function loadPermissionMatrix(
  doctype: string,
): Promise<Outcome<PermissionMatrix>> {
  const result = await getJson(
    `/api/doctype/permissions/${pathSegment(doctype)}/manage`,
    `Could not load the permissions of ${doctype}`,
  );
  return result.ok
    ? { ok: true, value: parsePermissionMatrix(result.value) }
    : result;
}

/** `PUT /api/doctype/permissions/{doctype}/manage` — one grant, one write. */
export async function setCustomPermission(
  doctype: string,
  role: string,
  permType: string,
  granted: boolean,
): Promise<Outcome<null>> {
  const result = await mutate(
    "PUT",
    `/api/doctype/permissions/${pathSegment(doctype)}/manage`,
    { role, perm_type: permType, granted },
    t("views.settings.error.save_custom_permission"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `POST /api/authz/role-permissions` — upsert one stored row. */
export async function upsertRolePermission(row: DocPermRow): Promise<Outcome<null>> {
  const body: JsonValue = { ...row };
  const result = await mutate(
    "POST",
    "/api/authz/role-permissions",
    body,
    t("views.settings.error.save_role_permission"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `DELETE /api/authz/role-permissions/{doctype}/{role}` — every level. */
export async function deleteRolePermission(
  doctype: string,
  role: string,
): Promise<Outcome<null>> {
  const result = await mutate(
    "DELETE",
    `/api/authz/role-permissions/${pathSegment(doctype)}/${pathSegment(role)}`,
    null,
    t("views.settings.error.remove_role_permission"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/* -------------------------------------------------------------------------- */
/* General: notifications                                                      */
/* -------------------------------------------------------------------------- */

export async function fetchNotificationSettings(): Promise<Outcome<NotificationSettings>> {
  const result = await getJson(
    "/api/notification-settings",
    t("views.settings.error.load_notifications"),
  );
  return result.ok
    ? { ok: true, value: parseNotificationSettings(result.value) }
    : result;
}

export async function saveNotificationSettings(
  settings: NotificationSettings,
): Promise<Outcome<NotificationSettings>> {
  const body: JsonValue = {
    desktop: settings.desktop,
    notify_on_login: settings.notify_on_login,
  };
  const result = await mutate(
    "PUT",
    "/api/notification-settings",
    body,
    t("views.settings.error.save_notifications"),
  );
  return result.ok
    ? { ok: true, value: parseNotificationSettings(result.value) }
    : result;
}

/* -------------------------------------------------------------------------- */
/* Security                                                                    */
/* -------------------------------------------------------------------------- */

/*
 * The MFA flow and the global sign-out stay here. The account endpoints added
 * with the Security screen (sessions, password, API keys) live in
 * `./security-api`, which reuses `getJson`/`mutate` above.
 */

export interface MfaState {
  enabled: boolean;
  /** The account's display name, used as the authenticator's account label. */
  account: string;
}

/** Read the signed-in user's `mfa_enabled` flag from their own User document. */
export async function fetchMfaState(): Promise<Outcome<MfaState>> {
  const session = await getJson("/api/auth/session", t("views.settings.error.read_session"));
  if (!session.ok) {
    return session;
  }
  if (!isRecord(session.value)) {
    return { ok: false, message: t("views.settings.error.session_not_user") };
  }
  const id = text(session.value.id);
  if (id === "") {
    return { ok: false, message: t("views.settings.error.session_no_id") };
  }
  const account =
    text(session.value.full_name).trim() !== ""
      ? text(session.value.full_name).trim()
      : text(session.value.email);
  const user = await getJson(
    `/api/resource/User/${pathSegment(id)}`,
    t("views.settings.error.read_account"),
  );
  if (!user.ok) {
    return user;
  }
  const enabled = isRecord(user.value) && user.value.mfa_enabled === true;
  return { ok: true, value: { enabled, account } };
}

export interface MfaEnrollment {
  secret: string;
  otpauth_uri: string;
  backup_codes: string[];
}

/**
 * `POST /api/auth/mfa/enable`.
 *
 * The server requires the account password on every MFA change (a
 * re-authentication proof); a missing or wrong one is a `400` whose message is
 * what the screen shows.
 */
export async function enableMfa(
  accountName: string,
  password: string,
): Promise<Outcome<MfaEnrollment>> {
  const result = await mutate(
    "POST",
    "/api/auth/mfa/enable",
    {
      account_name: accountName.trim() === "" ? null : accountName.trim(),
      password,
    },
    t("views.settings.error.start_two_factor"),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const backup = Array.isArray(body.backup_codes)
    ? body.backup_codes.filter((code): code is string => typeof code === "string")
    : [];
  return {
    ok: true,
    value: {
      secret: text(body.secret),
      otpauth_uri: text(body.otpauth_uri),
      backup_codes: backup,
    },
  };
}

/** `POST /api/auth/mfa/activate` — confirm the first TOTP code. */
export async function activateMfa(code: string, password: string): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    "/api/auth/mfa/activate",
    { code, password },
    t("views.settings.error.enable_two_factor"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `POST /api/auth/mfa/disable` — a TOTP or a backup code plus the password. */
export async function disableMfa(code: string, password: string): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    "/api/auth/mfa/disable",
    { code, password },
    t("views.settings.error.disable_two_factor"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `POST /api/auth/logout-all` — close every session of this account. */
export async function signOutEverywhere(): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    "/api/auth/logout-all",
    null,
    t("views.settings.error.signout_all"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/**
 * Settings endpoints: the only network code the Settings pages own.
 *
 * This file is the facade. The catalogue/workspace reads live in
 * `./catalogue`, the stored DocType builder in `./doctype-api` and the MFA flow
 * in `./mfa`; every symbol they export is re-exported here, so a screen keeps
 * importing `@/components/settings/api` unchanged. The HTTP primitives
 * (`Outcome`, `getJson`, `mutate`) are defined in `./api-core` and re-exported
 * for `./security-api`.
 *
 * Everything goes through `lib/effects.ts` (`apiRequest`/`apiGet`), so the
 * session's CSRF token, the 401 observer and the "server's own message"
 * contract are shared with the rest of the Desk. Nothing in this module
 * invents a default when the server refuses: failures carry the response's
 * message verbatim, ready for a `role="alert"`.
 *
 * Routes still owned here (see `ferris-server/src/router/`,
 * `ferris-api/src/router/routes.rs`):
 *
 *   GET    /api/doctype/permissions/{doctype}/manage   custom permission types
 *   PUT    /api/doctype/permissions/{doctype}/manage   grant/revoke one type
 *   GET    /api/authz/role-permissions?doctype=…       stored DocPerm rows
 *   POST   /api/authz/role-permissions                 upsert one row
 *   DELETE /api/authz/role-permissions/{doctype}/{role}
 *   GET    /api/notification-settings                  per-user flags
 *   PUT    /api/notification-settings
 *   POST   /api/auth/logout-all                        close every session
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";
import { parseNotificationSettings, type NotificationSettings } from "@/app/types";
import type { JsonValue } from "@/types/bridge";

import { getJson, mutate, type Outcome } from "./api-core";
import {
  parseDocPermRows,
  parsePermissionMatrix,
  type DocPermRow,
  type PermissionMatrix,
} from "./permissions-model";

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

/**
 * `DELETE /api/authz/role-permissions/{doctype}/{role}[?permlevel=N]`.
 *
 * The query is optional on the server; passing it deletes exactly one stored
 * level, which is what the matrix does. Without it the whole role is emptied.
 */
export async function deleteRolePermission(
  doctype: string,
  role: string,
  permlevel?: number,
): Promise<Outcome<null>> {
  const suffix =
    permlevel === undefined ? "" : `?permlevel=${encodeURIComponent(String(permlevel))}`;
  const result = await mutate(
    "DELETE",
    `/api/authz/role-permissions/${pathSegment(doctype)}/${pathSegment(role)}${suffix}`,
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
/* Security: the global sign-out                                               */
/* -------------------------------------------------------------------------- */

/*
 * The MFA flow lives in `./mfa`; the account endpoints added with the Security
 * screen (sessions, password, API keys) live in `./security-api`, which reuses
 * `getJson`/`mutate` re-exported below. Only the global sign-out stays here.
 */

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

/* -------------------------------------------------------------------------- */
/* Facade: the modules this file stands for                                    */
/* -------------------------------------------------------------------------- */

export { getJson, mutate, type Outcome };

export {
  deleteWorkspacePage,
  fetchDeskCatalogue,
  fetchHealthStatus,
  fetchWorkspacePages,
  resetWorkspacePage,
  type DeskCatalogue,
  type WorkspaceCatalogue,
} from "./catalogue";

export {
  createDocType,
  deleteDocType,
  fetchFieldTypes,
  fetchModuleCatalogue,
  loadDocType,
  updateDocType,
  type DocTypeDeletion,
  type LoadedDocType,
} from "./doctype-api";

export {
  activateMfa,
  disableMfa,
  enableMfa,
  fetchMfaState,
  type MfaEnrollment,
  type MfaState,
} from "./mfa";

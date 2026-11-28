/**
 * Settings -> Permissions -> User permissions: the typed client.
 *
 * Everything goes through `lib/effects.ts` (`getJson`/`mutate` from `./api`),
 * so the session CSRF token, the 401 observer and the "server's message is the
 * message" contract are the same as every other settings screen. There is no
 * fetch here and no validation beyond what the form cannot submit empty.
 *
 * Routes (`ferris-api/src/router/user_permissions.rs`):
 *
 *   GET    /api/authz/user-permissions?user=…&allow=…   stored rules
 *   POST   /api/authz/user-permissions                   upsert by natural key
 *   DELETE /api/authz/user-permissions?user=…&allow=…&for_value=…
 *   GET    /api/resource/User                            the picker catalogue
 */

import { encodeQuery } from "@/app/routing";
import { t } from "@/app/text";
import type { JsonValue } from "@/types/bridge";

import { getJson, mutate, type Outcome } from "./api";
import {
  parseDeskUsers,
  parseUserPermissionRules,
  type DeskUser,
  type UserPermissionInput,
  type UserPermissionRule,
} from "./user-permissions-model";

/** `GET /api/resource/User` — the names a rule may point at. */
export async function loadDeskUsers(): Promise<Outcome<DeskUser[]>> {
  const result = await getJson(
    "/api/resource/User?limit=500&order_by=full_name",
    t("views.userperm.error_load_users"),
  );
  return result.ok ? { ok: true, value: parseDeskUsers(result.value) } : result;
}

/**
 * `GET /api/authz/user-permissions`.
 *
 * An admin sends `user` to read one account's rules; a non-admin may only ask
 * for their own (the server answers 403 for anybody else). `allow` narrows to
 * one allowed `DocType`.
 */
export async function loadUserPermissions(
  user: string,
  allow?: string,
): Promise<Outcome<UserPermissionRule[]>> {
  const params = [`user=${encodeQuery(user)}`];
  if (allow !== undefined && allow.trim() !== "") {
    params.push(`allow=${encodeQuery(allow.trim())}`);
  }
  const result = await getJson(
    `/api/authz/user-permissions?${params.join("&")}`,
    t("views.userperm.error_load_rules"),
  );
  return result.ok
    ? { ok: true, value: parseUserPermissionRules(result.value) }
    : result;
}

/**
 * `POST /api/authz/user-permissions` — create or update one rule.
 *
 * `(user, allow, for_value)` is the store's natural key, so re-submitting it
 * updates the row; the server's merged rule is the answer.
 */
export async function saveUserPermission(
  input: UserPermissionInput,
): Promise<Outcome<UserPermissionRule>> {
  const body: JsonValue = {
    user: input.user,
    allow: input.allow,
    for_value: input.for_value,
    ...(input.applicable_for !== undefined
      ? { applicable_for: input.applicable_for }
      : {}),
    ...(input.apply_to_all_doctypes !== undefined
      ? { apply_to_all_doctypes: input.apply_to_all_doctypes }
      : {}),
    ...(input.hide_descendants !== undefined
      ? { hide_descendants: input.hide_descendants }
      : {}),
  };
  const result = await mutate(
    "POST",
    "/api/authz/user-permissions",
    body,
    t("views.userperm.error_save_rule"),
  );
  if (!result.ok) {
    return result;
  }
  const parsed = parseUserPermissionRules([result.value]);
  const rule = parsed[0];
  if (rule === undefined) {
    // A 2xx that is not a rule is not something the screen can paint; say so
    // instead of inventing a row.
    return { ok: false, message: t("views.userperm.error_invalid_rule") };
  }
  return { ok: true, value: rule };
}

/** `DELETE /api/authz/user-permissions` — remove one rule by its natural key. */
export async function deleteUserPermission(
  rule: UserPermissionRule,
): Promise<Outcome<null>> {
  const params = [
    `user=${encodeQuery(rule.user)}`,
    `allow=${encodeQuery(rule.allow)}`,
    `for_value=${encodeQuery(rule.for_value)}`,
  ];
  const result = await mutate(
    "DELETE",
    `/api/authz/user-permissions?${params.join("&")}`,
    null,
    t("views.userperm.error_delete_rule"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

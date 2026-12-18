/**
 * Settings -> Security: the MFA flow (read the flag, enrol, activate, disable).
 *
 * Routes used (see `ferris-api/src/mfa.rs` and `ferris-api/src/router/routes.rs`):
 *
 *   GET    /api/auth/session                           who is signed in
 *   GET    /api/resource/User/{id}                     mfa_enabled
 *   POST   /api/auth/mfa/{enable,activate,disable}     password re-auth + code
 *
 * The account endpoints added with the Security screen (sessions, password, API
 * keys) live in `./security-api`; the global sign-out stays in `./api`. `./api`
 * re-exports every symbol here, so the card keeps importing from the facade.
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";

import { getJson, isRecord, mutate, text, type Outcome } from "./api-core";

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

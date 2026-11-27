/**
 * Settings -> Security: self-service two-factor authentication.
 *
 * The backend owns the flow (`/api/auth/mfa/{enable,activate,disable}`):
 * this screen starts an enrolment, shows the secret/URI and the one-time backup
 * codes, and confirms the first code. No QR image is generated: every
 * authenticator app accepts the `otpauth://` URI pasted, and the backup codes
 * are only ever shown here, once.
 *
 * The API requires the account **password** on every MFA change (a
 * re-authentication proof added after the Leptos screen was written). The field
 * is part of the form because without it the server's honest answer would
 * always be "password is required to change MFA settings".
 *
 * There is no session-list or password-change endpoint, so neither is faked:
 * "sign out everywhere" is the real global action the API exposes.
 */

import { createSignal, For, onSettled, Show } from "solid-js";

import { tOr } from "@/app/text";
import { useSession } from "@/app/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import {
  activateMfa,
  disableMfa,
  enableMfa,
  fetchMfaState,
  signOutEverywhere,
  type MfaEnrollment,
  type MfaState,
} from "./api";
import { Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

export default function SecuritySection() {
  const session = useSession();
  const [state, setState] = createSignal<MfaState | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [enrollment, setEnrollment] = createSignal<MfaEnrollment | null>(null);
  const [password, setPassword] = createSignal("");
  const [code, setCode] = createSignal("");
  const [disableCode, setDisableCode] = createSignal("");
  const [confirmingSignOut, setConfirmingSignOut] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setNotice(null);
    const result = await fetchMfaState();
    setLoading(false);
    if (result.ok) {
      setState(result.value);
    } else {
      setError(result.message);
    }
  };

  onSettled(() => {
    void load();
  });

  const begin = async (): Promise<void> => {
    const current = state();
    if (current === null || busy()) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await enableMfa(current.account, password());
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setEnrollment(result.value);
  };

  const activate = async (): Promise<void> => {
    const value = code().trim();
    if (value === "") {
      setError(tOr("views.security.code_required", "Enter the 6-digit code."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await activateMfa(value, password());
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setEnrollment(null);
    setCode("");
    setPassword("");
    setState((current) => (current === null ? current : { ...current, enabled: true }));
    setNotice(tOr("views.security.activated", "Two-factor authentication enabled."));
  };

  const disable = async (): Promise<void> => {
    const value = disableCode().trim();
    if (value === "") {
      setError(
        tOr(
          "views.security.disable_code_required",
          "Enter a code from the app or a backup code.",
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await disableMfa(value, password());
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDisableCode("");
    setPassword("");
    setState((current) => (current === null ? current : { ...current, enabled: false }));
    setNotice(tOr("views.security.deactivated", "Two-factor authentication disabled."));
  };

  const signOutAll = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await signOutEverywhere();
    setBusy(false);
    setConfirmingSignOut(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    session.goToLogin();
  };

  return (
    <SettingsPanel
      title={tOr("views.security.title", "Two-factor authentication")}
      description={tOr(
        "views.security.description",
        "Protect your account with a code from your authenticator app (TOTP).",
      )}
    >
      <Show when={loading()}>
        <LoadingBlock lines={2} label={tOr("common.loading", "Loading…")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={state()}>
        {(current) => (
          <div class="flex flex-col gap-3">
            <Show when={current().account !== ""}>
              <p class="text-sm text-muted-foreground">
                {tOr("views.security.account", "Account: {account}", [
                  ["account", current().account],
                ])}
              </p>
            </Show>

            <SettingsField
              id="mfa-password"
              class="sm:max-w-xs"
              label={tOr("views.security.password", "Current password")}
              hint={tOr(
                "views.security.password_hint",
                "The server asks for it before any two-factor change.",
              )}
            >
              <Input
                id="mfa-password"
                type="password"
                autocomplete="current-password"
                value={password()}
                disabled={busy()}
                aria-describedby="mfa-password-hint"
                onInput={(event) => setPassword(event.currentTarget.value)}
              />
            </SettingsField>

            <Show when={current().enabled}>
              <p class="text-sm text-muted-foreground">
                {tOr(
                  "views.security.enabled_hint",
                  "Enabled. To disable it, enter a code from your app or a backup code.",
                )}
              </p>
              <form
                class="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  void disable();
                }}
              >
                <SettingsField
                  id="mfa-disable-code"
                  class="w-full sm:w-56"
                  label={tOr("views.security.code", "Code")}
                >
                  <Input
                    id="mfa-disable-code"
                    value={disableCode()}
                    disabled={busy()}
                    placeholder="123456"
                    autocomplete="one-time-code"
                    onInput={(event) => setDisableCode(event.currentTarget.value)}
                  />
                </SettingsField>
                <Button type="submit" variant="destructive" size="sm" disabled={busy()}>
                  {tOr("views.security.disable", "Disable")}
                </Button>
              </form>
            </Show>

            <Show when={!current().enabled}>
              <Show
                when={enrollment()}
                fallback={
                  <>
                    <p class="text-sm text-muted-foreground">
                      {tOr("views.security.not_enabled", "It is not enabled right now.")}
                    </p>
                    <div>
                      <Button
                        variant="default"
                        size="sm"
                        disabled={busy()}
                        onClick={() => void begin()}
                      >
                        {tOr("views.security.enable", "Enable")}
                      </Button>
                    </div>
                  </>
                }
              >
                {(pending) => (
                  <div class="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3">
                    <p class="text-sm text-foreground">
                      {tOr(
                        "views.security.step_add",
                        "1. Add this account to your authenticator app:",
                      )}
                    </p>
                    <code class="block overflow-x-auto rounded bg-background px-2 py-1 text-xs text-foreground">
                      {pending().secret}
                    </code>
                    <code class="block overflow-x-auto rounded bg-background px-2 py-1 text-xs text-muted-foreground">
                      {pending().otpauth_uri}
                    </code>

                    <p class="text-sm text-foreground">
                      {tOr(
                        "views.security.step_codes",
                        "2. Save these backup codes (they will not be shown again):",
                      )}
                    </p>
                    <ul
                      class="grid grid-cols-1 gap-1 font-mono text-xs sm:grid-cols-2"
                      aria-label={tOr("views.security.backup_codes", "Backup codes")}
                    >
                      <For each={pending().backup_codes}>
                        {(backup) => (
                          <li class="rounded bg-background px-2 py-1 text-foreground">{backup}</li>
                        )}
                      </For>
                    </ul>

                    <p class="text-sm text-foreground">
                      {tOr("views.security.step_code", "3. Enter the 6-digit code:")}
                    </p>
                    <form
                      class="flex flex-col gap-2 sm:flex-row sm:items-end"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void activate();
                      }}
                    >
                      <SettingsField
                        id="mfa-activate-code"
                        class="w-full sm:w-56"
                        label={tOr("views.security.code", "Code")}
                      >
                        <Input
                          id="mfa-activate-code"
                          value={code()}
                          disabled={busy()}
                          placeholder="123456"
                          autocomplete="one-time-code"
                          onInput={(event) => setCode(event.currentTarget.value)}
                        />
                      </SettingsField>
                      <Button type="submit" variant="default" size="sm" disabled={busy()}>
                        {tOr("views.common.confirm", "Confirm")}
                      </Button>
                    </form>
                  </div>
                )}
              </Show>
            </Show>

            <hr class="border-border" />

            <div class="flex flex-col gap-2">
              <p class="text-sm font-medium text-foreground">
                {tOr("views.security.signout_all", "Sign out everywhere")}
              </p>
              <p class="text-xs text-muted-foreground">
                {tOr(
                  "views.security.signout_all_hint",
                  "Closes every session of this account, including this one.",
                )}
              </p>
              <Show
                when={confirmingSignOut()}
                fallback={
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy()}
                      onClick={() => setConfirmingSignOut(true)}
                    >
                      {tOr("views.security.signout_all", "Sign out everywhere")}
                    </Button>
                  </div>
                }
              >
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy()}
                    onClick={() => void signOutAll()}
                  >
                    {tOr("views.security.signout_all_confirm", "Sign out everywhere now")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy()}
                    onClick={() => setConfirmingSignOut(false)}
                  >
                    {tOr("common.cancel", "Cancel")}
                  </Button>
                </div>
              </Show>
            </div>

            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.security.unavailable",
                "Active sessions and password change are not exposed by the API yet; use the password-recovery link on the sign-in page.",
              )}
            </p>
          </div>
        )}
      </Show>

      <Show when={!loading() && state() === null}>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          {tOr("views.common.retry", "Retry")}
        </Button>
      </Show>
    </SettingsPanel>
  );
}

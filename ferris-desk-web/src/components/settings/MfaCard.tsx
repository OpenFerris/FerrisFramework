/**
 * Settings -> Security: self-service two-factor authentication.
 *
 * The backend owns the flow (`/api/auth/mfa/{enable,activate,disable}`): this
 * card starts an enrolment, shows the secret/URI and the one-time backup codes,
 * and confirms the first code. No QR image is generated: every authenticator
 * app accepts the `otpauth://` URI pasted, and the backup codes are only ever
 * shown here, once.
 *
 * The API requires the account **password** on every MFA change (a
 * re-authentication proof added after the Leptos screen was written). The field
 * is part of the form because without it the server's honest answer would
 * always be "password is required to change MFA settings".
 */

import { createSignal, For, onSettled, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import {
  activateMfa,
  disableMfa,
  enableMfa,
  fetchMfaState,
  type MfaEnrollment,
  type MfaState,
} from "./api";
import { Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

export default function MfaCard() {
  const [state, setState] = createSignal<MfaState | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [enrollment, setEnrollment] = createSignal<MfaEnrollment | null>(null);
  const [password, setPassword] = createSignal("");
  const [code, setCode] = createSignal("");
  const [disableCode, setDisableCode] = createSignal("");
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
      setError(t("views.security.code_required"));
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
    setNotice(t("views.security.activated"));
  };

  const disable = async (): Promise<void> => {
    const value = disableCode().trim();
    if (value === "") {
      setError(t("views.security.disable_code_required"));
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
    setNotice(t("views.security.deactivated"));
  };

  return (
    <SettingsPanel
      title={t("views.security.title")}
      description={t("views.security.description")}
    >
      <Show when={loading()}>
        <LoadingBlock lines={2} label={t("common.loading")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={state()}>
        {(current) => (
          <div class="flex flex-col gap-3">
            <Show when={current().account !== ""}>
              <p class="text-sm text-muted-foreground">
                {t("views.security.account", [["account", current().account]])}
              </p>
            </Show>

            <SettingsField
              id="mfa-password"
              class="sm:max-w-xs"
              label={t("views.security.password")}
              hint={t("views.security.password_hint")}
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
                {t("views.security.enabled_hint")}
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
                  label={t("views.security.code")}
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
                  {t("views.security.disable")}
                </Button>
              </form>
            </Show>

            <Show when={!current().enabled}>
              <Show
                when={enrollment()}
                fallback={
                  <>
                    <p class="text-sm text-muted-foreground">
                      {t("views.security.not_enabled")}
                    </p>
                    <div>
                      <Button
                        variant="default"
                        size="sm"
                        disabled={busy()}
                        onClick={() => void begin()}
                      >
                        {t("views.security.enable")}
                      </Button>
                    </div>
                  </>
                }
              >
                {(pending) => (
                  <div class="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3">
                    <p class="text-sm text-foreground">
                      {t("views.security.step_add")}
                    </p>
                    <code class="block overflow-x-auto rounded bg-background px-2 py-1 text-xs text-foreground">
                      {pending().secret}
                    </code>
                    <code class="block overflow-x-auto rounded bg-background px-2 py-1 text-xs text-muted-foreground">
                      {pending().otpauth_uri}
                    </code>

                    <p class="text-sm text-foreground">
                      {t("views.security.step_codes")}
                    </p>
                    <ul
                      class="grid grid-cols-1 gap-1 font-mono text-xs sm:grid-cols-2"
                      aria-label={t("views.security.backup_codes")}
                    >
                      <For each={pending().backup_codes}>
                        {(backup) => (
                          <li class="rounded bg-background px-2 py-1 text-foreground">{backup}</li>
                        )}
                      </For>
                    </ul>

                    <p class="text-sm text-foreground">
                      {t("views.security.step_code")}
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
                        label={t("views.security.code")}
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
                        {t("views.common.confirm")}
                      </Button>
                    </form>
                  </div>
                )}
              </Show>
            </Show>
          </div>
        )}
      </Show>

      <Show when={!loading() && state() === null}>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          {t("views.common.retry")}
        </Button>
      </Show>
    </SettingsPanel>
  );
}

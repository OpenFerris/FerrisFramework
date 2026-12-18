/**
 * Settings -> Security: change the account password.
 *
 * The checks here are only the ones a form can decide without the server: the
 * three fields are filled, the new one is at least eight characters and both
 * copies match. Everything else is the engine's policy, and its message is
 * shown verbatim. On success the server has already re-stamped this session and
 * deleted the others, so the caller refreshes the session list.
 */

import { createSignal } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { changePassword } from "./security-api";
import { Feedback, SettingsField, SettingsPanel } from "./Section";

export default function PasswordCard(props: { onChanged: () => void }) {
  const [currentPassword, setCurrentPassword] = createSignal("");
  const [newPassword, setNewPassword] = createSignal("");
  const [confirmation, setConfirmation] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const submit = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    const current = currentPassword();
    const next = newPassword();
    if (current === "") {
      setError(t("views.security.password_required"));
      setNotice(null);
      return;
    }
    if (next === "") {
      setError(t("views.security.password_new_required"));
      setNotice(null);
      return;
    }
    if (next.length < 8) {
      setError(t("views.security.password_too_short"));
      setNotice(null);
      return;
    }
    if (next !== confirmation()) {
      setError(t("views.security.password_mismatch"));
      setNotice(null);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await changePassword(current, next);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmation("");
    setNotice(t("views.security.password_changed"));
    props.onChanged();
  };

  return (
    <SettingsPanel
      title={t("views.security.password_title")}
      description={t("views.security.password_description")}
    >
      <form
        class="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SettingsField
          id="security-current-password"
          class="sm:max-w-sm"
          label={t("views.security.password")}
          hint={t("views.security.current_password_hint")}
        >
          <Input
            id="security-current-password"
            type="password"
            autocomplete="current-password"
            value={currentPassword()}
            disabled={busy()}
            aria-describedby="security-current-password-hint"
            onInput={(event) => setCurrentPassword(event.currentTarget.value)}
          />
        </SettingsField>

        <SettingsField
          id="security-new-password"
          class="sm:max-w-sm"
          label={t("views.security.new_password")}
          hint={t("views.security.password_new_hint")}
        >
          <Input
            id="security-new-password"
            type="password"
            autocomplete="new-password"
            value={newPassword()}
            disabled={busy()}
            aria-describedby="security-new-password-hint"
            onInput={(event) => setNewPassword(event.currentTarget.value)}
          />
        </SettingsField>

        <SettingsField
          id="security-confirm-password"
          class="sm:max-w-sm"
          label={t("views.security.confirm_password")}
        >
          <Input
            id="security-confirm-password"
            type="password"
            autocomplete="new-password"
            value={confirmation()}
            disabled={busy()}
            onInput={(event) => setConfirmation(event.currentTarget.value)}
          />
        </SettingsField>

        <div>
          <Button type="submit" variant="default" size="sm" disabled={busy()}>
            {t("views.security.password_change")}
          </Button>
        </div>
      </form>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />
    </SettingsPanel>
  );
}

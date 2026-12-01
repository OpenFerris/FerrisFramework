/**
 * Settings -> Security: the password policy, shown but not edited.
 *
 * `password_min_score` is server configuration (`[auth] password_min_score` in
 * `config/ferris.toml`), not a Desk setting. This card reads the active value
 * from `GET /api/auth/password-policy` and explains the heuristic beside it;
 * there is deliberately no input, because a second editable copy would drift
 * from the file the server actually boots with.
 */

import { createSignal, onSettled, Show } from "solid-js";

import { t, tOr } from "@/app/text";

import { fetchPasswordPolicy, type PasswordPolicy } from "./security-api";
import { Feedback, LoadingBlock, SettingsPanel } from "./Section";

export default function PasswordPolicyCard() {
  const [policy, setPolicy] = createSignal<PasswordPolicy | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  onSettled(() => {
    void (async () => {
      const result = await fetchPasswordPolicy();
      setLoading(false);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setPolicy(result.value);
    })();
  });

  return (
    <SettingsPanel
      title={tOr("views.security.password_policy_title", "Password policy")}
      description={tOr(
        "views.security.password_policy_description",
        "What the server requires of a new password. The policy is deployment configuration, so this screen is read-only.",
      )}
    >
      <Show when={loading()}>
        <LoadingBlock
          lines={2}
          label={tOr("views.security.password_policy_loading", "Reading the policy…")}
        />
      </Show>

      <Feedback kind="error" message={error()} />

      <Show when={policy()}>
        {(current) => (
          <div class="flex flex-col gap-2">
            <p class="flex items-baseline gap-2">
              <span class="text-2xl font-semibold text-foreground">
                {current().min_score}
              </span>
              <span class="text-sm text-muted-foreground">
                {tOr("views.security.password_policy_out_of", "of {max}", [
                  ["max", String(current().max_score)],
                ])}
              </span>
            </p>
            <p class="text-sm text-foreground">
              {current().min_score === 0
                ? tOr(
                    "views.security.password_policy_off",
                    "No strength floor. Only the length and character-class rules apply.",
                  )
                : tOr(
                    "views.security.password_policy_minimum",
                    "A new password must score at least {score} of {max}.",
                    [
                      ["score", String(current().min_score)],
                      ["max", String(current().max_score)],
                    ],
                  )}
            </p>
            <p class="text-sm text-muted-foreground">
              {tOr(
                "views.security.password_policy_heuristic",
                "The local heuristic adds one point for 8 or more characters, one for 12 or more, one for two character classes and one for three or more. Common passwords and long repeated runs subtract points.",
              )}
            </p>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.security.password_policy_source",
                "Configured server-side as [auth] password_min_score in config/ferris.toml. Restart the server to apply a change.",
              )}
            </p>
          </div>
        )}
      </Show>

      <p class="text-xs text-muted-foreground">
        {t("views.security.password_policy_applies")}
      </p>
    </SettingsPanel>
  );
}

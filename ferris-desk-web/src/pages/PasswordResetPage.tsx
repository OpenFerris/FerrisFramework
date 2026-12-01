/**
 * `/desk/reset`: request a reset link, or set a new password with its token.
 *
 * The mail the server sends names this route (`/desk/reset?token=…`), so the
 * page has two faces:
 *
 *   - no token: ask for the address and always answer the same sentence, so the
 *     form cannot be used to discover which addresses have accounts;
 *   - token: ask for the new password twice, then `POST` the token. The server
 *     answers `204` or a generic `400`; a spent token is not retried.
 *
 * It lives outside the Desk shell, like `/login`, so a recovery link works even
 * when the session is gone. No catalogue key is invented here: the shared
 * `login.*` / `views.reset.*` keys are resolved through `tOr`.
 */

import { createSignal, Show } from "solid-js";
import { useSearchParams } from "@solidjs/router";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tOr } from "@/app/text";
import { apiRequest, errorText } from "@/lib/effects";

export default function PasswordResetPage() {
  const [params] = useSearchParams();
  const token = (): string => {
    const value = params.token;
    return Array.isArray(value) ? value[0] ?? "" : value ?? "";
  };

  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [confirm, setConfirm] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [sent, setSent] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const request = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    const address = email().trim();
    if (address === "") {
      setError(tOr("login.error.empty_credentials", "Enter your email address"));
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: "/api/auth/password-reset/request",
      body: { email: address },
    });
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    // The endpoint answers 204 for known and unknown addresses alike.
    if (outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, tOr("views.reset.request_failed", "The request failed.")));
      return;
    }
    setSent(true);
  };

  const confirmReset = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    if (password().length < 8) {
      setError(tOr("views.reset.too_short", "Use at least 8 characters."));
      return;
    }
    if (password() !== confirm()) {
      setError(tOr("views.reset.mismatch", "The passwords do not match."));
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: "/api/auth/password-reset/confirm",
      body: { token: token(), new_password: password() },
    });
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    if (outcome.status < 200 || outcome.status >= 300) {
      setError(
        errorText(
          outcome,
          tOr("views.reset.invalid_token", "This reset link is invalid or has expired."),
        ),
      );
      return;
    }
    setDone(true);
  };

  return (
    <main class="flex min-h-dvh w-full items-center justify-center bg-muted p-4">
      <div class="w-full max-w-sm rounded-xl border border-border bg-card p-6 text-card-foreground shadow-sm">
        <div class="mb-6 flex items-center gap-3">
          <div class="ferris-login__logo flex size-10 items-center justify-center rounded-lg">
            <span class="text-xl font-bold" aria-hidden="true">F</span>
          </div>
          <div class="min-w-0">
            <h1 class="text-lg font-bold text-foreground">
              {tOr("views.reset.title", "Reset password")}
            </h1>
            <p class="text-xs text-muted-foreground">
              {tOr("views.reset.subtitle", "Choose a new password for your account.")}
            </p>
          </div>
        </div>

        <Show when={done()}>
          <p class="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground" role="status">
            {tOr("views.reset.done", "Your password was updated. You can sign in now.")}
          </p>
          <Button as="a" class="mt-4 w-full" href="/login">
            {tOr("nav.login", "Sign in")}
          </Button>
        </Show>

        <Show when={!done() && token() !== ""}>
          <form
            class="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void confirmReset();
            }}
          >
            <div class="grid gap-1">
              <label class="text-sm font-medium text-foreground" for="reset-password">
                {tOr("views.reset.new_password", "New password")}
              </label>
              <Input
                id="reset-password"
                type="password"
                autocomplete="new-password"
                autofocus
                value={password()}
                onInput={(event) => setPassword(event.currentTarget.value)}
              />
            </div>
            <div class="grid gap-1">
              <label class="text-sm font-medium text-foreground" for="reset-confirm">
                {tOr("views.reset.confirm_password", "Confirm password")}
              </label>
              <Input
                id="reset-confirm"
                type="password"
                autocomplete="new-password"
                value={confirm()}
                onInput={(event) => setConfirm(event.currentTarget.value)}
              />
            </div>
            <Show when={error() !== null}>
              <p role="alert" aria-live="assertive" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error()}
              </p>
            </Show>
            <Button type="submit" class="w-full" disabled={busy()}>
              {busy()
                ? tOr("common.loading", "Loading…")
                : tOr("views.reset.submit", "Set new password")}
            </Button>
            <a class="text-center text-sm underline" href="/login">
              {tOr("nav.login", "Sign in")}
            </a>
          </form>
        </Show>

        <Show when={!done() && token() === ""}>
          <Show
            when={!sent()}
            fallback={
              <div class="flex flex-col gap-3">
                <p class="rounded-md border border-info/40 bg-info/10 px-3 py-2 text-sm text-foreground" role="status">
                  {tOr(
                    "views.reset.sent",
                    "If that address has an account, a reset link is on its way.",
                  )}
                </p>
                <a class="text-center text-sm underline" href="/login">
                  {tOr("nav.login", "Sign in")}
                </a>
              </div>
            }
          >
            <form
              class="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void request();
              }}
            >
              <div class="grid gap-1">
                <label class="text-sm font-medium text-foreground" for="reset-email">
                  {tOr("login.email", "Email or username")}
                </label>
                <Input
                  id="reset-email"
                  type="email"
                  autocomplete="email"
                  autofocus
                  value={email()}
                  onInput={(event) => setEmail(event.currentTarget.value)}
                />
              </div>
              <Show when={error() !== null}>
                <p role="alert" aria-live="assertive" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {error()}
                </p>
              </Show>
              <Button type="submit" class="w-full" disabled={busy()}>
                {busy()
                  ? tOr("common.loading", "Loading…")
                  : tOr("views.reset.request", "Send reset link")}
              </Button>
              <a class="text-center text-sm underline" href="/login">
                {tOr("nav.login", "Sign in")}
              </a>
            </form>
          </Show>
        </Show>
      </div>
    </main>
  );
}

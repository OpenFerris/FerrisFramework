/**
 * The standalone sign-in page (`/login`), outside the desk chrome.
 *
 * Same flow as `ferris-web/src/desk/login.rs`:
 *
 *   - username/email + password to `POST /api/auth/login`;
 *   - an account with MFA answers `{ mfa_required, challenge }` and the same
 *     card swaps to the code step, completed with `POST /api/auth/mfa/verify`;
 *   - the OAuth providers the deployment configured (`GET /api/oauth/providers`)
 *     render as links to `/api/oauth/<provider>/login?next=…`;
 *   - local validation errors are catalogue keys (`login.error.*`), a server
 *     refusal renders the server's own message;
 *   - `?next=` is honoured after a successful sign-in, but only for local
 *     paths (`postLoginTarget` -> `safeNext`), so the page cannot be used as an
 *     open redirect.
 */

import { createTrackedEffect, createSignal, For, onSettled, Show } from "solid-js";
import { useNavigate, useSearchParams } from "@solidjs/router";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/app/session";
import { postLoginTarget } from "@/app/routing";
import { safeHref } from "@/lib/modules";
import { st, tOr } from "@/app/text";
import { fetchOauthProviders, login, oauthLoginUrl, verifyMfa } from "@/lib/session";

export default function LoginPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [challenge, setChallenge] = createSignal<string | null>(null);
  const [code, setCode] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [providers, setProviders] = createSignal<string[]>([]);
  const siteLogo = (): string | null => safeHref(session.site().logo);

  /** `?next=` is a single value; a repeated key keeps the first one. */
  const nextParam = (): string | undefined => {
    const value = params.next;
    return Array.isArray(value) ? value[0] : value;
  };
  const next = (): string => postLoginTarget(nextParam());

  onSettled(() => {
    void (async () => {
      const list = await fetchOauthProviders();
      setProviders(list);
    })();
  });

  // An already signed-in visitor never needs the form: land on the page they
  // asked for (or the desk).
  createTrackedEffect(() => {
    if (session.status() === "authenticated") {
      navigate(next(), { replace: true });
    }
  });

  const submitPassword = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    const name = username().trim();
    const secret = password();
    if (name === "" || secret === "") {
      setError(st("login.error.empty_credentials"));
      return;
    }
    setError(null);
    setBusy(true);
    const result = await login(name, secret);
    setBusy(false);
    if (result.kind === "signed_in") {
      session.adopt(result.user);
      navigate(next(), { replace: true });
      return;
    }
    if (result.kind === "mfa_required") {
      setCode("");
      setChallenge(result.challenge);
      return;
    }
    setError(result.message);
  };

  const submitCode = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    const pending = challenge();
    const value = code().trim();
    if (value === "") {
      setError(st("login.error.empty_code"));
      return;
    }
    if (pending === null) {
      return;
    }
    setError(null);
    setBusy(true);
    const result = await verifyMfa(pending, value);
    setBusy(false);
    if ("user" in result) {
      session.adopt(result.user);
      navigate(next(), { replace: true });
      return;
    }
    setError(result.message);
  };

  const submit = (): void => {
    if (challenge() === null) {
      void submitPassword();
    } else {
      void submitCode();
    }
  };

  return (
    <main class="ferris-login-shell flex min-h-dvh w-full items-center justify-center">
      <div class="ferris-login-card mx-4 w-full max-w-sm">
        <div class="rounded-xl border border-border bg-card p-6 text-card-foreground shadow-[var(--shadow-lift)]">
          <div class="mb-6 flex items-center gap-3">
            <div class="ferris-login__logo flex size-10 items-center justify-center overflow-hidden rounded-lg">
              <Show when={siteLogo()} fallback={<span class="text-xl font-bold" aria-hidden="true">F</span>}>
                {(logo) => <img src={logo()} alt="" class="size-full object-contain" />}
              </Show>
            </div>
            <div class="min-w-0">
              <h1 class="text-lg font-bold text-foreground">{st("login.title")}</h1>
              <p class="text-xs text-muted-foreground">
                {challenge() !== null ? st("login.mfa_hint") : st("login.subtitle")}
              </p>
            </div>
          </div>

          <form
            class="space-y-4"
            aria-busy={busy() ? "true" : "false"}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Show when={session.status() === "offline"}>
              <div class="rounded-md border border-warning/50 bg-warning/15 px-3 py-2 text-sm" role="status">
                <p class="font-medium">
                  {st("components.form.field.server_unavailable")}
                </p>
                <Show when={session.error() !== null}>
                  <p class="mt-0.5 break-words text-xs text-muted-foreground">
                    {session.error()}
                  </p>
                </Show>
              </div>
            </Show>

            <Show
              when={challenge() === null}
              fallback={
                <div class="grid gap-1">
                  <label class="text-sm font-medium text-foreground" for="login-code">
                    {st("login.mfa_code")}
                  </label>
                  <Input
                    id="login-code"
                    type="text"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    placeholder="123456"
                    autofocus
                    value={code()}
                    onInput={(event) => setCode(event.currentTarget.value)}
                  />
                </div>
              }
            >
              <div class="grid gap-1">
                <label class="text-sm font-medium text-foreground" for="login-username">
                  {st("login.email")}
                </label>
                <Input
                  id="login-username"
                  type="text"
                  autocomplete="username"
                  placeholder="you@example.com"
                  autofocus
                  value={username()}
                  onInput={(event) => setUsername(event.currentTarget.value)}
                />
              </div>
              <div class="grid gap-1">
                <label class="text-sm font-medium text-foreground" for="login-password">
                  {st("login.password")}
                </label>
                <Input
                  id="login-password"
                  type="password"
                  autocomplete="current-password"
                  value={password()}
                  onInput={(event) => setPassword(event.currentTarget.value)}
                />
              </div>
            </Show>

            <Show when={error() !== null}>
              <p
                role="alert"
                aria-live="assertive"
                class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error()}
              </p>
            </Show>

            <Button type="submit" class="w-full" disabled={busy()}>
              {busy()
                ? st("desk.relogin.submitting")
                : challenge() !== null
                  ? st("login.mfa_verify")
                  : st("login.submit")}
            </Button>

            <Show when={challenge() === null}>
              <a class="block text-center text-sm underline" href="/desk/reset">
                {tOr("login.forgot", "Forgot password?")}
              </a>
            </Show>

            <Show when={challenge() === null && providers().length > 0}>
              <div class="mt-4 flex flex-col gap-3">
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <span class="h-px flex-1 bg-border" />
                  {st("login.oauth_continue")}
                  <span class="h-px flex-1 bg-border" />
                </div>
                <For each={providers()}>
                  {(provider) => (
                    <Button
                      as="a"
                      variant="outline"
                      class="w-full"
                      href={oauthLoginUrl(provider, postLoginTarget(nextParam()))}
                    >
                      {providerLabel(provider)}
                    </Button>
                  )}
                </For>
              </div>
            </Show>

            <Show when={challenge() !== null}>
              <button
                type="button"
                class="inline-flex min-h-10 w-full items-center justify-center rounded-md text-center text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onClick={() => {
                  setChallenge(null);
                  setError(null);
                }}
              >
                {st("desk.login.back_to_login")}
              </button>
            </Show>
          </form>
        </div>

        <Show when={import.meta.env.DEV}>
          <p class="mt-4 text-center text-xs text-muted-foreground">
            {st("desk.login.dev_account")}
          </p>
        </Show>
      </div>
    </main>
  );
}

/** A readable label for a provider id (`google` → `Google`). */
function providerLabel(provider: string): string {
  if (provider === "") {
    return provider;
  }
  return `${provider.slice(0, 1).toUpperCase()}${provider.slice(1)}`;
}

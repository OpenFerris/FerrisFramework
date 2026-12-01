/**
 * `/desk/verify-email`: spend the token the verification mail carries.
 *
 * The click is explicit rather than automatic: mail scanners follow links, and
 * a GET that consumes a token would let them verify an address nobody opened.
 * A missing token is an explanation, not a silent redirect.
 */

import { createSignal, Show } from "solid-js";
import { useSearchParams } from "@solidjs/router";

import { Button } from "@/components/ui/button";
import { tOr } from "@/app/text";
import { apiRequest, errorText } from "@/lib/effects";

export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = (): string => {
    const value = params.token;
    return Array.isArray(value) ? value[0] ?? "" : value ?? "";
  };

  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const verify = async (): Promise<void> => {
    if (busy() || token() === "") {
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: "/api/auth/email/verify/confirm",
      body: { token: token() },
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
          tOr("views.verify.invalid_token", "This verification link is invalid or has expired."),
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
              {tOr("views.verify.title", "Verify email")}
            </h1>
            <p class="text-xs text-muted-foreground">
              {tOr("views.verify.subtitle", "Confirm the address on your account.")}
            </p>
          </div>
        </div>

        <Show when={done()}>
          <p class="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-foreground" role="status">
            {tOr("views.verify.done", "Your email address is verified.")}
          </p>
          <Button as="a" class="mt-4 w-full" href="/login">
            {tOr("nav.login", "Sign in")}
          </Button>
        </Show>

        <Show when={!done() && token() === ""}>
          <p class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
            {tOr("views.verify.missing_token", "This link does not carry a verification token.")}
          </p>
          <Button as="a" variant="outline" class="mt-4 w-full" href="/login">
            {tOr("nav.login", "Sign in")}
          </Button>
        </Show>

        <Show when={!done() && token() !== ""}>
          <Show when={error() !== null}>
            <p role="alert" aria-live="assertive" class="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error()}
            </p>
          </Show>
          <Button class="w-full" disabled={busy()} onClick={() => void verify()}>
            {busy()
              ? tOr("common.loading", "Loading…")
              : tOr("views.verify.submit", "Verify this address")}
          </Button>
          <a class="mt-4 block text-center text-sm underline" href="/login">
            {tOr("nav.login", "Sign in")}
          </a>
        </Show>
      </div>
    </main>
  );
}

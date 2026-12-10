
/**
 * Re-authentication without leaving the page.
 *
 * A Desk session can expire while a form is open. Instead of throwing the page
 * away, a 401 raises this modal over the live view (see `app/session.tsx`), so
 * the route and any half-typed edit survive the round trip — the behaviour of
 * `ferris-web/src/desk/relogin.rs`.
 *
 * The second factor is completed in place: the login challenge is kept as state
 * and `POST /api/auth/mfa/verify` opens the session without leaving the page.
 * 429 means the concurrent-session cap, not a wrong password, and is reported as
 * such.
 */

import { createTrackedEffect, createSignal, Show, createEffect } from "solid-js";

import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSession } from "@/app/session";
import { st } from "@/app/text";
import { login, verifyMfa } from "@/lib/session";

export interface ReloginDialogProps {
  /** Owned by the caller so the dialog can be mounted next to the shell. */
  open: boolean;
  onClose: () => void;
}

export default function ReloginDialog(props: ReloginDialogProps) {
  const session = useSession();
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [challenge, setChallenge] = createSignal<string | null>(null);
  const [code, setCode] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  // Prefill the address of the user who is actually signed in now; never
  // overwrite what was typed after a failed attempt.
  createEffect(
    () => [props.open, session.user()] as const,
    ([open, me]) => {
      if (!open) {
        return;
      }
      if (me !== null && username().trim() === "" && me.email !== "") {
        setUsername(me.email);
      }
    },
  );

  const submit = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    const pending = challenge();
    if (pending !== null) {
      const value = code().trim();
      if (value === "") {
        setError(st("login.error.empty_code"));
        return;
      }
      setError(null);
      setBusy(true);
      const result = await verifyMfa(pending, value);
      setBusy(false);
      if ("user" in result) {
        session.adopt(result.user, result.welcome);
        setChallenge(null);
        setCode("");
        setPassword("");
        setError(null);
        return;
      }
      setError(result.message !== "" ? result.message : st("desk.relogin.invalid_response"));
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
      session.adopt(result.user, result.welcome);
      setPassword("");
      setError(null);
      return;
    }
    if (result.kind === "mfa_required") {
      setChallenge(result.challenge);
      setCode("");
      setError(null);
      return;
    }
    if (result.status === 429) {
      setError(st("desk.relogin.too_many_sessions", [["message", result.message]]));
      return;
    }
    setError(result.message !== "" ? result.message : st("desk.relogin.invalid_response"));
  };

  return (
    <Dialog
      open={props.open}
      title={st("desk.relogin.title")}
      description={st("desk.relogin.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button
            variant="outline"
            onClick={() => {
              session.clearExpired();
              session.goToLogin();
            }}
          >
            {st("nav.login")}
          </Button>
          <Button disabled={busy()} onClick={() => void submit()}>
            {busy()
              ? st("desk.relogin.submitting")
              : challenge() !== null
                ? st("login.mfa_verify")
                : st("login.submit")}
          </Button>
        </>
      }
    >
      <div
        class="flex flex-col gap-3"
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
        }}
      >
        <div class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{st("login.email")}</span>
          <Input
            type="text"
            autocomplete="username"
            aria-label={st("login.email")}
            value={username()}
            onInput={(event) => setUsername(event.currentTarget.value)}
          />
        </div>
        <Show
          when={challenge() === null}
          fallback={
            <div class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {st("login.mfa_code")}
              </span>
              <p class="text-xs text-muted-foreground">{st("login.mfa_hint")}</p>
              <Input
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                aria-label={st("login.mfa_code")}
                placeholder="123456"
                autofocus
                value={code()}
                onInput={(event) => setCode(event.currentTarget.value)}
              />
            </div>
          }
        >
          <div class="flex flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">{st("login.password")}</span>
            <Input
              type="password"
              autocomplete="current-password"
              aria-label={st("login.password")}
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
      </div>
    </Dialog>
  );
}

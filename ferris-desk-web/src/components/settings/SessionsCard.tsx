/**
 * Settings -> Security: the account's live sessions.
 *
 * The list is the server's own answer (`GET /api/auth/sessions`); `id` is an
 * opaque handle, never the cookie. Revoking the row marked `current` removes
 * this browser's credential too, so the screen hands the session back to the
 * shell (`goToLogin`). Revoking another row refreshes the list instead.
 *
 * The global "sign out everywhere" action stays here: it is the same account
 * boundary as this list and must keep working even when the read failed.
 */

import { createEffect, createSignal, For, onSettled, Show } from "solid-js";

import { t } from "@/app/text";
import { useSession } from "@/app/session";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { stampAge } from "@/lib/list-format";

import { signOutEverywhere } from "./api";
import {
  fetchActiveSessions,
  revokeActiveSession,
  type ActiveSession,
} from "./security-api";
import { Feedback, LoadingBlock, SettingsPanel } from "./Section";

function exactStamp(value: string | null): string {
  if (value === null) {
    return "—";
  }
  return stampAge(value).exact || "—";
}

function sessionContext(session: ActiveSession): string {
  return session.ip ?? session.user_agent ?? exactStamp(session.created_at);
}

export default function SessionsCard(props: { version: number }) {
  const session = useSession();
  const [sessions, setSessions] = createSignal<ActiveSession[] | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [confirming, setConfirming] = createSignal<ActiveSession | null>(null);
  const [confirmingSignOut, setConfirmingSignOut] = createSignal(false);

  const load = async (initial: boolean): Promise<boolean> => {
    if (initial) {
      setLoading(true);
    } else {
      setBusy(true);
    }
    setError(null);
    setNotice(null);
    const result = await fetchActiveSessions();
    if (initial) {
      setLoading(false);
    } else {
      setBusy(false);
    }
    if (result.ok) {
      setSessions(result.value);
      return true;
    }
    // A refused read never leaves a stale list looking current.
    setSessions(null);
    setError(result.message);
    return false;
  };

  onSettled(() => {
    void load(true);
  });

  let seenVersion = props.version;
  createEffect(
    () => props.version,
    (version) => {
      if (version === seenVersion) {
        return;
      }
      seenVersion = version;
      void load(false);
    },
  );

  const confirmTitle = (): string =>
    confirming()?.current === true
      ? t("views.security.sessions_revoke_current_title")
      : t("views.security.sessions_revoke_title");

  const confirmDescription = (): string =>
    confirming()?.current === true
      ? t("views.security.sessions_revoke_current_description")
      : t("views.security.sessions_revoke_description");

  const revoke = async (): Promise<void> => {
    const target = confirming();
    if (target === null || busy()) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await revokeActiveSession(target.id);
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (target.current) {
      session.goToLogin();
      return;
    }
    const refreshed = await load(false);
    if (refreshed) {
      setNotice(t("views.security.sessions_revoked"));
    }
  };

  const signOutAll = async (): Promise<void> => {
    if (busy()) {
      return;
    }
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

  const refresh = (): void => {
    setNotice(null);
    void load(false);
  };

  return (
    <SettingsPanel
      title={t("views.security.sessions_title")}
      description={t("views.security.sessions_description")}
    >
      <div class="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" size="sm" disabled={loading() || busy()} onClick={refresh}>
          {t("views.security.sessions_refresh")}
        </Button>
      </div>

      <Show when={loading()}>
        <LoadingBlock lines={3} label={t("common.loading")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={!loading() && sessions()}>
        {(current) => (
          <Show
            when={current().length > 0}
            fallback={
              <Empty class="border border-border">
                <EmptyHeader>
                  <EmptyTitle>{t("views.security.sessions_empty_title")}</EmptyTitle>
                  <EmptyDescription>
                    {t("views.security.sessions_empty_description")}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            }
          >
            <ul class="flex flex-col divide-y divide-border">
              <For each={current()}>
                {(row) => (
                  <li class="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium text-foreground">
                          {t("views.security.sessions_row")}
                        </span>
                        <Show when={row.current}>
                          <Badge variant="success">
                            {t("views.security.sessions_current")}
                          </Badge>
                        </Show>
                      </div>

                      <dl class="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                        <dt class="text-muted-foreground">
                          {t("views.security.sessions_created")}
                        </dt>
                        <dd class="min-w-0 text-foreground">
                          {exactStamp(row.created_at)}
                        </dd>

                        <dt class="text-muted-foreground">
                          {t("views.security.sessions_last_seen")}
                        </dt>
                        <dd class="min-w-0 text-foreground">
                          {exactStamp(row.last_seen_at)}
                        </dd>

                        <dt class="text-muted-foreground">
                          {t("views.security.sessions_ip")}
                        </dt>
                        <dd class="min-w-0 truncate text-foreground" title={row.ip ?? undefined}>
                          {row.ip ?? "—"}
                        </dd>

                        <dt class="text-muted-foreground">
                          {t("views.security.sessions_user_agent")}
                        </dt>
                        <dd
                          class="min-w-0 truncate text-foreground"
                          title={row.user_agent ?? undefined}
                        >
                          {row.user_agent ?? "—"}
                        </dd>
                      </dl>
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy()}
                      onClick={() => setConfirming(row)}
                    >
                      {t("views.security.sessions_revoke")}
                      <span class="sr-only"> — {sessionContext(row)}</span>
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>

      <Show when={!loading() && sessions() === null && error() !== null}>
        <div>
          <Button variant="outline" size="sm" disabled={busy()} onClick={() => void load(false)}>
            {t("views.common.retry")}
          </Button>
        </div>
      </Show>

      <div class="flex flex-col gap-2 border-t border-border pt-3">
        <p class="text-sm font-medium text-foreground">
          {t("views.security.signout_all")}
        </p>
        <p class="text-xs text-muted-foreground">
          {t("views.security.signout_all_hint")}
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
                {t("views.security.signout_all")}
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
              {t("views.security.signout_all_confirm")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy()}
              onClick={() => setConfirmingSignOut(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </Show>
      </div>

      <Dialog
        open={confirming() !== null}
        title={confirmTitle()}
        description={confirmDescription()}
        onClose={() => {
          if (!busy()) {
            setConfirming(null);
          }
        }}
        footer={
          <>
            <Button
              variant="outline"
              disabled={busy()}
              onClick={() => setConfirming(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" disabled={busy()} onClick={() => void revoke()}>
              {t("views.security.sessions_revoke_confirm")}
            </Button>
          </>
        }
      >
        <Show when={confirming()}>
          {(target) => (
            <p class="text-sm text-muted-foreground">{sessionContext(target())}</p>
          )}
        </Show>
      </Dialog>
    </SettingsPanel>
  );
}

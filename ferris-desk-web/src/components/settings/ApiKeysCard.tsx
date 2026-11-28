/**
 * Settings -> Security: the account's API keys.
 *
 * A key is a public identifier plus a secret that exists in exactly one
 * response. The secret is kept only in the signal behind the one-time dialog
 * and is cleared on close; the list that follows comes from `GET` and never
 * carries it. Revocation is a confirmed `DELETE`, and the list is read again
 * because the server disables the row instead of dropping it.
 */

import { createEffect, createSignal, For, onSettled, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { stampAge } from "@/lib/list-format";

import {
  createApiKey,
  fetchApiKeys,
  revokeApiKey,
  type ApiKeySummary,
  type CreatedApiKey,
} from "./security-api";
import { Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

type CopyState = "idle" | "copied" | "failed";

function exactStamp(value: string | null): string {
  if (value === null) {
    return "—";
  }
  return stampAge(value).exact || "—";
}

/**
 * `YYYY-MM-DD` from the date control to the RFC 3339 instant the API expects.
 *
 * The chosen date is the last day the key may be used, so the instant is the
 * end of that day in the viewer's zone. The server rejects a past instant with
 * its own message, which the dialog shows verbatim.
 */
function expiryInstant(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (match === null) {
    return null;
  }
  const year = Number(match[1] ?? 0);
  const month = Number(match[2] ?? 0);
  const day = Number(match[3] ?? 0);
  if (year === 0 || month === 0 || day === 0) {
    return null;
  }
  const local = new Date(year, month - 1, day, 23, 59, 59, 999);
  if (
    Number.isNaN(local.getTime()) ||
    local.getFullYear() !== year ||
    local.getMonth() !== month - 1 ||
    local.getDate() !== day
  ) {
    return null;
  }
  return local.toISOString();
}

export default function ApiKeysCard() {
  const [keys, setKeys] = createSignal<ApiKeySummary[] | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const [createOpen, setCreateOpen] = createSignal(false);
  const [description, setDescription] = createSignal("");
  const [expiresOn, setExpiresOn] = createSignal("");
  const [creating, setCreating] = createSignal(false);
  const [createError, setCreateError] = createSignal<string | null>(null);

  const [created, setCreated] = createSignal<CreatedApiKey | null>(null);
  const [copyState, setCopyState] = createSignal<CopyState>("idle");
  const [confirming, setConfirming] = createSignal<ApiKeySummary | null>(null);

  let createButton: HTMLButtonElement | undefined;
  let secretInput: HTMLInputElement | undefined;

  const load = async (initial: boolean): Promise<boolean> => {
    if (initial) {
      setLoading(true);
    } else {
      setBusy(true);
    }
    setError(null);
    setNotice(null);
    const result = await fetchApiKeys();
    if (initial) {
      setLoading(false);
    } else {
      setBusy(false);
    }
    if (result.ok) {
      setKeys(result.value);
      return true;
    }
    // The refusal replaces the list; an old key must not look current.
    setKeys(null);
    setError(result.message);
    return false;
  };

  onSettled(() => {
    void load(true);
  });

  // The one-time dialog is the only place the secret is visible: move focus
  // into it when it opens, and back to the button that started the flow on
  // close.
  createEffect(
    () => created(),
    (value) => {
      if (value === null) {
        return;
      }
      queueMicrotask(() => {
        secretInput?.focus();
        secretInput?.select();
      });
    },
  );

  const labelOf = (key: ApiKeySummary): string =>
    key.description ?? t("views.security.api_key_unlabeled");

  const openCreate = (): void => {
    setDescription("");
    setExpiresOn("");
    setCreateError(null);
    setCreateOpen(true);
  };

  const closeCreate = (): void => {
    if (creating()) {
      return;
    }
    setCreateOpen(false);
    setCreateError(null);
  };

  const submitCreate = async (): Promise<void> => {
    if (creating()) {
      return;
    }
    const date = expiresOn().trim();
    let expiresAt = "";
    if (date !== "") {
      const instant = expiryInstant(date);
      if (instant === null) {
        setCreateError(t("views.security.api_key_expiry_invalid"));
        return;
      }
      expiresAt = instant;
    }

    setCreating(true);
    setCreateError(null);
    const result = await createApiKey(description(), expiresAt);
    setCreating(false);
    if (!result.ok) {
      setCreateError(result.message);
      return;
    }
    setCreateOpen(false);
    setDescription("");
    setExpiresOn("");
    setCopyState("idle");
    setCreated(result.value);
    const refreshed = await load(false);
    if (refreshed) {
      setNotice(t("views.security.api_key_created_notice"));
    }
  };

  const closeSecret = (): void => {
    setCreated(null);
    setCopyState("idle");
    queueMicrotask(() => createButton?.focus());
  };

  const copySecret = async (): Promise<void> => {
    const value = created();
    if (value === null) {
      return;
    }
    if (typeof navigator === "undefined" || navigator.clipboard === undefined) {
      setCopyState("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(value.secret);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  const revoke = async (): Promise<void> => {
    const target = confirming();
    if (target === null || busy()) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await revokeApiKey(target.id);
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const refreshed = await load(false);
    if (refreshed) {
      setNotice(t("views.security.api_key_revoked"));
    }
  };

  return (
    <SettingsPanel
      title={t("views.security.api_keys_title")}
      description={t("views.security.api_keys_description")}
    >
      <div class="flex flex-wrap items-center justify-end gap-2">
        <Button
          ref={(node) => {
            createButton = node;
          }}
          variant="default"
          size="sm"
          disabled={loading() || busy()}
          onClick={openCreate}
        >
          {t("views.security.api_key_create")}
        </Button>
      </div>

      <Show when={loading()}>
        <LoadingBlock lines={3} label={t("common.loading")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={!loading() && keys()}>
        {(current) => (
          <Show
            when={current().length > 0}
            fallback={
              <Empty class="border border-border">
                <EmptyHeader>
                  <EmptyTitle>{t("views.security.api_keys_empty_title")}</EmptyTitle>
                  <EmptyDescription>
                    {t("views.security.api_keys_empty_description")}
                  </EmptyDescription>
                </EmptyHeader>
                <Button variant="default" size="sm" onClick={openCreate}>
                  {t("views.security.api_key_create")}
                </Button>
              </Empty>
            }
          >
            <ul class="flex flex-col divide-y divide-border">
              <For each={current()}>
                {(key) => (
                  <li class="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-medium text-foreground">
                        {labelOf(key)}
                      </p>
                      <code class="mt-1 block break-all font-mono text-xs text-muted-foreground">
                        {key.key === "" ? "—" : key.key}
                      </code>
                      <p class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          {t("views.security.api_key_created")}:{" "}
                          <span class="text-foreground">{exactStamp(key.created_at)}</span>
                        </span>
                        <span>
                          {t("views.security.api_key_expires_at")}:{" "}
                          <span class="text-foreground">
                            {key.expires_at === null
                              ? t("views.security.api_key_no_expiry")
                              : exactStamp(key.expires_at)}
                          </span>
                        </span>
                        <span>
                          {t("views.security.api_key_last_used")}:{" "}
                          <span class="text-foreground">
                            {key.last_used_at === null
                              ? t("views.security.api_key_never_used")
                              : exactStamp(key.last_used_at)}
                          </span>
                        </span>
                      </p>
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy()}
                      onClick={() => setConfirming(key)}
                    >
                      {t("views.security.api_key_revoke")}
                      <span class="sr-only">
                        {" — "}
                        {labelOf(key)}
                        {key.key === "" ? "" : ` ${key.key}`}
                      </span>
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>

      <Show when={!loading() && keys() === null && error() !== null}>
        <div>
          <Button variant="outline" size="sm" disabled={busy()} onClick={() => void load(false)}>
            {t("views.common.retry")}
          </Button>
        </div>
      </Show>

      <Dialog
        open={createOpen()}
        title={t("views.security.api_key_create_title")}
        description={t("views.security.api_key_create_description")}
        onClose={closeCreate}
        footer={
          <>
            <Button variant="outline" disabled={creating()} onClick={closeCreate}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="default"
              disabled={creating()}
              onClick={() => void submitCreate()}
            >
              {t("views.security.api_key_create_confirm")}
            </Button>
          </>
        }
      >
        <form
          class="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCreate();
          }}
        >
          <SettingsField
            id="api-key-description"
            label={t("views.security.api_key_label")}
            hint={t("views.security.api_key_label_hint")}
          >
            <Input
              id="api-key-description"
              value={description()}
              disabled={creating()}
              autocomplete="off"
              aria-describedby="api-key-description-hint"
              onInput={(event) => setDescription(event.currentTarget.value)}
            />
          </SettingsField>

          <SettingsField
            id="api-key-expires"
            label={t("views.security.api_key_expires")}
            hint={t("views.security.api_key_expires_hint")}
          >
            <Input
              id="api-key-expires"
              type="date"
              value={expiresOn()}
              disabled={creating()}
              aria-describedby="api-key-expires-hint"
              onInput={(event) => setExpiresOn(event.currentTarget.value)}
            />
          </SettingsField>

          <Feedback kind="error" message={createError()} />
        </form>
      </Dialog>

      <Dialog
        open={created() !== null}
        title={t("views.security.api_key_secret_title")}
        description={t("views.security.api_key_secret_warning")}
        onClose={closeSecret}
        footer={
          <>
            <Button variant="outline" onClick={() => void copySecret()}>
              {t("views.security.api_key_secret_copy")}
            </Button>
            <Button variant="default" onClick={closeSecret}>
              {t("views.security.api_key_done")}
            </Button>
          </>
        }
      >
        <SettingsField
          id="api-key-secret"
          label={t("views.security.api_key_secret_label")}
        >
          <Input
            ref={(node) => {
              secretInput = node;
            }}
            id="api-key-secret"
            value={created()?.secret ?? ""}
            readonly
            autocomplete="off"
            spellcheck={false}
            class="font-mono"
            onFocus={(event) => event.currentTarget.select()}
          />
        </SettingsField>
        <p class="text-xs text-muted-foreground" role="status" aria-live="polite">
          <Show when={copyState() === "copied"}>
            {t("views.security.api_key_secret_copied")}
          </Show>
          <Show when={copyState() === "failed"}>
            {t("views.security.api_key_secret_copy_failed")}
          </Show>
        </p>
      </Dialog>

      <Dialog
        open={confirming() !== null}
        title={t("views.security.api_key_revoke_title")}
        description={t("views.security.api_key_revoke_description")}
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
              {t("views.security.api_key_revoke_confirm")}
            </Button>
          </>
        }
      >
        <Show when={confirming()}>
          {(key) => (
            <p class="text-sm text-foreground">
              {labelOf(key())}
              <Show when={key().key !== ""}>
                <span class="text-muted-foreground"> — <code>{key().key}</code></span>
              </Show>
            </p>
          )}
        </Show>
      </Dialog>
    </SettingsPanel>
  );
}

/**
 * The minimal "send an email about this document" dialog.
 *
 * This is deliberately not a mailbox: no inbox, folders, threads or composer
 * for free-standing messages. It collects the recipient, subject, body and the
 * files already attached to the document, then calls `POST /api/email/send`
 * with `reference_doctype`/`reference_name`. The server authorizes `Email` on
 * the document and the read ACL of every attachment, queues the message and
 * files the `Communication` under the document, which is what the timeline
 * reads. Everything goes through the one transport in `lib/effects.ts`.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { apiGet, apiRequest, errorText, pushToast } from "@/lib/effects";
import { attachmentFileId, parseRecipients } from "@/lib/email";

import { parseAttachments, type Attachment } from "./api-types";

export interface EmailDialogProps {
  open: boolean;
  doctype: string;
  name: string;
  onClose: () => void;
  /** The message was accepted by the queue; the parent may refresh counters. */
  onSent?: () => void;
}

export function EmailDialog(props: EmailDialogProps) {
  const [recipients, setRecipients] = createSignal("");
  const [subject, setSubject] = createSignal("");
  const [body, setBody] = createSignal("");
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [selected, setSelected] = createSignal<Record<string, boolean>>({});
  const [loading, setLoading] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const load = async () => {
    if (props.doctype === "" || props.name === "") {
      setAttachments([]);
      return;
    }
    setLoading(true);
    const outcome = await apiGet(
      `/api/engagement/${encodeURIComponent(props.doctype)}/${encodeURIComponent(props.name)}/attachments`,
    );
    setLoading(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      // An unreadable attachment list must not block sending the message.
      setAttachments([]);
      return;
    }
    setAttachments(parseAttachments(outcome.body));
  };

  createEffect(
    () => [props.open, props.doctype, props.name] as const,
    ([open]) => {
      if (!open) {
        return;
      }
      setRecipients("");
      setSubject("");
      setBody("");
      setSelected({});
      setError(null);
      void load();
    },
  );

  const toggle = (id: string, checked: boolean) => {
    setSelected((current) => ({ ...current, [id]: checked }));
  };

  const chosen = (): string[] =>
    attachments()
      .filter((entry) => selected()[entry.id] === true)
      .map((entry) => entry.file_url)
      .filter((url) => attachmentFileId(url) !== "");

  const submit = async () => {
    const to = parseRecipients(recipients());
    if (to.length === 0) {
      setError(t("components.form.email.invalid_recipients"));
      return;
    }
    if (subject().trim() === "") {
      setError(t("components.form.email.subject_required"));
      return;
    }
    if (body().trim() === "") {
      setError(t("components.form.email.body_required"));
      return;
    }
    setSending(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: "/api/email/send",
      body: {
        to,
        subject: subject().trim(),
        body: body(),
        reference_doctype: props.doctype,
        reference_name: props.name,
        attachments: chosen(),
      },
    });
    setSending(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(
        t("components.form.email.failed", [
          ["message", errorText(outcome, t("components.form.email.send_failed"))],
        ]),
      );
      return;
    }
    pushToast("success", t("components.form.email.sent"));
    props.onSent?.();
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      title={t("components.form.email.title")}
      description={t("components.form.email.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" disabled={sending()} onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="default" disabled={sending()} onClick={() => void submit()}>
            {sending() ? t("components.form.email.sending") : t("components.form.email.send")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {t("components.form.email.recipients")}
          <Input
            type="text"
            value={recipients()}
            autocomplete="off"
            placeholder={t("components.form.email.recipients_placeholder")}
            onInput={(event) => setRecipients(event.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {t("components.form.email.subject")}
          <Input
            type="text"
            value={subject()}
            autocomplete="off"
            onInput={(event) => setSubject(event.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {t("components.form.email.body")}
          <Textarea
            rows={6}
            value={body()}
            onInput={(event) => setBody(event.currentTarget.value)}
          />
        </label>

        <fieldset class="flex flex-col gap-2">
          <legend class="text-sm font-medium">{t("components.form.email.attachments")}</legend>
          <Show
            when={!loading()}
            fallback={
              <p class="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> {t("components.form.email.loading_attachments")}
              </p>
            }
          >
            <Show
              when={attachments().length > 0}
              fallback={
                <p class="text-sm text-muted-foreground">
                  {t("components.form.email.no_attachments")}
                </p>
              }
            >
              <ul class="flex flex-col gap-1.5">
                <For each={attachments()}>
                  {(entry) => (
                    <li class="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={selected()[entry.id] === true}
                        onCheckedChange={(checked) => toggle(entry.id, checked)}
                        aria-label={t("components.form.email.attach_file", [
                          ["name", entry.file_name],
                        ])}
                      />
                      <span class="min-w-0 truncate">{entry.file_name}</span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </fieldset>

        <Show when={error()}>
          {(message) => (
            <p class="text-sm text-destructive" role="alert">
              {message()}
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}

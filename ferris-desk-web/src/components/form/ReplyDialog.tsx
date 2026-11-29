/**
 * The small compose dialog behind the `Inbound Email` Reply action.
 *
 * It collects a recipient and a plain-text body, then posts to
 * `/api/email/inbox/{name}/reply` through `lib/email.ts`. The server owns the
 * thread headers (`In-Reply-To`/`References`), the sender account and the
 * `Replied` status; this component only collects the answer.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorText, pushToast } from "@/lib/effects";
import { replyToInbound } from "@/lib/email";

export interface ReplyDialogProps {
  open: boolean;
  /** The stored `Inbound Email` name. */
  name: string;
  /** The stored `from`, used as the default recipient. */
  recipient: string;
  onClose: () => void;
  /** Called after the reply is queued, so the form can re-read the status. */
  onSent: () => void;
}

export function ReplyDialog(props: ReplyDialogProps) {
  const [recipient, setRecipient] = createSignal("");
  const [body, setBody] = createSignal("");
  const [failure, setFailure] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);

  createEffect(
    () => [props.open, props.recipient] as const,
    ([open, stored]) => {
      if (!open) {
        return;
      }
      setRecipient(stored);
      setBody("");
      setFailure(null);
      setSending(false);
    },
  );

  const submit = async () => {
    if (sending()) {
      return;
    }
    const text = body().trim();
    if (text === "") {
      setFailure(t("desk.email.reply.required"));
      return;
    }
    setSending(true);
    setFailure(null);
    const to = recipient().trim();
    const outcome = await replyToInbound(props.name, {
      body: text,
      ...(to === "" ? {} : { to: [to] }),
    });
    setSending(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setFailure(errorText(outcome, t("desk.email.reply.failed")));
      return;
    }
    pushToast("success", t("desk.email.reply.sent"));
    props.onSent();
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      title={t("desk.email.reply.title")}
      description={t("desk.email.reply.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose} disabled={sending()}>
            {t("common.cancel")}
          </Button>
          <Button variant="default" onClick={() => void submit()} disabled={sending()}>
            {t("desk.email.reply.send")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <label class="flex flex-col gap-1 text-sm font-medium">
          {t("desk.email.reply.to")}
          <Input
            type="email"
            autocomplete="off"
            spellcheck={false}
            value={recipient()}
            onInput={(event) => setRecipient(event.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1 text-sm font-medium">
          {t("desk.email.reply.body")}
          <Textarea
            rows={8}
            value={body()}
            onInput={(event) => setBody(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
          />
        </label>
        <Show when={failure()}>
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

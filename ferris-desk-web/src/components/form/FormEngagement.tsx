/**
 * The document's comment thread and activity history, below the fields.
 *
 * The Desk keeps them in the left column, under the form (`FormEngagement` in
 * `ferris-web/src/components/views/form/engagement.rs`); the right 18rem column
 * is reserved for the document card and its collaboration rows. This component
 * is the port: the same request shapes
 *
 *   GET/POST /api/engagement/{doctype}/{name}/comments
 *   GET      /api/activity/{doctype}/{name}
 *
 * with comments grouped into threads (replies under their parent) and the
 * activity grouped by day, newest first. A `new` document has no name, so the
 * whole panel is withheld by the page instead of offering a write that would
 * 404.
 */

import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createMemo, createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { t, tOr } from "@/app/text";
import { relativeAge } from "@/lib/form-layout";
import type { FormView } from "@/types/bridge";

import {
  parseActivity,
  parseComments,
  type ActivityEntry,
  type ActivityKind,
  type DocComment,
} from "./api-types";
import { FormIcon } from "./FormIcon";
import { UserAvatar, UserName } from "./UserName";
import { VersionHistory } from "./VersionHistory";
import { prefetchUsers } from "@/lib/users";

export interface FormEngagementProps {
  view: FormView;
}

function okOutcome(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/** The document was deleted while this panel was still mounted. */
function gone(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status === 404;
}

/** "now" under a minute, then the shared compact age ("5m ago"). */
function ageText(at: string, now: number): string {
  const stamp = Date.parse(at);
  if (!Number.isFinite(stamp)) {
    return "";
  }
  if (now - stamp < 60_000) {
    return t("components.time.now");
  }
  return t("components.time.relative_ago", [["age", relativeAge(at, now)]]);
}

function dayLabel(at: string): string {
  const stamp = new Date(at);
  if (Number.isNaN(stamp.getTime())) {
    return "";
  }
  const today = new Date();
  const day = (value: Date): number =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const difference = (day(today) - day(stamp)) / 86_400_000;
  if (difference === 0) {
    return t("components.time.today");
  }
  if (difference === 1) {
    return t("components.time.yesterday");
  }
  return stamp.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(stamp.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

const KIND_LABELS: Record<ActivityKind, string> = {
  create: "components.form.activity.create",
  update: "components.form.activity.update",
  submit: "components.form.activity.submit",
  cancel: "components.form.activity.cancel",
  amend: "components.form.activity.amend",
  delete: "components.form.activity.delete",
  comment: "components.form.activity.comment",
  reply: "components.form.activity.reply",
  like: "components.form.activity.like",
  email: "components.form.activity.email",
};

const KIND_ICONS: Record<ActivityKind, string> = {
  create: "plus",
  update: "pencil",
  submit: "check",
  cancel: "x",
  amend: "pencil",
  delete: "x",
  comment: "message-square",
  reply: "corner-down-right",
  like: "heart",
  email: "mail",
};

export function FormEngagement(props: FormEngagementProps) {
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [comments, setComments] = createSignal<DocComment[]>([]);
  const [activity, setActivity] = createSignal<ActivityEntry[]>([]);
  const [draft, setDraft] = createSignal("");
  const [replyTo, setReplyTo] = createSignal<string | null>(null);
  const [replyDraft, setReplyDraft] = createSignal("");
  const [historyTab, setHistoryTab] = createSignal<"versions" | "activity">("versions");

  const base = () =>
    `/api/engagement/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`;

  const canWrite = () => !props.view.is_new && props.view.name !== "";

  const load = async () => {
    if (!canWrite()) {
      setComments([]);
      setActivity([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const [thread, history] = await Promise.all([
      apiGet(`${base()}/comments`),
      apiGet(
        `/api/activity/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`,
      ),
    ]);
    let message: string | null = null;
    const comments = gone(thread)
      ? []
      : !okOutcome(thread)
        ? []
        : parseComments(thread.ok ? thread.body : null);
    if (!gone(thread) && !okOutcome(thread)) {
      message = errorText(thread, t("components.form.comments.load_failed"));
    }
    const entries = gone(history)
      ? []
      : !okOutcome(history)
        ? []
        : parseActivity(history.ok ? history.body : null);
    if (!gone(history) && !okOutcome(history)) {
      message ??= errorText(history, t("components.form.activity.load_failed"));
    }
    // One batch lookup for every person named below the fields. Without this,
    // a long history fired one `GET /api/resource/User/{id}` per actor.
    await prefetchUsers([
      ...entries.map((entry) => entry.actor),
      ...comments.map((comment) => comment.commented_by),
    ]);
    setComments(comments);
    setActivity(entries);
    setError(message);
    setLoading(false);
  };

  createTrackedEffect(
    on(
      () => [props.view.doctype, props.view.name, props.view.is_new] as const,
      () => {
        void load();
      },
    ),
  );

  const postComment = async (body: string, parent: string | null) => {
    const text = body.trim();
    if (text === "" || !canWrite()) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/comments`,
      body: { body: text, parent },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, t("components.form.comments.post_failed")));
      return;
    }
    if (parent === null) {
      setDraft("");
    } else {
      setReplyDraft("");
      setReplyTo(null);
    }
    setError(null);
    await load();
  };

  const thread = createMemo(() => {
    const roots: DocComment[] = [];
    const replies = new Map<string, DocComment[]>();
    for (const comment of comments()) {
      if (comment.parent !== null && comment.parent !== "") {
        const list = replies.get(comment.parent) ?? [];
        list.push(comment);
        replies.set(comment.parent, list);
      } else {
        roots.push(comment);
      }
    }
    return { roots, replies };
  });

  const history = createMemo(() => {
    const groups: Array<{ label: string; entries: ActivityEntry[] }> = [];
    for (const entry of [...activity()].reverse()) {
      const label = dayLabel(entry.at);
      const last = groups[groups.length - 1];
      if (last !== undefined && last.label === label) {
        last.entries.push(entry);
      } else {
        groups.push({ label, entries: [entry] });
      }
    }
    return groups;
  });

  return (
    <section
      class="flex flex-col gap-6 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] sm:p-5"
      data-name="FormEngagement"
    >
      <Show when={error()}>
        {(message) => (
          <div
            class="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={loading() || !canWrite()}
              onClick={() => void load()}
            >
              {t("views.common.retry")}
            </Button>
          </div>
        )}
      </Show>

      {/* ---- Comment thread ---- */}
      <div class="flex flex-col gap-3">
        <div class="flex items-baseline justify-between gap-2">
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <FormIcon name="message-square" class="size-4 text-muted-foreground" />
            {t("components.form.comments.title")}
          </h3>
          <Show when={thread().roots.length > 0}>
            <span class="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {thread().roots.length}
            </span>
          </Show>
        </div>

        <Show when={!loading() && thread().roots.length === 0}>
          <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("components.form.comments.empty")}
          </p>
        </Show>

        <Show when={loading()}>
          <p class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <span class="size-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
            {t("common.loading")}
          </p>
        </Show>

        <For each={thread().roots}>
          {(comment) => (
            <div class="flex flex-col gap-2" data-name="CommentThread">
              <CommentRow comment={comment} />

              <Show when={(thread().replies.get(comment.id) ?? []).length > 0}>
                <div class="ms-10 flex flex-col gap-3 border-s ps-4">
                  <For each={thread().replies.get(comment.id) ?? []}>
                    {(reply) => <CommentRow comment={reply} compact />}
                  </For>
                </div>
              </Show>

              <div class="ms-10">
                <Show
                  when={replyTo() === comment.id}
                  fallback={
                    <Button
                      variant="ghost"
                      size="sm"
                      class="h-7 px-2 text-xs text-muted-foreground"
                      disabled={!canWrite()}
                      onClick={() => setReplyTo(comment.id)}
                    >
                      <FormIcon name="corner-down-right" class="size-3.5" />
                      {t("components.form.comments.reply")}
                    </Button>
                  }
                >
                  <div class="flex flex-col gap-2 rounded-lg border bg-card p-2">
                    <Textarea
                      rows={2}
                      value={replyDraft()}
                      placeholder={t("components.form.comments.reply_placeholder")}
                      aria-label={t("components.form.comments.reply")}
                      onInput={(event) => setReplyDraft(event.currentTarget.value)}
                    />
                    <div class="flex justify-end gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setReplyTo(null);
                          setReplyDraft("");
                        }}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        variant="default"
                        size="sm"
                        disabled={replyDraft().trim() === ""}
                        onClick={() => void postComment(replyDraft(), comment.id)}
                      >
                        {t("components.form.comments.reply")}
                      </Button>
                    </div>
                  </div>
                </Show>
              </div>
            </div>
          )}
        </For>

        {/* ---- New comment ---- */}
        <div class="flex flex-col gap-2 rounded-xl border bg-card p-3">
          <Textarea
            rows={2}
            value={draft()}
            placeholder={
              canWrite()
                ? t("components.form.comments.placeholder")
                : t("components.form.comments.save_first")
            }
            aria-label={t("components.form.comments.new")}
            disabled={!canWrite()}
            onInput={(event) => setDraft(event.currentTarget.value)}
          />
          <div class="flex items-center justify-between gap-2">
            <p class="text-xs text-muted-foreground">{t("components.form.comments.publish_hint")}</p>
            <Button
              variant="default"
              size="sm"
              disabled={!canWrite() || draft().trim() === ""}
              onClick={() => void postComment(draft(), null)}
            >
              {t("components.form.comments.comment")}
            </Button>
          </div>
        </div>
      </div>

      <div class="h-px w-full shrink-0 bg-border" role="presentation" />

      {/* One History panel: versions carry the change detail, the activity tab
          keeps comments/likes/other events in the same place. */}
      <Tabs
        value={historyTab()}
        onValueChange={(value) =>
          setHistoryTab(value === "activity" ? "activity" : "versions")
        }
        class="flex flex-col gap-3"
        data-name="HistoryPanel"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <FormIcon name="history" class="size-4 text-muted-foreground" />
            {t("components.form.history.title")}
          </h3>
          <TabsList variant="line">
            <TabsTrigger value="versions">
              {tOr("views.versions.tab", "Versions")}
            </TabsTrigger>
            <TabsTrigger value="activity">
              {t("components.form.activity.title")}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="versions">
          <VersionHistory view={props.view} showHeading={false} />
        </TabsContent>

        <TabsContent value="activity">
          <Show when={!loading() && history().length === 0}>
            <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
              {t("components.form.history.empty")}
            </p>
          </Show>

          <Show when={loading()}>
            <p class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <span class="size-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
              {t("common.loading")}
            </p>
          </Show>

          <ol class="flex flex-col gap-6 pt-3" data-name="ActivityTimeline">
            <For each={history()}>
              {(group) => (
                <li class="flex flex-col gap-3">
                  <div class="flex items-center gap-2">
                    <h4 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {group.label}
                    </h4>
                    <span class="h-px flex-1 bg-border" />
                    <span class="text-xs text-muted-foreground">{group.entries.length}</span>
                  </div>
                  <ol class="relative flex flex-col gap-4 before:absolute before:inset-y-2 before:left-3 before:w-px before:bg-border">
                    <For each={group.entries}>{(entry) => <ActivityRow entry={entry} />}</For>
                  </ol>
                </li>
              )}
            </For>
          </ol>
        </TabsContent>
      </Tabs>
    </section>
  );
}

function ActivityRow(props: { entry: ActivityEntry }) {
  const now = Date.now();
  const detail = () => props.entry.detail?.trim() ?? "";
  return (
    <li class="relative flex gap-3" data-name="ActivityEntry">
      <span class="relative z-10 mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-xs">
        <FormIcon name={KIND_ICONS[props.entry.kind]} class="size-3.5" />
      </span>
      <div class="flex min-w-0 flex-1 flex-col gap-1 pb-1">
        <p class="flex flex-wrap items-baseline gap-x-1.5 text-sm leading-5">
          <Show
            when={props.entry.actor.trim() !== ""}
            fallback={<span class="font-medium text-foreground">{t("components.form.activity.someone")}</span>}
          >
            <UserName id={props.entry.actor} />
          </Show>
          <span class="text-muted-foreground">{t(KIND_LABELS[props.entry.kind])}</span>
          <span
            class="ms-auto text-xs whitespace-nowrap text-muted-foreground"
            title={props.entry.at}
          >
            {ageText(props.entry.at, now)}
          </span>
        </p>
        <Show when={props.entry.fields.length > 0}>
          <div class="flex flex-wrap gap-1">
            <For each={props.entry.fields}>
              {(field) => (
                <span class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {field}
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={detail() !== ""}>
          <p class="rounded-md border-s-2 bg-muted/40 px-2.5 py-1.5 text-sm break-words text-muted-foreground">
            {detail()}
          </p>
        </Show>
      </div>
    </li>
  );
}

function CommentRow(props: { comment: DocComment; compact?: boolean }) {
  const now = Date.now();
  const bubble = () =>
    props.compact === true
      ? "rounded-lg border bg-card px-3 py-2"
      : "rounded-lg bg-muted/40 px-3 py-2";
  return (
    <div class="flex gap-2.5" data-name="CommentRow">
      <UserAvatar id={props.comment.commented_by} />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div class="flex flex-wrap items-baseline gap-x-2">
          <Show
            when={props.comment.commented_by.trim() !== ""}
            fallback={<span class="text-sm font-medium text-foreground">{t("components.form.activity.someone")}</span>}
          >
            <UserName id={props.comment.commented_by} class="text-sm font-medium text-foreground" />
          </Show>
          <span class="text-xs text-muted-foreground" title={props.comment.created_at}>
            {ageText(props.comment.created_at, now)}
          </span>
        </div>
        <div class={bubble()}>
          <p class="text-sm whitespace-pre-wrap break-words">{props.comment.body}</p>
        </div>
      </div>
    </div>
  );
}

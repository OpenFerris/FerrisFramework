/**
 * The form's right sidebar.
 *
 * Tabs, in the order the Leptos sidebar declares its collaboration surfaces
 * (`sidebar/items.rs`: assignments → attachments → shares → tags), with the two
 * engagement feeds the Desk renders next to the fields — comments and activity
 * — first because they are the reason to open the sidebar on a document.
 *
 * Every list is a real endpoint; every mutation is a request with the same
 * shapes `ferris-web/src/api/client` uses:
 *
 *   GET/POST/DELETE /api/engagement/{doctype}/{name}/{comments|assignments|attachments|shares}
 *   GET              /api/activity/{doctype}/{name}
 *
 * A `new` document has no name, so every panel except Tags says so instead of
 * offering a write that would 404.
 */

import { createEffect, createSignal, For, on, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { fileUrl, uploadFile } from "@/lib/files";
import { joinTags, relativeAge, splitTags } from "@/lib/form-layout";
import type { FormView } from "@/types/bridge";

import {
  parseActivity,
  parseAssignments,
  parseAttachments,
  parseComments,
  parseShares,
  type ActivityEntry,
  type ActivityKind,
  type Assignment,
  type Attachment,
  type DocComment,
  type Share,
} from "./api-types";

export interface FormSidebarProps {
  view: FormView;
  open: boolean;
  tagsValue: string;
  tagsReadOnly: boolean;
  onClose: () => void;
  onSetField: (field: string, text: string) => void;
}

type Tab = "comments" | "activity" | "assignments" | "attachments" | "shares" | "tags";

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: "comments", label: "Comments" },
  { value: "activity", label: "Activity" },
  { value: "assignments", label: "Assign" },
  { value: "attachments", label: "Files" },
  { value: "shares", label: "Share" },
  { value: "tags", label: "Tags" },
];

function okOutcome(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function bodyOf(outcome: Awaited<ReturnType<typeof apiGet>>): unknown {
  return outcome.ok ? outcome.body : null;
}

export function FormSidebar(props: FormSidebarProps) {
  const [active, setActive] = createSignal<Tab>("comments");
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const [comments, setComments] = createSignal<DocComment[]>([]);
  const [activity, setActivity] = createSignal<ActivityEntry[]>([]);
  const [assignments, setAssignments] = createSignal<Assignment[]>([]);
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [shares, setShares] = createSignal<Share[]>([]);

  const [commentDraft, setCommentDraft] = createSignal("");
  const [replyTo, setReplyTo] = createSignal<string | null>(null);
  const [replyDraft, setReplyDraft] = createSignal("");
  const [assignUser, setAssignUser] = createSignal("");
  const [shareUser, setShareUser] = createSignal("");
  const [shareLevel, setShareLevel] = createSignal<"read" | "write">("read");
  const [attachmentUrl, setAttachmentUrl] = createSignal("");
  const [uploadBusy, setUploadBusy] = createSignal(false);
  const [tagDraft, setTagDraft] = createSignal("");
  let filePicker: HTMLInputElement | undefined;

  const base = () =>
    `/api/engagement/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`;

  const canWrite = () => !props.view.is_new && props.view.name !== "";

  const loadComments = async () => {
    if (!canWrite()) {
      setComments([]);
      return;
    }
    const outcome = await apiGet(`${base()}/comments`);
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not load the comments"));
      return;
    }
    setError(null);
    setComments(parseComments(bodyOf(outcome)));
  };

  const loadActivity = async () => {
    if (!canWrite()) {
      setActivity([]);
      return;
    }
    const outcome = await apiGet(
      `/api/activity/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`,
    );
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not load the activity"));
      return;
    }
    setActivity(parseActivity(bodyOf(outcome)));
  };

  const loadCollaboration = async () => {
    if (!canWrite()) {
      setAssignments([]);
      setAttachments([]);
      setShares([]);
      return;
    }
    const [assign, files, grants] = await Promise.all([
      apiGet(`${base()}/assignments`),
      apiGet(`${base()}/attachments`),
      apiGet(`${base()}/shares`),
    ]);
    if (okOutcome(assign)) {
      setAssignments(parseAssignments(bodyOf(assign)));
    }
    if (okOutcome(files)) {
      setAttachments(parseAttachments(bodyOf(files)));
    }
    if (okOutcome(grants)) {
      setShares(parseShares(bodyOf(grants)));
    }
    if (!okOutcome(assign) || !okOutcome(files) || !okOutcome(grants)) {
      const first = !okOutcome(assign) ? assign : !okOutcome(files) ? files : grants;
      setError(errorText(first, "Could not load the document's collaboration panel"));
    }
  };

  const reloadAll = async () => {
    setLoading(true);
    setError(null);
    await Promise.all([loadComments(), loadActivity(), loadCollaboration()]);
    setLoading(false);
  };

  createEffect(
    on(
      () => [props.view.doctype, props.view.name, props.view.is_new] as const,
      () => {
        void reloadAll();
      },
    ),
  );

  /* ---------------------------------------------------------------- comments */

  const postComment = async (body: string, parent: string | null) => {
    if (body.trim() === "" || !canWrite()) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/comments`,
      body: { body, parent },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not post the comment"));
      return;
    }
    if (parent === null) {
      setCommentDraft("");
    } else {
      setReplyDraft("");
    }
    await Promise.all([loadComments(), loadActivity()]);
  };

  /* ------------------------------------------------------------- assignments */

  const addAssignment = async () => {
    const user = assignUser().trim();
    if (user === "" || !canWrite()) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/assignments`,
      body: { user },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not assign the document"));
      return;
    }
    setAssignUser("");
    await loadCollaboration();
  };

  const removeAssignment = async (user: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/assignments/${encodeURIComponent(user)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not remove the assignment"));
      return;
    }
    setAssignments((current) => current.filter((entry) => entry.assigned_to !== user));
  };

  /* ------------------------------------------------------------- attachments */

  const registerAttachment = async (name: string, href: string, size: number) => {
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/attachments`,
      body: { file_name: name, file_url: href, file_size: size },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not attach the file"));
      return;
    }
    await loadCollaboration();
  };

  const uploadAttachment = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setUploadBusy(true);
    setError(null);
    try {
      const item = await uploadFile(file);
      await registerAttachment(item.name || file.name, fileUrl(item), item.size);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setUploadBusy(false);
    }
  };

  const removeAttachment = async (id: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/attachments/${encodeURIComponent(id)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not remove the attachment"));
      return;
    }
    setAttachments((current) => current.filter((entry) => entry.id !== id));
  };

  /* ------------------------------------------------------------------ shares */

  const addShare = async () => {
    const user = shareUser().trim();
    if (user === "" || !canWrite()) {
      return;
    }
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/shares`,
      body: { user, read: true, write: shareLevel() === "write", share: false },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not share the document"));
      return;
    }
    setShareUser("");
    await loadCollaboration();
  };

  const removeShare = async (user: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/shares/${encodeURIComponent(user)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, "Could not remove the share"));
      return;
    }
    setShares((current) => current.filter((entry) => entry.user !== user));
  };

  /* -------------------------------------------------------------------- tags */

  const tags = () => splitTags(props.tagsValue);

  const addTag = () => {
    const tag = tagDraft().trim();
    if (tag === "" || tags().includes(tag)) {
      setTagDraft("");
      return;
    }
    props.onSetField("tags", joinTags([...tags(), tag]));
    setTagDraft("");
  };

  const removeTag = (tag: string) => {
    props.onSetField(
      "tags",
      joinTags(tags().filter((current) => current !== tag)),
    );
  };

  /* ------------------------------------------------------------------- view */

  return (
    <aside
      class={`min-w-0 flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground${
        props.open ? " flex" : " hidden"
      } lg:w-72 lg:shrink-0`}
      aria-label="Document sidebar"
      aria-busy={loading()}
      data-name="FormSidebar"
    >
      <Show when={loading()}>
        <p class="sr-only" role="status">
          Loading the document's collaboration panel…
        </p>
      </Show>
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold">
            {props.view.title || props.view.doctype}
          </p>
          <p class="truncate text-xs text-muted-foreground">
            {props.view.name === "" ? "Not saved yet" : props.view.name}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          class="lg:hidden"
          aria-label="Close sidebar"
          onClick={() => props.onClose()}
        >
          <span aria-hidden="true">×</span>
        </Button>
      </div>

      <Show when={!canWrite()}>
        <p class="rounded-md border border-dashed bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
          Save the document to comment, assign, attach or share it. Tags can be set before
          saving.
        </p>
      </Show>

      <Show when={error()}>
        {(message) => (
          <p class="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive" role="alert">
            {message()}
          </p>
        )}
      </Show>

      <Tabs value={active()} onValueChange={(value) => setActive(value as Tab)} id="form-sidebar">
        <TabsList variant="line" class="w-full max-w-full overflow-x-auto">
          <For each={TABS}>
            {(tab) => (
              <TabsTrigger value={tab.value} class="text-xs">
                {tab.label}
              </TabsTrigger>
            )}
          </For>
        </TabsList>

        <TabsContent value="comments">
          <CommentsPanel
            comments={comments()}
            loading={loading()}
            disabled={!canWrite()}
            draft={commentDraft()}
            replyTo={replyTo()}
            replyDraft={replyDraft()}
            onDraft={setCommentDraft}
            onReplyTo={setReplyTo}
            onReplyDraft={setReplyDraft}
            onPost={(body) => void postComment(body, null)}
            onReply={(parent, body) => {
              void postComment(body, parent);
              setReplyTo(null);
              setReplyDraft("");
            }}
          />
        </TabsContent>

        <TabsContent value="activity">
          <ActivityPanel entries={activity()} loading={loading()} />
        </TabsContent>

        <TabsContent value="assignments">
          <AssignmentsPanel
            entries={assignments()}
            loading={loading()}
            disabled={!canWrite()}
            user={assignUser()}
            onUser={setAssignUser}
            onAdd={() => void addAssignment()}
            onRemove={(user) => void removeAssignment(user)}
          />
        </TabsContent>

        <TabsContent value="attachments">
          <AttachmentsPanel
            entries={attachments()}
            loading={loading()}
            disabled={!canWrite()}
            busy={uploadBusy()}
            url={attachmentUrl()}
            onUrl={setAttachmentUrl}
            onPick={() => filePicker?.click()}
            onAddUrl={() => {
              const value = attachmentUrl().trim();
              if (value === "") {
                return;
              }
              const name = value.split("/").pop() ?? "attachment";
              void registerAttachment(name, value, 0);
              setAttachmentUrl("");
            }}
            onRemove={(id) => void removeAttachment(id)}
          />
        </TabsContent>

        <TabsContent value="shares">
          <SharesPanel
            entries={shares()}
            loading={loading()}
            disabled={!canWrite()}
            user={shareUser()}
            level={shareLevel()}
            onUser={setShareUser}
            onLevel={setShareLevel}
            onAdd={() => void addShare()}
            onRemove={(user) => void removeShare(user)}
          />
        </TabsContent>

        <TabsContent value="tags">
          <div class="flex flex-col gap-2">
            <p class="text-xs text-muted-foreground">
              Tags are the document's own field; saving the form persists them.
            </p>
            <div class="flex flex-wrap gap-1">
              <For each={tags()}>
                {(tag) => (
                  <span class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                    <span class="truncate">{tag}</span>
                    <Show when={!props.tagsReadOnly}>
                      <button
                        type="button"
                        class="shrink-0 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        aria-label={`Remove tag ${tag}`}
                        onClick={() => removeTag(tag)}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </Show>
                  </span>
                )}
              </For>
              <Show when={tags().length === 0}>
                <span class="text-xs text-muted-foreground">No tags</span>
              </Show>
            </div>
            <div class="flex items-center gap-2">
              <Input
                type="text"
                value={tagDraft()}
                disabled={props.tagsReadOnly}
                placeholder="New tag"
                aria-label="New tag"
                onInput={(event) => setTagDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addTag();
                  }
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={props.tagsReadOnly || tagDraft().trim() === ""}
                onClick={addTag}
              >
                Add
              </Button>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <input
        ref={(node) => (filePicker = node)}
        type="file"
        class="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          void uploadAttachment(file);
          event.currentTarget.value = "";
        }}
      />
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Panels                                                                     */
/* -------------------------------------------------------------------------- */

interface CommentsProps {
  comments: DocComment[];
  loading: boolean;
  disabled: boolean;
  draft: string;
  replyTo: string | null;
  replyDraft: string;
  onDraft: (value: string) => void;
  onReplyTo: (id: string | null) => void;
  onReplyDraft: (value: string) => void;
  onPost: (body: string) => void;
  onReply: (parent: string, body: string) => void;
}

function CommentsPanel(props: CommentsProps) {
  const roots = () => props.comments.filter((comment) => comment.parent === null || comment.parent === "");
  const replies = (parent: string) =>
    props.comments.filter((comment) => comment.parent === parent);

  return (
    <div class="flex flex-col gap-3">
      <Show when={props.loading}>
        <Skeleton class="h-16 w-full" />
      </Show>
      <Show when={!props.loading && roots().length === 0}>
        <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          No comments yet.
        </p>
      </Show>
      <For each={roots()}>
        {(comment) => (
          <div class="flex flex-col gap-2">
            <article class="rounded-lg bg-muted/40 px-3 py-2">
              <p class="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                <span class="font-medium text-foreground">{comment.commented_by || "Someone"}</span>
                <span title={comment.created_at}>
                  {relativeAge(comment.created_at, Date.now())} ago
                </span>
              </p>
              <p class="mt-1 text-sm whitespace-pre-wrap break-words">{comment.body}</p>
              <Show when={!props.disabled}>
                <button
                  type="button"
                  class="mt-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => props.onReplyTo(comment.id)}
                >
                  Reply
                </button>
              </Show>
            </article>
            <For each={replies(comment.id)}>
              {(reply) => (
                <article class="ms-6 rounded-lg border bg-card px-3 py-2">
                  <p class="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                    <span class="font-medium text-foreground">{reply.commented_by || "Someone"}</span>
                    <span title={reply.created_at}>
                      {relativeAge(reply.created_at, Date.now())} ago
                    </span>
                  </p>
                  <p class="mt-1 text-sm whitespace-pre-wrap break-words">{reply.body}</p>
                </article>
              )}
            </For>
            <Show when={props.replyTo === comment.id}>
              <div class="ms-6 flex flex-col gap-2 rounded-lg border bg-card p-2">
                <Textarea
                  rows={2}
                  value={props.replyDraft}
                  placeholder="Reply…"
                  aria-label="Reply"
                  onInput={(event) => props.onReplyDraft(event.currentTarget.value)}
                />
                <div class="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => props.onReplyTo(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={props.replyDraft.trim() === ""}
                    onClick={() => props.onReply(comment.id, props.replyDraft)}
                  >
                    Reply
                  </Button>
                </div>
              </div>
            </Show>
          </div>
        )}
      </For>

      <div class="flex flex-col gap-2 rounded-lg border bg-card p-2">
        <Textarea
          rows={2}
          value={props.draft}
          placeholder={props.disabled ? "Save the document to comment" : "Write a comment…"}
          aria-label="New comment"
          disabled={props.disabled}
          onInput={(event) => props.onDraft(event.currentTarget.value)}
        />
        <div class="flex justify-end">
          <Button
            variant="default"
            size="sm"
            disabled={props.disabled || props.draft.trim() === ""}
            onClick={() => props.onPost(props.draft)}
          >
            Comment
          </Button>
        </div>
      </div>
    </div>
  );
}

const KIND_LABELS: Record<ActivityKind, string> = {
  create: "created the document",
  update: "updated",
  submit: "submitted the document",
  cancel: "cancelled the document",
  amend: "amended the document",
  delete: "deleted the document",
  comment: "commented",
  reply: "replied",
  like: "liked the document",
};

function ActivityPanel(props: { entries: ActivityEntry[]; loading: boolean }) {
  const ordered = () => [...props.entries].reverse();
  return (
    <div class="flex flex-col gap-3">
      <Show when={props.loading}>
        <Skeleton class="h-16 w-full" />
      </Show>
      <Show when={!props.loading && ordered().length === 0}>
        <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          No activity yet.
        </p>
      </Show>
      <ol class="flex flex-col gap-3">
        <For each={ordered()}>
          {(entry) => (
            <li class="flex flex-col gap-1 border-s ps-3">
              <p class="flex flex-wrap items-baseline gap-x-1.5 text-sm">
                <span class="font-medium">{entry.actor || "Someone"}</span>
                <span class="text-muted-foreground">{KIND_LABELS[entry.kind]}</span>
                <span class="ms-auto text-xs whitespace-nowrap text-muted-foreground" title={entry.at}>
                  {relativeAge(entry.at, Date.now())} ago
                </span>
              </p>
              <Show when={entry.fields.length > 0}>
                <div class="flex flex-wrap gap-1">
                  <For each={entry.fields}>
                    {(field) => (
                      <span class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        {field}
                      </span>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={entry.detail !== null && entry.detail?.trim() !== ""}>
                <p class="rounded-md bg-muted/40 px-2 py-1 text-xs break-words text-muted-foreground">
                  {entry.detail}
                </p>
              </Show>
            </li>
          )}
        </For>
      </ol>
    </div>
  );
}

interface AssignmentsProps {
  entries: Assignment[];
  loading: boolean;
  disabled: boolean;
  user: string;
  onUser: (value: string) => void;
  onAdd: () => void;
  onRemove: (user: string) => void;
}

function AssignmentsPanel(props: AssignmentsProps) {
  return (
    <div class="flex flex-col gap-2">
      <Show when={props.loading}>
        <Skeleton class="h-10 w-full" />
      </Show>
      <Show when={!props.loading && props.entries.length === 0}>
        <p class="text-xs text-muted-foreground">Nobody is assigned yet.</p>
      </Show>
      <ul class="flex flex-col gap-1.5">
        <For each={props.entries}>
          {(entry) => (
            <li class="flex items-center justify-between gap-2 text-sm">
              <span class="min-w-0 truncate">{entry.assigned_to}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove assignment for ${entry.assigned_to}`}
                disabled={props.disabled}
                onClick={() => props.onRemove(entry.assigned_to)}
              >
                <span aria-hidden="true">×</span>
              </Button>
            </li>
          )}
        </For>
      </ul>
      <div class="flex items-center gap-2">
        <Input
          type="text"
          value={props.user}
          disabled={props.disabled}
          placeholder="user@example.com"
          aria-label="Assign a user"
          onInput={(event) => props.onUser(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onAdd();
            }
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={props.disabled || props.user.trim() === ""}
          onClick={() => props.onAdd()}
        >
          Assign
        </Button>
      </div>
    </div>
  );
}

interface AttachmentsProps {
  entries: Attachment[];
  loading: boolean;
  disabled: boolean;
  busy: boolean;
  url: string;
  onUrl: (value: string) => void;
  onPick: () => void;
  onAddUrl: () => void;
  onRemove: (id: string) => void;
}

function AttachmentsPanel(props: AttachmentsProps) {
  return (
    <div class="flex flex-col gap-2">
      <Show when={props.loading}>
        <Skeleton class="h-10 w-full" />
      </Show>
      <Show when={!props.loading && props.entries.length === 0}>
        <p class="text-xs text-muted-foreground">No files attached.</p>
      </Show>
      <ul class="flex flex-col gap-1.5">
        <For each={props.entries}>
          {(entry) => (
            <li class="flex items-center justify-between gap-2 text-sm">
              <a
                href={entry.file_url}
                target="_blank"
                rel="noreferrer noopener"
                class="min-w-0 truncate text-primary underline-offset-2 hover:underline"
              >
                {entry.file_name}
              </a>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${entry.file_name}`}
                disabled={props.disabled}
                onClick={() => props.onRemove(entry.id)}
              >
                <span aria-hidden="true">×</span>
              </Button>
            </li>
          )}
        </For>
      </ul>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={props.disabled || props.busy}
          onClick={() => props.onPick()}
        >
          {props.busy ? "Uploading…" : "Upload file"}
        </Button>
      </div>
      <div class="flex items-center gap-2">
        <Input
          type="url"
          value={props.url}
          disabled={props.disabled}
          placeholder="Attach by URL"
          aria-label="Attach by URL"
          onInput={(event) => props.onUrl(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onAddUrl();
            }
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={props.disabled || props.url.trim() === ""}
          onClick={() => props.onAddUrl()}
        >
          Attach
        </Button>
      </div>
    </div>
  );
}

interface SharesProps {
  entries: Share[];
  loading: boolean;
  disabled: boolean;
  user: string;
  level: "read" | "write";
  onUser: (value: string) => void;
  onLevel: (value: "read" | "write") => void;
  onAdd: () => void;
  onRemove: (user: string) => void;
}

function SharesPanel(props: SharesProps) {
  return (
    <div class="flex flex-col gap-2">
      <Show when={props.loading}>
        <Skeleton class="h-10 w-full" />
      </Show>
      <Show when={!props.loading && props.entries.length === 0}>
        <p class="text-xs text-muted-foreground">This document is not shared.</p>
      </Show>
      <ul class="flex flex-col gap-1.5">
        <For each={props.entries}>
          {(entry) => (
            <li class="flex items-center justify-between gap-2 text-sm">
              <span class="min-w-0 truncate">{entry.user}</span>
              <span class="shrink-0 text-xs text-muted-foreground">
                {entry.write ? "Can edit" : entry.read ? "Can view" : "—"}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove share for ${entry.user}`}
                disabled={props.disabled}
                onClick={() => props.onRemove(entry.user)}
              >
                <span aria-hidden="true">×</span>
              </Button>
            </li>
          )}
        </For>
      </ul>
      <div class="flex items-center gap-2">
        <div class="w-28 shrink-0">
          <Select
            value={props.level}
            disabled={props.disabled}
            aria-label="Share permission"
            onChange={(event) =>
              props.onLevel(event.currentTarget.value === "write" ? "write" : "read")
            }
          >
            <option value="read">Can view</option>
            <option value="write">Can edit</option>
          </Select>
        </div>
        <Input
          type="text"
          value={props.user}
          disabled={props.disabled}
          placeholder="user@example.com"
          aria-label="Share with a user"
          onInput={(event) => props.onUser(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              props.onAdd();
            }
          }}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={props.disabled || props.user.trim() === ""}
          onClick={() => props.onAdd()}
        >
          Share
        </Button>
      </div>
    </div>
  );
}

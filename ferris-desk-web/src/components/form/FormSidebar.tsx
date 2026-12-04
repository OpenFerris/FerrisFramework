/**
 * The form's static right sidebar — the 18rem column beside the fields.
 *
 * The layout is the Leptos Desk's (`views/form/sidebar`): a card with the open
 * document's picture (or initials), title and subtitle, plus its print and like
 * actions; one row per collaboration surface — Assign, Attachments, Tags,
 * Share — each with a `+` that opens just that surface; then the provenance
 * footer (who edited it and who created it, with relative times). Comments and
 * activity are *not* here: they live below the fields, full width, in
 * `FormEngagement`, exactly like `form_view/mod.rs`.
 *
 * This module is the container: it owns the collaboration payloads, the
 * open panel and the writes, and paints the card and the footer. Every
 * section's markup lives in `./sidebar/`.
 *
 * Every list is a real endpoint; every mutation is a request with the same
 * shapes `ferris-web/src/api/client` uses:
 *
 *   GET/POST/DELETE /api/engagement/{doctype}/{name}/{assignments|attachments|shares}
 *
 * Tags are the document's own `tags` field, written through the ordinary form
 * command. A `new` document has no name, so every panel except Tags says so
 * instead of offering a write that would 404.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createSignal, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { t } from "@/app/text";
import { fileUrl, uploadFile } from "@/lib/files";
import {
  actionKind,
  readConnections,
  visibleActions,
  metaModule,
  type ConnectionGroup,
} from "@/lib/form-doctype";
import type { ActionRunner, ActionSurface } from "@/lib/action-model";
import { joinTags, splitTags } from "@/lib/form-layout";
import type { FormView, JsonValue } from "@/types/bridge";

import {
  parseAssignments,
  parseAttachments,
  parseShares,
  type Assignment,
  type Attachment,
  type Share,
} from "./api-types";
import { ConnectionsPanel, DocTypeActionsPanel } from "./FormSidebarExtras";
import { FormIcon } from "./FormIcon";
import { AssignSection } from "./sidebar/AssignSection";
import { AttachmentsSection } from "./sidebar/AttachmentsSection";
import { ProvenanceLine } from "./sidebar/ProvenanceLine";
import { ShareSection } from "./sidebar/ShareSection";
import { TagsSection } from "./sidebar/TagsSection";
import {
  docImage,
  docSubtitle,
  docTitle,
  editedBy,
  initials,
  stampOf,
} from "./sidebar/helpers";

export interface FormSidebarProps {
  view: FormView;
  open: boolean;
  /** The raw stored document, for the title, image and provenance. */
  doc: JsonValue;
  /** `DynMeta` as the metadata endpoint returned it (actions and modules). */
  meta: unknown;
  /** The shared action runner and the open document's surface. */
  runner: ActionRunner;
  surface: ActionSurface;
  /** `DynMeta.title_field`, when the metadata declared one. */
  titleField: string | null;
  tagsValue: string;
  tagsReadOnly: boolean;
  canPrint: boolean;
  /** The open document's like state (`FormView.liked`/`like_count`). */
  liked: boolean;
  likeCount: number;
  likePending: boolean;
  onToggleLike: () => void;
  onClose: () => void;
  onPrint: () => void;
  onSetField: (field: string, text: string) => void;
}

type Section = "assign" | "files" | "tags" | "share";

function okOutcome(outcome: Awaited<ReturnType<typeof apiGet>>): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function bodyOf(outcome: Awaited<ReturnType<typeof apiGet>>): unknown {
  return outcome.ok ? outcome.body : null;
}

export function FormSidebar(props: FormSidebarProps) {
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [assignments, setAssignments] = createSignal<Assignment[]>([]);
  const [attachments, setAttachments] = createSignal<Attachment[]>([]);
  const [shares, setShares] = createSignal<Share[]>([]);
  const [connections, setConnections] = createSignal<ConnectionGroup[]>([]);
  const [connectionsError, setConnectionsError] = createSignal<string | null>(null);
  const [connectionModules, setConnectionModules] = createSignal<Record<string, string>>(
    {},
  );

  const actions = () =>
    visibleActions(props.meta).filter((action) => {
      const kind = actionKind(action);
      // A widget belongs to the form bar (`/plugins/{app}/widget/{name}`);
      // the sidebar only offers runnable document actions.
      return (
        kind !== null &&
        kind.kind !== "widget" &&
        props.runner.available(action, props.surface)
      );
    });

  const [openSection, setOpenSection] = createSignal<Section | null>(null);
  const [assignUser, setAssignUser] = createSignal("");
  const [shareUser, setShareUser] = createSignal("");
  const [shareLevel, setShareLevel] = createSignal<"read" | "write">("read");
  const [attachmentUrl, setAttachmentUrl] = createSignal("");
  const [uploadBusy, setUploadBusy] = createSignal(false);
  let filePicker: HTMLInputElement | undefined;

  const base = () =>
    `/api/engagement/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`;

  const canWrite = () => !props.view.is_new && props.view.name !== "";

  const toggle = (section: Section): void => {
    setOpenSection((current) => (current === section ? null : section));
  };

  /* ------------------------------------------------------------- document identity */

  const title = (): string => docTitle(props.view, props.titleField, props.doc);

  const subtitle = (): string => docSubtitle(props.view, props.doc, title());

  const image = (): string => docImage(props.meta, props.doc);

  /* ------------------------------------------------------------- collaboration data */

  const loadCollaboration = async () => {
    if (!canWrite()) {
      setAssignments([]);
      setAttachments([]);
      setShares([]);
      setConnections([]);
      setConnectionsError(null);
      return;
    }
    setLoading(true);
    const [assign, files, grants, links] = await Promise.all([
      apiGet(`${base()}/assignments`),
      apiGet(`${base()}/attachments`),
      apiGet(`${base()}/shares`),
      apiGet(
        `/api/doctype/connections/${encodeURIComponent(props.view.doctype)}/${encodeURIComponent(props.view.name)}`,
      ),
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
      setError(errorText(first, t("components.form.sidebar.load_failed")));
    } else {
      setError(null);
    }
    if (okOutcome(links)) {
      const groups = readConnections(links.ok ? links.body : null);
      setConnections(groups);
      setConnectionsError(null);
      const doctypes = [...new Set(groups.map((group) => group.linkDoctype))];
      const modules: Record<string, string> = {};
      await Promise.all(
        doctypes.map(async (doctype) => {
          const meta = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
          if (okOutcome(meta) && meta.ok) {
            const module = metaModule(meta.body);
            if (module !== "") {
              modules[doctype] = module;
            }
          }
        }),
      );
      setConnectionModules(modules);
    } else if (links.ok && links.status === 404) {
      // A server that predates the endpoint answers 404: no declared links.
      setConnections([]);
      setConnectionsError(null);
    } else {
      setConnections([]);
      setConnectionsError(errorText(links, t("components.form.sidebar.connections_failed")));
    }
    setLoading(false);
  };

  createTrackedEffect(
    on(
      () => [props.view.doctype, props.view.name, props.view.is_new] as const,
      () => {
        void loadCollaboration();
      },
    ),
  );

  /* ------------------------------------------------------------------ assignments */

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
      setError(errorText(outcome, t("components.form.sidebar.assign_failed")));
      return;
    }
    setAssignUser("");
    setOpenSection(null);
    await loadCollaboration();
  };

  const removeAssignment = async (user: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/assignments/${encodeURIComponent(user)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, t("components.form.sidebar.unassign_failed")));
      return;
    }
    setAssignments((current) => current.filter((entry) => entry.assigned_to !== user));
  };

  /* ------------------------------------------------------------------ attachments */

  const registerAttachment = async (name: string, href: string, size: number) => {
    const outcome = await apiRequest({
      method: "POST",
      path: `${base()}/attachments`,
      body: { file_name: name, file_url: href, file_size: size },
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, t("components.form.attach.attach_failed")));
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

  const attachFromUrl = () => {
    const value = attachmentUrl().trim();
    if (value === "") {
      return;
    }
    const name = value.split("/").pop() ?? "attachment";
    void registerAttachment(name, value, 0);
    setAttachmentUrl("");
  };

  const removeAttachment = async (id: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/attachments/${encodeURIComponent(id)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, t("components.form.attach.remove_failed")));
      return;
    }
    setAttachments((current) => current.filter((entry) => entry.id !== id));
  };

  /* ----------------------------------------------------------------------- shares */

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
      setError(errorText(outcome, t("components.form.sidebar.share_failed")));
      return;
    }
    setShareUser("");
    setOpenSection(null);
    await loadCollaboration();
  };

  const removeShare = async (user: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `${base()}/shares/${encodeURIComponent(user)}`,
      body: null,
    });
    if (!okOutcome(outcome)) {
      setError(errorText(outcome, t("components.form.sidebar.unshare_failed")));
      return;
    }
    setShares((current) => current.filter((entry) => entry.user !== user));
  };

  /* ------------------------------------------------------------------------- tags */

  const tags = () => splitTags(props.tagsValue);

  const removeTag = (tag: string) => {
    props.onSetField(
      "tags",
      joinTags(tags().filter((current) => current !== tag)),
    );
  };

  /* ------------------------------------------------------------------------- view */

  return (
    <aside
      class={`${props.open ? "flex" : "hidden"} w-full min-w-0 shrink-0 flex-col gap-4`}
      aria-label={t("components.form.sidebar.aria")}
      aria-busy={ariaBool(loading())}
      data-name="FormSidebar"
    >
      <div class="flex flex-col gap-3">
        <div class="flex items-start justify-between gap-2">
          <Show
            when={image() !== ""}
            fallback={
              <span
                class="flex size-14 shrink-0 items-center justify-center rounded-xl bg-muted text-lg font-medium text-muted-foreground select-none"
                aria-hidden="true"
              >
                {initials(title())}
              </span>
            }
          >
            <img
              src={image()}
              alt=""
              class="size-14 shrink-0 rounded-xl bg-muted object-cover"
            />
          </Show>
          <div class="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("components.form.sidebar.print")}
              title={
                props.view.is_new || props.view.name === ""
                  ? t("components.form.button.save_first")
                  : !props.canPrint
                    ? t("components.form.sidebar.print_unavailable")
                    : t("components.form.sidebar.print")
              }
              disabled={props.view.is_new || props.view.name === "" || !props.canPrint}
              onClick={() => props.onPrint()}
            >
              <FormIcon name="printer" class="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              class="max-md:size-10"
              aria-label={
                props.liked
                  ? t("components.form.sidebar.unlike_document")
                  : t("components.form.sidebar.like_document")
              }
              title={t("components.form.sidebar.like_with_count", [
                ["count", String(props.likeCount)],
              ])}
              aria-pressed={ariaBool(props.liked)}
              disabled={props.view.is_new || props.view.name === "" || props.likePending}
              onClick={() => props.onToggleLike()}
            >
              <FormIcon
                name="heart"
                class={props.liked ? "size-4 fill-current text-destructive" : "size-4"}
              />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              class="max-md:size-10 lg:hidden"
              aria-label={t("components.form.sidebar.close")}
              onClick={() => props.onClose()}
            >
              <FormIcon name="x" class="size-4" />
            </Button>
          </div>
        </div>

        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="truncate text-base font-semibold text-foreground" title={title()}>
            {title()}
          </p>
          <Show when={subtitle() !== ""}>
            <p class="truncate text-sm text-muted-foreground">{subtitle()}</p>
          </Show>
        </div>
      </div>

      <div class="h-px w-full shrink-0 bg-border" role="presentation" />

      <Show when={loading()}>
        <p class="sr-only" role="status">
          {t("components.form.sidebar.loading")}
        </p>
      </Show>

      <Show when={error()}>
        {(message) => (
          <div
            class="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={loading() || !canWrite()}
              onClick={() => void loadCollaboration()}
            >
              {t("views.common.retry")}
            </Button>
          </div>
        )}
      </Show>

      <Show when={!canWrite()}>
        <p class="text-xs text-muted-foreground" role="status">
          {t("components.form.button.save_first")}
        </p>
      </Show>

      <DocTypeActionsPanel
        actions={actions()}
        runner={props.runner}
        surface={props.surface}
      />

      {/* ---- Assign ---- */}
      <AssignSection
        entries={assignments()}
        open={openSection() === "assign"}
        canWrite={canWrite()}
        user={assignUser()}
        onUserChange={(user) => setAssignUser(user)}
        onSelect={(user) => {
          setAssignUser(user);
          if (user !== "") {
            void addAssignment();
          }
        }}
        onToggle={() => toggle("assign")}
        onRemove={(user) => void removeAssignment(user)}
      />

      {/* ---- Attachments ---- */}
      <AttachmentsSection
        entries={attachments()}
        open={openSection() === "files"}
        canWrite={canWrite()}
        busy={uploadBusy()}
        url={attachmentUrl()}
        onUrlChange={(value) => setAttachmentUrl(value)}
        onToggle={() => toggle("files")}
        onPick={() => filePicker?.click()}
        onAttach={() => attachFromUrl()}
        onRemove={(id) => void removeAttachment(id)}
      />

      {/* ---- Tags ---- */}
      <Show when={props.view.fields.some((field) => field.fieldname === "tags")}>
        <TagsSection
          entries={tags()}
          open={openSection() === "tags"}
          readOnly={props.tagsReadOnly}
          onToggle={() => toggle("tags")}
          onChange={(next) => props.onSetField("tags", joinTags(next))}
          onRemove={removeTag}
        />
      </Show>

      {/* ---- Share ---- */}
      <ShareSection
        entries={shares()}
        open={openSection() === "share"}
        canWrite={canWrite()}
        user={shareUser()}
        level={shareLevel()}
        onUserChange={(user) => setShareUser(user)}
        onSelect={(user) => {
          setShareUser(user);
          if (user !== "") {
            void addShare();
          }
        }}
        onLevelChange={(level) => setShareLevel(level)}
        onToggle={() => toggle("share")}
        onRemove={(user) => void removeShare(user)}
      />

      <div class="h-px w-full shrink-0 bg-border" role="presentation" />

      {/* ---- Provenance ---- */}
      <section class="flex flex-col gap-3" aria-label={t("components.form.sidebar.provenance")}>
        <ProvenanceLine
          icon="pencil"
          label={t("components.form.sidebar.last_edited_by")}
          who={editedBy(props.doc)}
          at={stampOf(props.doc, "modified")}
        />
        <ProvenanceLine
          icon="user-round"
          label={t("components.form.sidebar.created_by")}
          who={stampOf(props.doc, "owner")}
          at={stampOf(props.doc, "creation")}
        />
      </section>

      <ConnectionsPanel
        connections={connections()}
        error={connectionsError()}
        modules={connectionModules()}
      />
      <Show when={connectionsError()}>
        <Button
          variant="outline"
          size="sm"
          class="self-start"
          disabled={loading()}
          onClick={() => void loadCollaboration()}
        >
          {t("views.common.retry")}
        </Button>
      </Show>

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

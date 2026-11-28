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

import { createTrackedEffect, createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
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
import { joinTags, relativeAge, splitTags } from "@/lib/form-layout";
import type { FormView, JsonValue } from "@/types/bridge";

import {
  parseAssignments,
  parseAttachments,
  parseShares,
  type Assignment,
  type Attachment,
  type Share,
} from "./api-types";
import { DocPicker } from "./DocPicker";
import { ConnectionsPanel, DocTypeActionsPanel } from "./FormSidebarExtras";
import { UserName } from "@/components/form/UserName";
import { FormIcon } from "./FormIcon";

export interface FormSidebarProps {
  view: FormView;
  open: boolean;
  /** The raw stored document, for the title, image and provenance. */
  doc: JsonValue;
  /** `DynMeta` as the metadata endpoint returned it (actions and modules). */
  meta: unknown;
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
  /** Re-read the document after a DocType action wrote something. */
  onReload: () => void;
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
      // the sidebar only runs methods and shows route links.
      return kind !== null && kind.kind !== "widget";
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

  const rawText = (key: string): string => {
    const raw = props.doc;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return "";
    }
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "string") {
      return value.trim();
    }
    if (typeof value === "number") {
      return String(value);
    }
    return "";
  };

  const fieldText = (fieldname: string): string => {
    const field = props.view.fields.find((candidate) => candidate.fieldname === fieldname);
    return field === undefined ? "" : field.value.text.trim();
  };

  const title = (): string => {
    const declared = props.titleField;
    if (declared !== null && declared !== "" && declared !== "name") {
      const value = fieldText(declared) || rawText(declared);
      if (value !== "") {
        return value;
      }
    }
    // The shared heuristic (`ferris_web_shared::meta::doc_label`): a document
    // with a human name is shown by it, never by an opaque id.
    for (const key of [
      "full_name",
      "display_name",
      "email",
      "subject",
      "project_name",
      "title",
      "task",
      "short_text",
      "label",
      "description",
    ]) {
      const value = fieldText(key) || rawText(key);
      if (value !== "") {
        return value;
      }
    }
    return rawText("name") || props.view.title || props.view.doctype;
  };

  const subtitle = (): string => {
    if (props.view.doctype.toLowerCase() === "user") {
      return fieldText("email") || rawText("email");
    }
    const name = rawText("name") || props.view.name;
    return name === title() ? "" : name;
  };

  const image = (): string => {
    // `DynMeta.image_field` is the declaration; the three historical names
    // remain a fallback for documents written before the role existed.
    const meta = props.meta;
    const declared =
      meta !== null && typeof meta === "object" && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)["image_field"]
        : undefined;
    if (typeof declared === "string" && declared.trim() !== "") {
      const value = rawText(declared);
      if (value !== "") {
        return value;
      }
    }
    for (const key of ["image", "user_image", "photo"]) {
      const value = rawText(key);
      if (value !== "") {
        return value;
      }
    }
    return "";
  };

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
        doctype={props.view.doctype}
        name={props.view.name}
        fields={props.view.fields}
        onReload={() => props.onReload()}
      />

      {/* ---- Assign ---- */}
      <section class="flex flex-col gap-2">
        <SidebarRow
          icon="user-plus"
          label={t("components.form.sidebar.assign")}
          ariaLabel={t("components.form.sidebar.assign_user")}
          disabled={!canWrite()}
          disabledReason={t("components.form.button.save_first")}
          onAdd={() => toggle("assign")}
        />
        <Show when={assignments().length > 0}>
          <ul class="flex flex-col gap-1.5">
            <For each={assignments()}>
              {(entry) => (
                <li class="flex items-center justify-between gap-2 text-sm">
                  <span class="min-w-0 truncate">
                    <UserName id={entry.assigned_to} />
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("components.form.sidebar.remove_assignment_for", [
                      ["user", entry.assigned_to],
                    ])}
                    disabled={!canWrite()}
                    onClick={() => void removeAssignment(entry.assigned_to)}
                  >
                    <FormIcon name="x" class="size-3.5" />
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={openSection() === "assign"}>
          <div class="flex items-center gap-2">
            <DocPicker
              id="sidebar-assign"
              target="User"
              values={assignUser() === "" ? [] : [assignUser()]}
              mode="single"
              displayField="full_name"
              placeholder={t("components.form.sidebar.search_user")}
              readOnly={!canWrite()}
              autofocus
              onChange={(next) => setAssignUser(next[0] ?? "")}
              onSelect={(next) => {
                const user = next[0] ?? "";
                setAssignUser(user);
                if (user !== "") {
                  void addAssignment();
                }
              }}
            />
          </div>
        </Show>
      </section>

      {/* ---- Attachments ---- */}
      <section class="flex flex-col gap-2">
        <SidebarRow
          icon="paperclip"
          label={t("components.form.sidebar.attachments")}
          ariaLabel={t("components.form.sidebar.attach_file")}
          disabled={!canWrite()}
          disabledReason={t("components.form.gallery.save_first")}
          onAdd={() => toggle("files")}
        />
        <Show when={attachments().length > 0}>
          <ul class="flex flex-col gap-1.5">
            <For each={attachments()}>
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
                    aria-label={t("components.form.sidebar.remove_attachment_for", [
                      ["name", entry.file_name],
                    ])}
                    disabled={!canWrite()}
                    onClick={() => void removeAttachment(entry.id)}
                  >
                    <FormIcon name="x" class="size-3.5" />
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={openSection() === "files"}>
          <div class="flex flex-col gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!canWrite() || uploadBusy()}
                onClick={() => filePicker?.click()}
              >
                {uploadBusy()
                  ? t("components.form.attach.uploading")
                  : t("components.file_picker.upload")}
              </Button>
            </div>
            <div class="flex items-center gap-2">
              <Input
                type="url"
                value={attachmentUrl()}
                disabled={!canWrite()}
                placeholder={t("components.form.sidebar.attach_url")}
                aria-label={t("components.form.sidebar.attach_url")}
                onInput={(event) => setAttachmentUrl(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    const value = attachmentUrl().trim();
                    if (value !== "") {
                      const name = value.split("/").pop() ?? "attachment";
                      void registerAttachment(name, value, 0);
                      setAttachmentUrl("");
                    }
                  }
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!canWrite() || attachmentUrl().trim() === ""}
                onClick={() => {
                  const value = attachmentUrl().trim();
                  if (value !== "") {
                    const name = value.split("/").pop() ?? "attachment";
                    void registerAttachment(name, value, 0);
                    setAttachmentUrl("");
                  }
                }}
              >
                {t("components.form.gallery.attach")}
              </Button>
            </div>
          </div>
        </Show>
      </section>

      {/* ---- Tags ---- */}
      <Show when={props.view.fields.some((field) => field.fieldname === "tags")}>
      <section class="flex flex-col gap-2">
        <SidebarRow
          icon="tag"
          label={t("components.form.sidebar.tags")}
          ariaLabel={t("components.form.sidebar.add_tag")}
          onAdd={() => toggle("tags")}
        />
        <Show when={tags().length > 0}>
          <div class="flex flex-wrap gap-1">
            <For each={tags()}>
              {(tag) => (
                <span class="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                  <span class="truncate">{tag}</span>
                  <Show when={!props.tagsReadOnly}>
                    <button
                      type="button"
                      class="shrink-0 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      aria-label={t("components.form.sidebar.remove_tag", [["tag", tag]])}
                      onClick={() => removeTag(tag)}
                    >
                      <FormIcon name="x" class="size-3" />
                    </button>
                  </Show>
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={openSection() === "tags"}>
          <div class="flex items-center gap-2">
            <DocPicker
              id="sidebar-tags"
              target="Tag"
              values={tags()}
              mode="multiple"
              placeholder={t("components.form.field.tags_placeholder")}
              readOnly={props.tagsReadOnly}
              allowFreeText
              showChips={false}
              autofocus
              onChange={(next) => props.onSetField("tags", joinTags(next))}
            />
          </div>
        </Show>
      </section>
      </Show>

      {/* ---- Share ---- */}
      <section class="flex flex-col gap-2">
        <SidebarRow
          icon="share-2"
          label={t("components.form.sidebar.share")}
          ariaLabel={t("components.form.sidebar.share_with_user")}
          disabled={!canWrite()}
          disabledReason={t("components.form.button.save_first")}
          onAdd={() => toggle("share")}
        />
        <Show when={shares().length > 0}>
          <ul class="flex flex-col gap-1.5">
            <For each={shares()}>
              {(entry) => (
                <li class="flex items-center justify-between gap-2 text-sm">
                  <span class="min-w-0 truncate">
                    <UserName id={entry.user} />
                  </span>
                  <span class="shrink-0 text-xs text-muted-foreground">
                    {entry.write
                      ? t("components.form.sidebar.can_edit")
                      : entry.read
                        ? t("components.form.sidebar.can_view")
                        : "—"}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t("components.form.sidebar.remove_share_for", [
                      ["user", entry.user],
                    ])}
                    disabled={!canWrite()}
                    onClick={() => void removeShare(entry.user)}
                  >
                    <FormIcon name="x" class="size-3.5" />
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={openSection() === "share"}>
          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <div class="w-28 shrink-0">
                <Select
                  value={shareLevel()}
                  disabled={!canWrite()}
                  aria-label={t("components.form.sidebar.share_permission")}
                  onChange={(event) =>
                    setShareLevel(event.currentTarget.value === "write" ? "write" : "read")
                  }
                >
                  <option value="read">{t("components.form.sidebar.can_view")}</option>
                  <option value="write">{t("components.form.sidebar.can_edit")}</option>
                </Select>
              </div>
              <DocPicker
                id="sidebar-share"
                target="User"
                values={shareUser() === "" ? [] : [shareUser()]}
                mode="single"
                displayField="full_name"
                placeholder={t("components.form.sidebar.search_user")}
                readOnly={!canWrite()}
                autofocus
                onChange={(next) => setShareUser(next[0] ?? "")}
                onSelect={(next) => {
                  const user = next[0] ?? "";
                  setShareUser(user);
                  if (user !== "") {
                    void addShare();
                  }
                }}
              />
            </div>
          </div>
        </Show>
      </section>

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

/* -------------------------------------------------------------------------- */
/* Rows and provenance                                                        */
/* -------------------------------------------------------------------------- */

function SidebarRow(props: {
  icon: string;
  label: string;
  ariaLabel: string;
  /** A new document has no name: its collaboration writes would 404. */
  disabled?: boolean;
  /** Why the row is disabled (shown as the button's tooltip). */
  disabledReason?: string;
  onAdd: () => void;
}) {
  const tooltip = (): string =>
    props.disabled === true && props.disabledReason !== undefined
      ? props.disabledReason
      : props.ariaLabel;
  return (
    <div class="flex items-center justify-between gap-2">
      <span class="flex items-center gap-2 text-sm font-medium text-foreground">
        <FormIcon name={props.icon} class="size-4 text-muted-foreground" />
        {props.label}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-7 text-muted-foreground hover:text-foreground max-md:size-10"
        aria-label={props.ariaLabel}
        title={tooltip()}
        disabled={props.disabled === true}
        onClick={() => props.onAdd()}
      >
        <FormIcon name="plus" class="size-4" />
      </Button>
    </div>
  );
}

function ProvenanceLine(props: {
  icon: string;
  label: string;
  who: string;
  at: string;
}) {
  const age = (): string => {
    if (props.at.trim() === "") {
      return "";
    }
    const stamp = Date.parse(props.at);
    if (!Number.isFinite(stamp)) {
      return "";
    }
    if (Date.now() - stamp < 60_000) {
      return t("components.time.now");
    }
    return t("components.time.relative_ago", [
      ["age", relativeAge(props.at, Date.now())],
    ]);
  };
  return (
    <div class="flex items-start gap-2">
      <FormIcon name={props.icon} class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm leading-5 text-muted-foreground">
          {props.label}{" "}
          <Show when={props.who.trim() !== ""} fallback={<span>—</span>}>
            <UserName id={props.who} />
          </Show>
        </p>
        <p class="text-xs text-muted-foreground" title={props.at}>
          {age()}
        </p>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Pure helpers (mirrors of `sidebar/helpers.rs`)                             */
/* -------------------------------------------------------------------------- */

function readDoc(doc: JsonValue, key: string): string {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return "";
  }
  const value = (doc as Record<string, unknown>)[key];
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}

function editedBy(doc: JsonValue): string {
  const modified = readDoc(doc, "modified_by");
  return modified === "" || modified === "—" ? readDoc(doc, "owner") : modified;
}

function stampOf(doc: JsonValue, key: string): string {
  return readDoc(doc, key);
}

/** The Desk's initials rule (`users::initials`): at most two parts, uppercased. */
function initials(label: string): string {
  const stem = label.split("@")[0] ?? label;
  let out = "";
  for (const part of stem.split(/[._\- ]/)) {
    const first = part.charAt(0);
    if (first !== "") {
      out += first.toUpperCase();
    }
    if (out.length >= 2) {
      break;
    }
  }
  return out === "" ? "?" : out;
}

/**
 * The document's version history: timeline, field diff and engine-mediated
 * restore.
 *
 * This extends `FormEngagement` rather than repeating its activity feed: the
 * activity section says *that* a write happened, this section says *what*
 * changed and offers the one safe undo. Every decision that matters is the
 * server's:
 *
 *   GET  /api/resource/{doctype}/{name}/versions
 *   POST /api/resource/{doctype}/{name}/versions/{version}/restore
 *
 * The list is already filtered by the caller's `Read` and field-level
 * permissions, and `can_write` is the engine's `Write` verdict — the panel
 * never guesses a permission from roles. A restore is a server write through
 * `DocStore::update`, so it creates a new version; the form in front of the
 * panel still holds the old document in memory and says so, instead of
 * pretending the two are equal.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { t, tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog } from "@/components/ui/dialog";
import { ariaBool } from "@/lib/aria";
import { prefetchUsers } from "@/lib/users";
import {
  fetchVersions,
  formatDiffValue,
  restoreVersion,
  type VersionChangeType,
  type VersionEntry,
  type VersionHistory,
} from "@/lib/versions";
import type { FormView } from "@/types/bridge";

import { FormIcon } from "./FormIcon";
import { UserName } from "./UserName";

export interface VersionHistoryProps {
  view: FormView;
  /** The History tabs supply the heading; the embedded panel omits it. */
  showHeading?: boolean;
}

const TYPE_LABELS: Record<VersionChangeType, { key: string; fallback: string; icon: string }> = {
  Create: { key: "views.versions.type.create", fallback: "Created", icon: "plus" },
  Update: { key: "views.versions.type.update", fallback: "Updated", icon: "pencil" },
  Submit: { key: "views.versions.type.submit", fallback: "Submitted", icon: "check" },
  Cancel: { key: "views.versions.type.cancel", fallback: "Cancelled", icon: "x" },
  Amend: { key: "views.versions.type.amend", fallback: "Amended", icon: "pencil" },
  Delete: { key: "views.versions.type.delete", fallback: "Deleted", icon: "x" },
  Restore: { key: "views.versions.type.restore", fallback: "Restored", icon: "rotate" },
};

function typeLabel(type: VersionChangeType): string {
  const label = TYPE_LABELS[type];
  return tOr(label.key, label.fallback);
}

function typeIcon(type: VersionChangeType): string {
  return TYPE_LABELS[type].icon;
}

/** An absolute local timestamp; the raw RFC 3339 stays in `title`. */
function whenText(at: string): string {
  const stamp = new Date(at);
  if (Number.isNaN(stamp.getTime())) {
    return at;
  }
  return stamp.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function versionLabel(version: number): string {
  return tOr("views.versions.version", "Version {version}", [
    ["version", String(version)],
  ]);
}

export function VersionHistory(props: VersionHistoryProps) {
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [history, setHistory] = createSignal<VersionHistory | null>(null);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [confirming, setConfirming] = createSignal<VersionEntry | null>(null);
  const [restoring, setRestoring] = createSignal(false);
  const [restoreError, setRestoreError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  // Responses are async: a slow read for the previous document must not
  // overwrite the history of the one now open.
  let generation = 0;

  const stored = () =>
    !props.view.is_new && props.view.name !== "" && props.view.doctype !== "";

  // A login updates `last_login`/`login_count` through the auth path; older
  // rows may still carry such telemetry. A version with no visible field is
  // not an edit and is hidden instead of showing an empty "Updated" entry.
  const hasVisibleChanges = (entry: VersionEntry): boolean =>
    entry.changes.length > 0 ||
    (entry.changeType !== "Update" && entry.changeType !== "Restore");

  const load = async (keep: number | null = null) => {
    const mine = ++generation;
    if (!stored()) {
      setHistory(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const outcome = await fetchVersions(props.view.doctype, props.view.name);
    if (mine !== generation) {
      return;
    }
    if (outcome.kind === "missing") {
      // The document was deleted while the panel was open: nothing to show,
      // and no error to shout about.
      setHistory(null);
      setError(null);
      setLoading(false);
      return;
    }
    if (outcome.kind === "failed") {
      setHistory(null);
      setError(outcome.message ?? tOr("views.versions.load_failed", "Could not load the version history."));
      setLoading(false);
      return;
    }
    const loaded = outcome.history;
    await prefetchUsers(loaded.versions.map((entry) => entry.changedBy));
    if (mine !== generation) {
      return;
    }
    setHistory(loaded);
    setError(null);
    setLoading(false);
    const wanted = keep ?? selected();
    const visible = loaded.versions.filter(hasVisibleChanges);
    const exists = visible.some((entry) => entry.version === wanted);
    setSelected(exists ? wanted : (visible[0]?.version ?? null));
  };

  createEffect(
    () => [props.view.doctype, props.view.name, props.view.is_new] as const,
    () => {
      setSelected(null);
      setConfirming(null);
      setRestoreError(null);
      setNotice(null);
      void load();
    },
  );

  const historyEntries = () => (history()?.versions ?? []).filter(hasVisibleChanges);

  const selectedEntry = () =>
    historyEntries().find((entry) => entry.version === selected()) ?? null;

  const canRestore = () => history()?.canWrite === true && selectedEntry() !== null;

  const openConfirm = (entry: VersionEntry) => {
    setRestoreError(null);
    setConfirming(entry);
  };

  const closeConfirm = () => {
    if (restoring()) {
      return;
    }
    setConfirming(null);
    setRestoreError(null);
  };

  const confirmRestore = async () => {
    const entry = confirming();
    if (entry === null || restoring()) {
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    const outcome = await restoreVersion(
      props.view.doctype,
      props.view.name,
      entry.version,
    );
    setRestoring(false);
    if (outcome.kind === "failed") {
      setRestoreError(
        outcome.message ?? tOr("views.versions.restore_failed", "Could not restore this version."),
      );
      return;
    }
    setConfirming(null);
    setNotice(
      tOr(
        "views.versions.restored",
        "Restored version {version}. The history now ends at version {latest}.",
        [
          ["version", String(outcome.result.restoredVersion)],
          ["latest", String(outcome.result.version)],
        ],
      ),
    );
    await load(outcome.result.version);
  };

  return (
    <section class="flex flex-col gap-3" data-name="VersionHistory">
      <Show when={props.showHeading !== false}>
        <div class="flex items-baseline justify-between gap-2">
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <FormIcon name="history" class="size-4 text-muted-foreground" />
            {tOr("views.versions.title", "Version history")}
          </h3>
          <Show when={historyEntries().length > 0}>
            <span class="text-xs text-muted-foreground">
              {tOr("views.versions.count", "{count} versions", [
                ["count", String(historyEntries().length)],
              ])}
            </span>
          </Show>
        </div>
      </Show>

      <Show when={historyEntries().length > 0}>
        <ol class="flex flex-col gap-2" aria-label={tOr("views.versions.title", "Version history")}>
          <For each={historyEntries()}>
            {(entry) => {
              const open = () => entry.version === selected();
              const panelId = `version-panel-${entry.version}`;
              return (
                <li
                  class={[
                    "overflow-hidden rounded-xl bg-background transition-colors",
                    open() ? "border-ring/60 " : "border-border",
                  ]}
                >
                  <button
                    type="button"
                    class="flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    aria-expanded={ariaBool(open())}
                    aria-controls={panelId}
                    onClick={() => setSelected(open() ? null : entry.version)}
                  >
                    <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <FormIcon name={typeIcon(entry.changeType)} class="size-4" />
                    </span>
                    <span class="min-w-0 flex-1">
                      <span class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span class="text-sm font-semibold">{versionLabel(entry.version)}</span>
                        <span class="rounded-full bg-muted px-2 py-0.5 text-[0.6875rem] font-medium text-muted-foreground">
                          {typeLabel(entry.changeType)}
                        </span>
                        <time
                          class="ms-auto text-xs whitespace-nowrap text-muted-foreground"
                          datetime={entry.changedAt}
                          title={entry.changedAt}
                        >
                          {whenText(entry.changedAt)}
                        </time>
                      </span>
                      <span class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <Show
                          when={entry.changedBy.trim() !== ""}
                          fallback={<span>{tOr("views.versions.unknown_actor", "Unknown user")}</span>}
                        >
                          <Show
                            when={(entry.changedByLabel ?? "").trim() !== ""}
                            fallback={<UserName id={entry.changedBy} class="font-medium text-foreground" />}
                          >
                            <span class="font-medium text-foreground" title={entry.changedBy}>
                              {entry.changedByLabel}
                            </span>
                          </Show>
                        </Show>
                        <Show when={entry.changes.length > 0}>
                          <span aria-hidden="true">·</span>
                          <span>
                            {tOr("views.versions.changed_fields", "{count} fields changed", [
                              ["count", String(entry.changes.length)],
                            ])}
                          </span>
                        </Show>
                        <Show when={entry.comment !== null && entry.comment.trim() !== ""}>
                          <span aria-hidden="true">·</span>
                          <span class="truncate">{entry.comment}</span>
                        </Show>
                      </span>
                    </span>
                    <FormIcon
                      name={open() ? "chevron-up" : "chevron-down"}
                      class="mt-1 size-4 shrink-0 text-muted-foreground"
                    />
                  </button>

                  <Show when={open()}>
                    <div id={panelId} class="border-t border-border/70 bg-muted/20 px-3 py-3">
                      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <p class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span>{tOr("views.versions.edited_by", "Edited by")}</span>
                          <Show
                            when={entry.changedBy.trim() !== ""}
                            fallback={<span class="font-medium text-foreground">{tOr("views.versions.unknown_actor", "Unknown user")}</span>}
                          >
                            <Show
                              when={(entry.changedByLabel ?? "").trim() !== ""}
                              fallback={<UserName id={entry.changedBy} class="font-medium text-foreground" />}
                            >
                              <span class="font-medium text-foreground" title={entry.changedBy}>
                                {entry.changedByLabel}
                              </span>
                            </Show>
                          </Show>
                          <span aria-hidden="true">·</span>
                          <time datetime={entry.changedAt} title={entry.changedAt}>
                            {whenText(entry.changedAt)}
                          </time>
                          <span aria-hidden="true">·</span>
                          <span>{typeLabel(entry.changeType)}</span>
                        </p>
                        <Show when={canRestore()}>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={restoring()}
                            onClick={() => openConfirm(entry)}
                          >
                            <FormIcon name="rotate" class="size-3.5" />
                            {tOr("views.versions.restore", "Restore")}
                          </Button>
                        </Show>
                      </div>

                      <Show when={entry.comment !== null && entry.comment.trim() !== ""}>
                        <p class="mb-3 rounded-lg bg-background px-3 py-2 text-xs text-muted-foreground">
                          {entry.comment}
                        </p>
                      </Show>

                      <Show
                        when={entry.changes.length > 0}
                        fallback={
                          <p class="rounded-lg px-3 py-4 text-center text-xs text-muted-foreground">
                            {tOr("views.versions.no_changes", "No visible field changes.")}
                          </p>
                        }
                      >
                        <div class="min-w-0 overflow-x-auto rounded-lg bg-background">
                          <table class="w-full min-w-[420px] border-collapse text-sm">
                            <caption class="sr-only">
                              {tOr(
                                "views.versions.diff_caption",
                                "Field changes in {version}",
                                [["version", versionLabel(entry.version)]],
                              )}
                            </caption>
                            <thead>
                              <tr>
                                <th scope="col" class="border-b border-border px-3 py-2 text-start text-xs font-semibold text-muted-foreground">
                                  {tOr("views.versions.field", "Field")}
                                </th>
                                <th scope="col" class="border-b border-border px-3 py-2 text-start text-xs font-semibold text-muted-foreground">
                                  {tOr("views.versions.before", "Before")}
                                </th>
                                <th scope="col" class="border-b border-border px-3 py-2 text-start text-xs font-semibold text-muted-foreground">
                                  {tOr("views.versions.after", "After")}
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              <For each={entry.changes}>
                                {(change) => (
                                  <tr class="border-b border-border/60 last:border-b-0">
                                    <th scope="row" class="px-3 py-2 align-top text-start font-mono text-xs font-medium">
                                      {change.field}
                                    </th>
                                    <td class="px-3 py-2 align-top break-words text-muted-foreground">
                                      <DiffValue value={change.old} />
                                    </td>
                                    <td class="px-3 py-2 align-top break-words">
                                      <DiffValue value={change.new} />
                                    </td>
                                  </tr>
                                )}
                              </For>
                            </tbody>
                          </table>
                        </div>
                      </Show>
                    </div>
                  </Show>
                </li>
              );
            }}
          </For>
        </ol>
      </Show>

      <AppDialog
        open={confirming() !== null}
        title={tOr("views.versions.confirm_title", "Restore this version?")}
        description={
          confirming() === null
            ? undefined
            : tOr(
                "views.versions.confirm_body",
                "The document is set back to version {version}. A new version records the restore, so nothing is erased.",
                [["version", String(confirming()!.version)]],
              )
        }
        onClose={closeConfirm}
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={restoring()} onClick={closeConfirm}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={restoring()}
              aria-busy={ariaBool(restoring())}
              onClick={() => void confirmRestore()}
            >
              <FormIcon name="rotate" class="size-3.5" />
              {restoring()
                ? tOr("views.versions.restoring", "Restoring…")
                : tOr("views.versions.confirm_action", "Restore version")}
            </Button>
          </>
        }
      >
        <div class="flex flex-col gap-2 text-sm">
          <p>
            {tOr(
              "views.versions.confirm_history",
              "History is append-only: the restore is a new entry, not a rewrite.",
            )}
          </p>
          <Show when={props.view.dirty}>
            <p class="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-foreground">
              {tOr(
                "views.versions.confirm_dirty",
                "You have unsaved changes. They are not part of the restored version and will be overwritten if you save after reloading.",
              )}
            </p>
          </Show>
          <Show when={restoreError()}>
            {(message) => (
              <p class="text-xs break-words text-destructive" role="alert">
                {message()}
              </p>
            )}
          </Show>
        </div>
      </AppDialog>
    </section>
  );
}

/** One cell of the diff table: an em dash for empty, text otherwise. */
function DiffValue(props: { value: JsonValue }) {
  const text = () => formatDiffValue(props.value);
  return (
    <Show when={text() !== ""} fallback={<span class="text-muted-foreground">—</span>}>
      <code class="font-mono text-xs whitespace-pre-wrap break-words">{text()}</code>
    </Show>
  );
}

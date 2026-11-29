/**
 * The sidebar's Attachments section: the stored files, the upload button and
 * the by-URL form.
 *
 * The hidden `<input type="file">` lives in the container (it is one node for
 * the whole panel); this section only asks it to open.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/app/text";
import type { Attachment } from "../api-types";
import { FormIcon } from "../FormIcon";
import { SidebarRow } from "./SidebarRow";

export interface AttachmentsSectionProps {
  entries: readonly Attachment[];
  open: boolean;
  canWrite: boolean;
  busy: boolean;
  url: string;
  onUrlChange: (value: string) => void;
  onToggle: () => void;
  onPick: () => void;
  onAttach: () => void;
  onRemove: (id: string) => void;
}

export function AttachmentsSection(props: AttachmentsSectionProps) {
  return (
    <section class="flex flex-col gap-2">
      <SidebarRow
        icon="paperclip"
        label={t("components.form.sidebar.attachments")}
        ariaLabel={t("components.form.sidebar.attach_file")}
        disabled={!props.canWrite}
        disabledReason={t("components.form.gallery.save_first")}
        onAdd={() => props.onToggle()}
      />
      <Show when={props.entries.length > 0}>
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
                  aria-label={t("components.form.sidebar.remove_attachment_for", [
                    ["name", entry.file_name],
                  ])}
                  disabled={!props.canWrite}
                  onClick={() => props.onRemove(entry.id)}
                >
                  <FormIcon name="x" class="size-3.5" />
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.open}>
        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!props.canWrite || props.busy}
              onClick={() => props.onPick()}
            >
              {props.busy
                ? t("components.form.attach.uploading")
                : t("components.file_picker.upload")}
            </Button>
          </div>
          <div class="flex items-center gap-2">
            <Input
              type="url"
              value={props.url}
              disabled={!props.canWrite}
              placeholder={t("components.form.sidebar.attach_url")}
              aria-label={t("components.form.sidebar.attach_url")}
              onInput={(event) => props.onUrlChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  props.onAttach();
                }
              }}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!props.canWrite || props.url.trim() === ""}
              onClick={() => props.onAttach()}
            >
              {t("components.form.gallery.attach")}
            </Button>
          </div>
        </div>
      </Show>
    </section>
  );
}

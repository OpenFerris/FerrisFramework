
/**
 * The form's small modal dialogs: rename, delete, leave-with-unsaved-changes
 * and the shortcut reference.
 *
 * Each one is a native `<dialog>` through the shared `Dialog` component, so the
 * focus trap, Escape and the page's own open/closed state are the same model
 * the rest of the Desk uses. The page owns the outcome; these only collect the
 * confirmation.
 */

import { createTrackedEffect, createSignal, For, Show, createEffect } from "solid-js";

import { Button } from "@/components/ui/button";
import { t } from "@/app/text";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { FieldState } from "@/types/bridge";

import { FORM_SHORTCUTS } from "./FormTopBar";

export interface RenameDialogProps {
  open: boolean;
  current: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
}

export function RenameDialog(props: RenameDialogProps) {
  const [value, setValue] = createSignal("");

  createEffect(
    () => [props.open, props.current] as const,
    ([open, current]) => {
      if (open) {
        setValue(current);
      }
    },
  );

  const submit = () => {
    const next = value().trim();
    if (next === "" || next === props.current) {
      props.onClose();
      return;
    }
    props.onSubmit(next);
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      title={t("components.form.rename.title")}
      description={t("components.form.rename.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="default" onClick={submit}>
            {t("components.form.rename.submit")}
          </Button>
        </>
      }
    >
      <label class="flex flex-col gap-1 text-sm font-medium">
        {t("components.form.rename.placeholder")}
        <Input
          type="text"
          value={value()}
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>
    </Dialog>
  );
}

export interface DeleteDialogProps {
  open: boolean;
  name: string;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteDialog(props: DeleteDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={t("components.form.delete.title")}
      description={t("components.form.delete.description")}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {t("components.form.delete.keep")}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              props.onClose();
              props.onConfirm();
            }}
          >
            {t("components.form.delete.confirm")}
          </Button>
        </>
      }
    >
      <p class="text-sm">
        {t("components.form.delete.body", [["name", props.name]])}
      </p>
    </Dialog>
  );
}

export interface LeaveDialogProps {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}

export function LeaveDialog(props: LeaveDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={t("components.form.leave.title")}
      description={t("components.form.leave.description")}
      onClose={props.onStay}
      footer={
        <>
          <Button variant="outline" onClick={props.onStay}>
            {t("components.form.leave.keep")}
          </Button>
          <Button variant="destructive" onClick={props.onLeave}>
            {t("components.form.leave.confirm")}
          </Button>
        </>
      }
    >
      <p class="text-sm">
        {t("components.form.leave.body")}
      </p>
    </Dialog>
  );
}

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsDialog(props: ShortcutsDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={t("components.form.shortcuts.title")}
      onClose={props.onClose}
      footer={
        <Button variant="outline" onClick={props.onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <For each={FORM_SHORTCUTS}>
          {([keys, description]) => (
            <>
              <dt class="font-mono text-xs text-foreground">{keys}</dt>
              <dd class="text-muted-foreground">{t(description)}</dd>
            </>
          )}
        </For>
      </dl>
      <p class="text-xs text-muted-foreground">
        {t("components.form.shortcuts.note")}
      </p>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Jump to field / linked documents                                           */
/* -------------------------------------------------------------------------- */

/** The layout breaks and read-only renderers have no input to focus. */
export function isJumpable(fieldtype: string): boolean {
  return !["Tab Break", "Section Break", "Column Break", "HTML", "Table"].includes(
    fieldtype,
  );
}

function focusField(fieldname: string): void {
  if (typeof document === "undefined") {
    return;
  }
  const element = document.getElementById(`field-${fieldname}`);
  if (element === null) {
    return;
  }
  (element as HTMLElement).focus();
  (element as HTMLElement).scrollIntoView({ block: "center" });
}

export interface JumpToFieldDialogProps {
  open: boolean;
  fields: readonly FieldState[];
  onClose: () => void;
}

export function JumpToFieldDialog(props: JumpToFieldDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={t("components.form.menu.jump_to_field")}
      description={t("components.form.shortcuts.jump_description")}
      onClose={props.onClose}
      footer={
        <Button variant="outline" onClick={props.onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <div class="flex max-h-80 flex-col gap-1 overflow-y-auto">
        <For each={props.fields.filter((field) => isJumpable(field.fieldtype))}>
          {(field) => (
            <button
              type="button"
              class="flex items-center justify-between rounded-md px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => {
                focusField(field.fieldname);
                props.onClose();
              }}
            >
              <span class="truncate">{field.label || field.fieldname}</span>
              <span class="ms-2 shrink-0 font-mono text-xs text-muted-foreground">
                {field.fieldname}
              </span>
            </button>
          )}
        </For>
      </div>
    </Dialog>
  );
}

export interface LinkedDocument {
  label: string;
  target: string;
  value: string;
}

export interface LinkedDocumentsDialogProps {
  open: boolean;
  module: string;
  linked: readonly LinkedDocument[];
  onClose: () => void;
}

export function LinkedDocumentsDialog(props: LinkedDocumentsDialogProps) {
  const href = (entry: LinkedDocument): string =>
    `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(entry.target)}/${encodeURIComponent(entry.value)}`;
  return (
    <Dialog
      open={props.open}
      title={t("components.form.linked_docs.title")}
      onClose={props.onClose}
      footer={
        <Button variant="outline" onClick={props.onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <div class="flex max-h-80 flex-col gap-1 overflow-y-auto">
        <Show
          when={props.linked.length > 0}
          fallback={
            <p class="py-4 text-center text-sm text-muted-foreground">
              {t("components.form.linked_docs.empty")}
            </p>
          }
        >
          <For each={props.linked}>
            {(entry) => (
              <a
                class="flex items-center justify-between rounded-md px-3 py-2 text-sm outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
                href={href(entry)}
                onClick={props.onClose}
              >
                <span class="truncate">{entry.label}</span>
                <span class="ms-2 shrink-0 font-mono text-xs text-muted-foreground">
                  {entry.target}/{entry.value}
                </span>
              </a>
            )}
          </For>
        </Show>
      </div>
    </Dialog>
  );
}


/**
 * The settings surface's small shared pieces: a card, inline feedback, a
 * loading block, the "not migrated yet" panel and the labelled-control helpers.
 *
 * Only tokens and the `.ferris-*` catalogue decide colour; these helpers never
 * build a class name from data. Every message is a live region so a refusal the
 * server sent is announced instead of silently painted red.
 */

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { tOr } from "@/app/text";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";

export interface SettingsPanelProps {
  title: string;
  description?: string;
  class?: string;
  children: JSX.Element;
}

/** One section of a settings tab: a card with its own heading. */
export function SettingsPanel(props: SettingsPanelProps) {
  return (
    <section class={`ferris-card flex flex-col gap-4 rounded-xl border p-4 ${props.class ?? ""}`}>
      <header class="flex flex-col gap-1">
        <h2 class="text-base font-semibold text-foreground">{props.title}</h2>
        <Show when={props.description !== undefined && props.description !== ""}>
          <p class="text-sm text-muted-foreground">{props.description}</p>
        </Show>
      </header>
      {props.children}
    </section>
  );
}

export type FeedbackKind = "error" | "success" | "warning" | "info";

const FEEDBACK_TONE: Record<FeedbackKind, string> = {
  error: "border-destructive/50 bg-destructive/10",
  success: "border-success/50 bg-success/10",
  warning: "border-warning/50 bg-warning/10",
  info: "border-info/50 bg-info/10",
};

/** One inline message. Errors keep the response text verbatim. */
export function Feedback(props: { kind: FeedbackKind; message?: string | null }) {
  return (
    <Show when={props.message !== undefined && props.message !== null && props.message !== ""}>
      <p
        role={props.kind === "error" ? "alert" : "status"}
        class={`rounded-md border px-3 py-2 text-sm text-foreground ${FEEDBACK_TONE[props.kind]}`}
      >
        {props.message}
      </p>
    </Show>
  );
}

/** A skeleton block with a screen-reader status; used while a read is in flight. */
export function LoadingBlock(props: { lines?: number; label?: string }) {
  const lines = () => props.lines ?? 3;
  return (
    <div class="flex flex-col gap-2" role="status" aria-busy="true">
      <span class="sr-only">{props.label ?? tOr("common.loading", "Loading…")}</span>
      {Array.from({ length: lines() }, (_, index) => (
        <Skeleton class={index === lines() - 1 ? "h-4 w-2/3" : "h-4 w-full"} />
      ))}
    </div>
  );
}

/**
 * The ADR 0003 placeholder pattern, inside the settings content.
 *
 * A section that has no ported screen yet names itself and says so; it never
 * looks like an empty panel and never shows invented data.
 */
export function NotMigrated(props: { view: string; note?: string; path?: string }) {
  return (
    <Empty class="my-2" data-name="SettingsNotMigrated" data-view={props.view}>
      <EmptyHeader>
        <EmptyTitle>{props.view}</EmptyTitle>
        <EmptyDescription>{tOr("views.common.not_migrated", "Not migrated yet — see ADR 0003.")}</EmptyDescription>
        <Show when={props.note !== undefined && props.note !== ""}>
          <EmptyDescription class="text-xs">{props.note}</EmptyDescription>
        </Show>
        <Show when={props.path !== undefined && props.path !== ""}>
          <p class="text-xs text-muted-foreground">
            <code>{props.path}</code>
          </p>
        </Show>
      </EmptyHeader>
    </Empty>
  );
}

/** A labelled control: label, control, optional hint. */
export function SettingsField(props: {
  id: string;
  label: string;
  hint?: string;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <div class={`flex min-w-0 flex-col gap-1 ${props.class ?? ""}`}>
      <label for={props.id} class="text-xs font-medium text-foreground">
        {props.label}
      </label>
      {props.children}
      <Show when={props.hint !== undefined && props.hint !== ""}>
        <p id={`${props.id}-hint`} class="text-xs text-muted-foreground">
          {props.hint}
        </p>
      </Show>
    </div>
  );
}

/** The DocType picker the two permission cards share. */
export function DocTypeSelect(props: {
  id: string;
  value: string;
  options: string[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      id={props.id}
      class="h-8"
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.currentTarget.value)}
    >
      <option value="">{tOr("views.common.choose_doctype", "Choose a DocType…")}</option>
      <For each={props.options}>{(name) => <option value={name}>{name}</option>}</For>
    </Select>
  );
}

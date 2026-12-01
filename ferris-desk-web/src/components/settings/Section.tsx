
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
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
    <Card class={props.class}>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <Show when={props.description !== undefined && props.description !== ""}>
          <CardDescription>{props.description}</CardDescription>
        </Show>
      </CardHeader>
      <CardContent class="flex flex-col gap-4">{props.children}</CardContent>
    </Card>
  );
}

export type FeedbackKind = "error" | "success" | "warning" | "info";

/** One inline message. Errors keep the response text verbatim. */
export function Feedback(props: { kind: FeedbackKind; message?: string | null }) {
  return (
    <Show when={props.message !== undefined && props.message !== null && props.message !== ""}>
      <Alert
        variant={props.kind === "error" ? "destructive" : "default"}
        role={props.kind === "error" ? "alert" : "status"}
        class={
          props.kind === "success"
            ? "border-success/40 bg-success/10"
            : props.kind === "warning"
              ? "border-warning/40 bg-warning/10"
              : props.kind === "info"
                ? "border-info/40 bg-info/10"
                : undefined
        }
      >
        <AlertDescription class="text-foreground">{props.message}</AlertDescription>
      </Alert>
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
    <Field class={props.class}>
      <FieldLabel for={props.id}>{props.label}</FieldLabel>
      <FieldContent>{props.children}</FieldContent>
      <Show when={props.hint !== undefined && props.hint !== ""}>
        <FieldDescription id={`${props.id}-hint`}>{props.hint}</FieldDescription>
      </Show>
    </Field>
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

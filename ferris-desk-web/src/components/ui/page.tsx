/**
 * The small page-level pieces the routes share.
 *
 * A route's title, its description and its first action were copied into every
 * screen with slightly different sizes (`text-xl` in Settings, `text-2xl`
 * elsewhere) and the read/error/warning strip was re-implemented once per page.
 * These helpers keep the hierarchy in one place: one title size, one
 * description colour, one banner geometry, and a retry button that already
 * grows to a real target on a phone.
 *
 * They own no state and dispatch nothing: a page still passes its own strings
 * (already translated) and its own callbacks.
 */

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
  title: string;
  description?: string;
  /** The heading id, for a page `<section aria-labelledby>`. */
  id?: string;
  class?: string;
  /** Page actions (a search box, a zoom switch, …). */
  children?: JSX.Element;
}

/** Title, optional description and the page's own controls. */
export function PageHeader(props: PageHeaderProps) {
  return (
    <header
      data-slot="page-header"
      class={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between",
        props.class,
      )}
    >
      <div class="flex min-w-0 flex-col gap-1">
        <h1
          id={props.id}
          class="ferris-display break-words text-[1.75rem] leading-tight text-foreground"
        >
          {props.title}
        </h1>
        <Show when={props.description !== undefined && props.description !== ""}>
          <p class="max-w-2xl break-words text-sm text-muted-foreground">
            {props.description}
          </p>
        </Show>
      </div>
      <Show when={props.children}>
        <div class="flex min-w-0 flex-wrap items-center gap-2">{props.children}</div>
      </Show>
    </header>
  );
}

export type NoticeTone = "error" | "warning" | "success" | "info" | "muted";

export interface NoticeProps {
  /** `error` by default: the strip explains a failed read. */
  tone?: NoticeTone;
  /** An optional bold first line ("Something went wrong"). */
  title?: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Override the tone's default role (`error` -> alert, others -> status). */
  role?: "alert" | "status";
  class?: string;
}

/**
 * One inline message strip.
 *
 * The tones read the status tokens, so light and dark are the same classes.
 * The action is a real `Button` and wraps under the text on a phone instead of
 * squeezing it; the strip is announced as an alert only when it is an error,
 * because a stale-configuration warning must not interrupt the reader.
 */
export function Notice(props: NoticeProps) {
  const tone = (): NoticeTone => props.tone ?? "error";
  const toneClass = (): string => {
    switch (tone()) {
      case "warning":
        return "border-warning/50 bg-warning/10 text-foreground";
      case "success":
        // The tinted surface carries the tone; the text stays on `foreground`
        // so a light green is not asked to be readable on white.
        return "border-success/40 bg-success/10 text-foreground";
      case "info":
        return "border-info/40 bg-info/10 text-foreground";
      case "muted":
        return "border-border bg-muted text-muted-foreground";
      default:
        return "border-destructive/40 bg-destructive/10 text-destructive";
    }
  };

  return (
    <div
      data-slot="notice"
      data-tone={tone()}
      role={props.role ?? (tone() === "error" ? "alert" : "status")}
      class={cn(
        "flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        toneClass(),
        props.class,
      )}
    >
      <div class="min-w-0 flex-1 break-words">
        <Show when={props.title !== undefined && props.title !== ""}>
          <p class="font-medium">{props.title}</p>
        </Show>
        <p class={props.title === undefined || props.title === "" ? undefined : "mt-0.5"}>
          {props.message}
        </p>
      </div>
      <Show when={props.actionLabel !== undefined && props.onAction !== undefined}>
        <Button
          variant="outline"
          size="sm"
          class="shrink-0 max-md:h-10"
          onClick={() => props.onAction?.()}
        >
          {props.actionLabel}
        </Button>
      </Show>
    </div>
  );
}

export interface PageLoadingProps {
  /** Screen-reader and visible label; the catalogue's "Loading…" by default. */
  label?: string;
  lines?: number;
  class?: string;
}

/** The first read of a page: a labelled status plus skeleton rows. */
export function PageLoading(props: PageLoadingProps) {
  const lines = (): number => props.lines ?? 3;
  return (
    <div
      class={cn(
        "flex flex-col gap-2 rounded-xl border border-border p-4",
        props.class,
      )}
      role="status"
      aria-busy="true"
      aria-live="polite"
    >
      <span class="text-sm text-muted-foreground">
        {props.label ?? tOr("views.common.loading", "Loading…")}
      </span>
      {Array.from({ length: lines() }, (_, index) => (
        <Skeleton class={index === lines() - 1 ? "h-6 w-10/12" : "h-6 w-full"} />
      ))}
    </div>
  );
}

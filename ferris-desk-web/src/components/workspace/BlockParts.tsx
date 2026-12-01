/**
 * Small shared pieces of a workspace block card.
 *
 * The blocks load independently, so each one paints the same three states:
 * a labelled skeleton, a real error with the server's message, and a declared
 * "not configured" surface that links to the place the missing row is edited
 * (`Workspace` deliberately has no invented defaults).
 */

import { For, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export type BlockState<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string; missing: boolean }
  | { kind: "unconfigured"; message: string }
  | { kind: "ready"; value: T };

export function BlockLoading(props: { lines?: number }) {
  const lines = (): number => props.lines ?? 2;
  return (
    <div class="flex flex-col gap-2" role="status" aria-live="polite">
      <span class="sr-only">{t("common.loading")}</span>
      <Skeleton class="h-6 w-1/3" />
      <For each={Array.from({ length: lines() }, (_, index) => index)}>
        {(index) => <Skeleton class={index === lines() - 1 ? "h-4 w-1/2" : "h-4 w-full"} />}
      </For>
    </div>
  );
}

export function ConfigureButton(props: { href: string | null; label?: string }) {
  return (
    <Show when={props.href}>
      {(href) => (
        <Button as="a" variant="outline" size="sm" class="w-fit" href={href()}>
          {props.label ?? t("desk.workspace.configure")}
        </Button>
      )}
    </Show>
  );
}

export function Unconfigured(props: { message: string; href: string | null }) {
  return (
    <div class="flex flex-col gap-2 rounded-lg border border-dashed p-4">
      <p class="text-sm text-muted-foreground">{props.message}</p>
      <ConfigureButton href={props.href} />
    </div>
  );
}

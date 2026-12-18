/**
 * The collection-mode switcher the shell's top bar paints.
 *
 * The current mode is the trigger (not a menu item): `view_switcher` filters it
 * out of the items, so choosing the mode already on screen is not offered. The
 * bar owns the placement and the order; this component owns only the dropdown.
 */

import { For, Show } from "solid-js";

import type { FormBarSwitcher } from "@/components/form/form-bar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";

import { Icon } from "./icons";

export function SwitcherMenu(props: {
  switcher: FormBarSwitcher;
  onNavigate: (href: string) => void;
}) {
  const others = () =>
    props.switcher.options.filter((option) => option.href !== props.switcher.current.href);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10"
        aria-label={props.switcher.label}
        title={props.switcher.label}
      >
        <Show when={props.switcher.current.icon}>
          {(icon) => <Icon name={icon()} class="size-4 max-md:size-[1.125rem] shrink-0" />}
        </Show>
        <span class="max-md:sr-only">{props.switcher.current.label}</span>
        <Icon name="chevron-down" class="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <For each={others()}>
          {(option) => (
            <DropdownMenuItem onSelect={() => props.onNavigate(option.href)}>
              <Show when={option.icon}>
                {(icon) => (
                  <Icon name={icon()} class="size-4 shrink-0 text-muted-foreground" />
                )}
              </Show>
              {option.label}
            </DropdownMenuItem>
          )}
        </For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

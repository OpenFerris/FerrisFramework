// Inline SVG icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import type { ComponentProps, JSX } from "@solidjs/web"
import {
  Combobox as SdkCombobox,
  ComboboxInput as SdkComboboxInput,
  ComboboxTrigger as SdkComboboxTrigger,
  ComboboxContent as SdkComboboxContent,
  ComboboxList as SdkComboboxList,
  ComboboxItem as SdkComboboxItem,
  ComboboxItemIndicator as SdkComboboxItemIndicator,
  ComboboxItemText as SdkComboboxItemText,
  ComboboxGroup as SdkComboboxGroup,
  ComboboxGroupLabel as SdkComboboxGroupLabel,
  ComboboxEmpty as SdkComboboxEmpty,
  ComboboxClear as SdkComboboxClear,
  ComboboxChips as SdkComboboxChips,
  ComboboxChip as SdkComboboxChip,
  ComboboxChipRemove as SdkComboboxChipRemove,
  ComboboxValue as SdkComboboxValue,
  ComboboxSeparator as SdkComboboxSeparator
} from "@ui-sdk/solid/combobox"
import { omit, Show } from "solid-js"

import { t } from "@/app/text"
import { cn } from "@/lib/utils"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton
} from "@/components/ui/input-group"
const Combobox = SdkCombobox
const ComboboxValue = SdkComboboxValue
type ComboboxInputProps = Omit<
  ComponentProps<typeof SdkComboboxInput>,
  "class"
> & {
  class?: string
  children?: JSX.Element
  showTrigger?: boolean
  showClear?: boolean
  /** Accessible name of the chevron trigger. */
  triggerLabel?: string
}
const ComboboxInput = (props: ComboboxInputProps) => {
  const rest = omit(props, "class", "children", "showTrigger", "showClear", "triggerLabel")
  return (
    <InputGroup class={cn("w-auto", props.class)}>
      <SdkComboboxInput
        {...rest}
        tabindex={(props as { readOnly?: boolean }).readOnly ? -1 : props.tabindex}
        data-ui="input-group-control"
        class={cn(
          "h-9 rounded-md border border-input bg-transparent px-2.5 py-1 text-base shadow-xs transition-[color,box-shadow] file:h-7 file:text-sm file:font-medium focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent w-full min-w-0 flex-1 outline-none placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 read-only:cursor-default read-only:caret-transparent read-only:focus-visible:ring-0 read-only:focus-visible:border-input"
        )}
      />
      <InputGroupAddon align="inline-end">
        <Show when={props.showTrigger !== false}>
          <ComboboxTrigger
            disabled={props.disabled}
            aria-label={props.triggerLabel ?? t("ui.combobox.show_options")}
            class="group-has-data-[slot=combobox-clear]/input-group:hidden"
          />
        </Show>
        <Show when={props.showClear}>
          <ComboboxClear disabled={props.disabled} />
        </Show>
      </InputGroupAddon>
      {props.children}
    </InputGroup>
  )
}
const ComboboxTrigger = (
  props: Omit<
    ComponentProps<typeof SdkComboboxTrigger>,
    "class" | "children"
  > & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxTrigger
    aria-label={t("ui.combobox.show_options")}
    render={(partProps) => (
      <InputGroupButton {...partProps} size="icon-xs" variant="ghost" />
    )}
    {...props}
    class={cn("[&_svg:not([class*='size-'])]:size-4", props.class)}
  >
    {props.children ?? (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="size-4 text-muted-foreground pointer-events-none"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    )}
  </SdkComboboxTrigger>
)
const ComboboxClear = (
  props: Omit<ComponentProps<typeof SdkComboboxClear>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxClear
    aria-label={t("ui.combobox.clear_selection")}
    render={(partProps) => (
      <InputGroupButton {...partProps} size="icon-xs" variant="ghost" />
    )}
    {...props}
    class={cn("", props.class)}
  >
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="pointer-events-none"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  </SdkComboboxClear>
)
const ComboboxContent = (
  props: Omit<
    ComponentProps<typeof SdkComboboxContent>,
    "class" | "children"
  > & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxContent
    sideOffset={6}
    align="start"
    {...props}
    class={cn(
      "max-h-72 min-w-36 overflow-hidden rounded-md bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-[var(--motion-base)] ease-[var(--motion-ease-out)] data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 *:data-[slot=input-group]:m-1 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:h-8 *:data-[slot=input-group]:border-input/30 *:data-[slot=input-group]:bg-input/30 *:data-[slot=input-group]:shadow-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 group/combobox-content relative z-50 max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-[calc(var(--anchor-width)+--spacing(7))] origin-(--transform-origin) [[data-slot=combobox-chips]~&]:min-w-(--anchor-width)",
      props.class
    )}
  />
)
const ComboboxList = (
  props: Omit<ComponentProps<typeof SdkComboboxList>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxList
    {...props}
    class={cn(
      "no-scrollbar max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--available-height)---spacing(9)))] scroll-py-1 overflow-y-auto p-1 group-has-[[data-slot=combobox-empty][data-empty]]/combobox-content:p-0 overflow-y-auto overscroll-contain",
      props.class
    )}
  />
)
const ComboboxItem = (
  props: Omit<ComponentProps<typeof SdkComboboxItem>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxItem
    {...props}
    class={cn(
      "gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground [&_svg:not([class*='size-'])]:size-4 relative flex w-full cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
      props.class
    )}
  >
    {props.children}
    <SdkComboboxItemIndicator class="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="pointer-events-none"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </SdkComboboxItemIndicator>
  </SdkComboboxItem>
)
const ComboboxItemText = SdkComboboxItemText
const ComboboxGroup = (
  props: Omit<ComponentProps<typeof SdkComboboxGroup>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxGroup {...props} class={cn("", props.class)} />
)
const ComboboxLabel = (
  props: Omit<
    ComponentProps<typeof SdkComboboxGroupLabel>,
    "class" | "children"
  > & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxGroupLabel
    {...props}
    class={cn("px-2 py-1.5 text-xs text-muted-foreground", props.class)}
  />
)
const ComboboxEmpty = (
  props: Omit<ComponentProps<typeof SdkComboboxEmpty>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxEmpty {...props} class={cn("hidden w-full justify-center py-2 text-center text-sm text-muted-foreground data-empty:flex", props.class)} />
)
const ComboboxSeparator = (
  props: Omit<
    ComponentProps<typeof SdkComboboxSeparator>,
    "class" | "children"
  > & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxSeparator
    {...props}
    class={cn("-mx-1 my-1 h-px bg-border", props.class)}
  />
)
const ComboboxChips = (
  props: Omit<ComponentProps<typeof SdkComboboxChips>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxChips
    render={InputGroup}
    {...props}
    class={cn("flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent bg-clip-padding px-2.5 py-1.5 text-sm shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 has-data-[slot=combobox-chip]:px-1.5 dark:bg-input/30 dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40 flex-wrap", props.class)}
  />
)
const ComboboxChip = (
  props: Omit<ComponentProps<typeof SdkComboboxChip>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => <SdkComboboxChip {...props} class={cn("flex h-[calc(--spacing(5.5))] w-fit items-center justify-center gap-1 rounded-sm bg-muted px-1.5 text-xs font-medium whitespace-nowrap text-foreground has-data-[slot=combobox-chip-remove]:pr-0", props.class)} />
const ComboboxChipRemove = (
  props: Omit<
    ComponentProps<typeof SdkComboboxChipRemove>,
    "class" | "children"
  > & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxChipRemove
    aria-label={t("ui.combobox.remove_selection")}
    {...props}
    class={cn("-ml-1 opacity-50 hover:opacity-100", props.class)}
  >
    {props.children ?? (
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class=""
      >
        <path d="M18 6 6 18" />
        <path d="m6 6 12 12" />
      </svg>
    )}
  </SdkComboboxChipRemove>
)
const ComboboxChipInput = (
  props: Omit<ComponentProps<typeof SdkComboboxInput>, "class" | "children"> & {
    class?: string
    children?: JSX.Element
  }
) => (
  <SdkComboboxInput
    data-ui="input-group-control"
    {...props}
    class={cn(
      "min-w-24 flex-1 outline-none placeholder:text-muted-foreground",
      props.class
    )}
  />
)
export {
  Combobox,
  ComboboxValue,
  ComboboxInput,
  ComboboxTrigger,
  ComboboxClear,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxItemText,
  ComboboxGroup,
  ComboboxLabel,
  ComboboxEmpty,
  ComboboxSeparator,
  ComboboxChips,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChipInput
}

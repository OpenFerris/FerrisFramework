import { type ComponentProps } from "@solidjs/web"
import {
  Popover as SdkPopover,
  PopoverTrigger as SdkPopoverTrigger,
  PopoverContent as SdkPopoverContent,
  PopoverClose as SdkPopoverClose,
  PopoverTitle as SdkPopoverTitle,
  PopoverDescription as SdkPopoverDescription,
  PopoverArrow as SdkPopoverArrow,
  createPopoverController
} from "@ui-sdk/solid/popover"
import { Show, createContext, omit, useContext } from "solid-js"
import type { JSX } from "@solidjs/web"

import { AppSheet } from "@/app/app-sheet"
import { cn } from "@/lib/utils"
type PopoverProps = ComponentProps<typeof SdkPopover>
const PopoverControl = createContext<{ close: () => void }>()
const phone = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(width < 48rem)").matches
const Popover = (props: PopoverProps) => {
  const controller = createPopoverController()
  return (
    <PopoverControl value={{ close: () => controller.close() }}>
      <SdkPopover controller={controller} {...props} />
    </PopoverControl>
  )
}
type PopoverTriggerProps = Omit<
  ComponentProps<typeof SdkPopoverTrigger>,
  "class"
> & {
  class?: string
}
const PopoverTrigger = (props: PopoverTriggerProps) => (
  <SdkPopoverTrigger
    {...props}
    class={cn(
      "inline-flex items-center justify-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1 text-sm shadow-xs transition-colors hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
      props.class
    )}
  />
)
type PopoverContentProps = Omit<
  ComponentProps<typeof SdkPopoverContent>,
  "class"
> & {
  class?: string
}
const PopoverContent = (props: PopoverContentProps) => {
  const others = omit(props, "class", "children")
  const control = useContext(PopoverControl)
  const base = cn(
    "flex flex-col gap-4 rounded-md bg-popover p-4 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-[var(--motion-base)] ease-[var(--motion-ease-out)] data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 z-50 w-72 origin-(--transform-origin) outline-hidden",
    { "ferris-app-sheet-host": phone() },
    props.class,
  )
  return (
    <SdkPopoverContent class={base} {...others}>
      <Show
        when={phone() && control !== undefined}
        fallback={props.children as unknown as JSX.Element}
      >
        <AppSheet
          open
          role="presentation"
          class="ferris-app-sheet-panel--popover"
          bodyClass="p-3"
          onClose={() => control?.close()}
        >
          {props.children as unknown as JSX.Element}
        </AppSheet>
      </Show>
    </SdkPopoverContent>
  )
}
type PopoverCloseButtonProps = Omit<
  ComponentProps<typeof SdkPopoverClose>,
  "class"
> & {
  class?: string
}
const PopoverCloseButton = (props: PopoverCloseButtonProps) => (
  <SdkPopoverClose {...props} class={cn(props.class)} />
)
type PopoverHeaderProps = ComponentProps<"div"> & {
  class?: string | undefined
}
const PopoverHeader = (props: PopoverHeaderProps) => (
  <div
    data-slot="popover-header"
    {...props}
    class={cn("flex flex-col gap-1 text-sm", props.class)}
  />
)
type PopoverTitleProps = Omit<
  ComponentProps<typeof SdkPopoverTitle>,
  "class"
> & {
  class?: string
}
const PopoverTitle = (props: PopoverTitleProps) => (
  <SdkPopoverTitle {...props} class={cn("font-medium", props.class)} />
)
type PopoverDescriptionProps = Omit<
  ComponentProps<typeof SdkPopoverDescription>,
  "class"
> & {
  class?: string
}
const PopoverDescription = (props: PopoverDescriptionProps) => (
  <SdkPopoverDescription
    {...props}
    class={cn("text-muted-foreground", props.class)}
  />
)
type PopoverArrowProps = Omit<
  ComponentProps<typeof SdkPopoverArrow>,
  "class"
> & {
  class?: string
}
const PopoverArrow = (props: PopoverArrowProps) => (
  <SdkPopoverArrow {...props} class={cn(props.class)} />
)
export {
  Popover,
  PopoverArrow,
  PopoverCloseButton,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger
}

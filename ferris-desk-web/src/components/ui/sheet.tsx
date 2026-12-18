// Inline SVG icons from Lucide (https://lucide.dev), ISC License, Copyright (c) Lucide Icons and Contributors.
import { type ComponentProps, type JSX } from "@solidjs/web"
import {
  Dialog as SdkDialog,
  DialogTrigger as SdkDialogTrigger,
  DialogClose as SdkDialogClose,
  DialogBackdrop as SdkDialogBackdrop,
  DialogContent as SdkDialogContent,
  DialogTitle as SdkDialogTitle,
  DialogDescription as SdkDialogDescription
} from "@ui-sdk/solid/dialog"
import { merge, omit, Show, type Component } from "solid-js"

import { cn } from "@/lib/utils"
import { t } from "@/app/text"
import { Button } from "@/components/ui/button"
type SheetProps = ComponentProps<typeof SdkDialog>
const Sheet: Component<SheetProps> = (props) => <SdkDialog {...props} />
type SheetTriggerProps = Omit<
  ComponentProps<typeof SdkDialogTrigger>,
  "class"
> & {
  class?: string
}
const SheetTrigger = (props: SheetTriggerProps) => (
  <SdkDialogTrigger {...props} />
)
type SheetCloseProps = Omit<ComponentProps<typeof SdkDialogClose>, "class"> & {
  class?: string
}
const SheetClose = (props: SheetCloseProps) => <SdkDialogClose {...props} />
type SheetOverlayProps = Omit<
  ComponentProps<typeof SdkDialogBackdrop>,
  "class"
> & {
  class?: string
}
const SheetOverlay = (props: SheetOverlayProps) => (
  <SdkDialogBackdrop
    {...props}
    class={cn(
      "bg-black/10 supports-backdrop-filter:backdrop-blur-xs duration-[var(--motion-slow)] ease-[var(--motion-ease-out)] data-ending-style:animate-out data-ending-style:fade-out-0 data-open:animate-in data-open:fade-in-0 fixed inset-0 isolate z-50",
      props.class
    )}
  />
)
type SheetContentProps = (Omit<
  ComponentProps<typeof SdkDialogContent>,
  "class"
> & {
  class?: string
  "data-slot"?: string
}) & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  /** Accessible name of the corner close button. */
  closeLabel?: string
}
const SheetContent = (props: SheetContentProps) => {
  const others = omit(
    props,
    "children",
    "side",
    "showCloseButton",
    "closeLabel",
    "render",
    "data-slot"
  )
  const renderContent: SheetContentProps["render"] = (part, state) => {
    const attributes = merge(part, () => ({
      "data-slot": props["data-slot"] ?? "sheet-content"
    }))
    return props.render ? (
      props.render(attributes, state)
    ) : (
      <div {...attributes} />
    )
  }
  return (
    <>
      <SheetOverlay />
      <SdkDialogContent
        data-side={props.side ?? "right"}
        {...others}
        class={cn("fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg duration-[var(--motion-slow)] ease-[var(--motion-ease-sheet)] data-ending-style:animate-out data-ending-style:fade-out-0 data-[side=bottom]:data-ending-style:slide-out-to-bottom-full data-[side=left]:data-ending-style:slide-out-to-left-full data-[side=right]:data-ending-style:slide-out-to-right-full data-[side=top]:data-ending-style:slide-out-to-top-full data-open:animate-in data-open:fade-in-0 data-[side=bottom]:data-open:slide-in-from-bottom-full data-[side=left]:data-open:slide-in-from-left-full data-[side=right]:data-open:slide-in-from-right-full data-[side=top]:data-open:slide-in-from-top-full data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:max-h-[calc(100dvh-2rem)] data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:max-h-[calc(100dvh-2rem)] data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm", props.class)}
        render={renderContent}
      >
        {props.children}
        <Show when={props.showCloseButton !== false}>
          <SdkDialogClose
            render={(partProps) => (
              <Button
                {...partProps}
                variant="ghost"
                size="icon-sm"
                class="absolute top-4 right-4 max-md:size-10"
              />
            )}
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
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
            <span class="sr-only">{props.closeLabel ?? t("common.close")}</span>
          </SdkDialogClose>
        </Show>
      </SdkDialogContent>
    </>
  )
}
type SheetHeaderProps = ComponentProps<"div">
const SheetHeader = (props: SheetHeaderProps) => (
  <div
    data-slot="sheet-header"
    {...props}
    class={cn("gap-1.5 p-4 flex flex-col", props.class)}
  />
)
type SheetFooterProps = ComponentProps<"div">
const SheetFooter = (props: SheetFooterProps) => (
  <div
    data-slot="sheet-footer"
    {...props}
    class={cn("gap-2 p-4 mt-auto flex flex-col", props.class)}
  />
)
type SheetTitleProps = Omit<ComponentProps<typeof SdkDialogTitle>, "class"> & {
  class?: string
}
const SheetTitle = (props: SheetTitleProps) => (
  <SdkDialogTitle {...props} class={cn("font-medium text-foreground", props.class)} />
)
type SheetDescriptionProps = Omit<
  ComponentProps<typeof SdkDialogDescription>,
  "class"
> & {
  class?: string
}
const SheetDescription = (props: SheetDescriptionProps) => (
  <SdkDialogDescription
    {...props}
    class={cn("text-sm text-muted-foreground", props.class)}
  />
)
/**
 * The Desk's sheet convenience layer on top of the Solid UI primitives.
 *
 * A sheet is the SDK dialog anchored to an edge; the Desk's screens describe it
 * with `open`/`title`/`footer`/`onClose`. Focus, Escape, the backdrop and the
 * slide transition stay in Solid UI.
 */
export type AppSheetSide = "right" | "left" | "bottom"

export interface AppSheetProps {
  open: boolean
  title: string
  onClose: () => void
  children?: JSX.Element
  footer?: JSX.Element
  description?: string
  side?: AppSheetSide
  class?: string
  showCloseButton?: boolean
  closeLabel?: string
  /**
   * Dock the panel in the page flow instead of opening a modal sheet: no
   * backdrop, no close button and no focus trap, so the board beside it stays
   * clickable (the dashboard inspector).
   */
  inline?: boolean
}

function AppSheet(props: AppSheetProps) {
  const body = () => (
    <>
      <Show
        when={!props.inline}
        fallback={
          <div class="flex flex-col gap-1.5 p-4">
            <h2 class="font-medium text-foreground">{props.title}</h2>
            <Show when={props.description}>
              <p class="text-sm text-muted-foreground">{props.description}</p>
            </Show>
          </div>
        }
      >
        <SheetHeader>
          <SheetTitle>{props.title}</SheetTitle>
          <Show when={props.description}>
            <SheetDescription>{props.description}</SheetDescription>
          </Show>
        </SheetHeader>
      </Show>
      <div class="flex-1 overflow-y-auto px-4">{props.children}</div>
      <Show when={props.footer}>
        <SheetFooter>{props.footer}</SheetFooter>
      </Show>
    </>
  )
  if (props.inline) {
    return (
      <aside
        class={cn(
          "flex h-full w-full flex-col border-l border-border bg-popover text-sm text-popover-foreground",
          props.class,
        )}
      >
        {body()}
      </aside>
    )
  }
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open) props.onClose()
      }}
    >
      <SheetContent
        side={props.side ?? "right"}
        class={props.class}
        showCloseButton={props.showCloseButton}
        closeLabel={props.closeLabel ?? t("common.close")}
      >
        {body()}
      </SheetContent>
    </Sheet>
  )
}

export {
  Sheet,
  AppSheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger
}

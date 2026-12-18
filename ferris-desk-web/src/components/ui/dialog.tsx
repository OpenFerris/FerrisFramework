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
import { omit, Show, type Component } from "solid-js"

import { cn } from "@/lib/utils"
import { t } from "@/app/text"
import { Button } from "@/components/ui/button"
type DialogProps = ComponentProps<typeof SdkDialog>
const Dialog: Component<DialogProps> = (props) => <SdkDialog {...props} />
type DialogTriggerProps = Omit<
  ComponentProps<typeof SdkDialogTrigger>,
  "class"
> & {
  class?: string
}
const DialogTrigger = (props: DialogTriggerProps) => (
  <SdkDialogTrigger {...props} />
)
type DialogCloseProps = Omit<ComponentProps<typeof SdkDialogClose>, "class"> & {
  class?: string
}
const DialogClose = (props: DialogCloseProps) => <SdkDialogClose {...props} />
type DialogOverlayProps = Omit<
  ComponentProps<typeof SdkDialogBackdrop>,
  "class"
> & {
  class?: string
}
const DialogOverlay = (props: DialogOverlayProps) => (
  <SdkDialogBackdrop
    {...props}
    class={cn("bg-black/10 duration-[var(--motion-slow)] ease-[var(--motion-ease-out)] data-ending-style:animate-out data-ending-style:fade-out-0 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 fixed inset-0 isolate z-50", props.class)}
  />
)
type DialogContentProps = (Omit<
  ComponentProps<typeof SdkDialogContent>,
  "class"
> & {
  class?: string
}) & {
  showCloseButton?: boolean
  /** Accessible name of the corner close button. */
  closeLabel?: string
}
const DialogContent = (props: DialogContentProps) => {
  const others = omit(props, "children", "showCloseButton")
  return (
    <>
      <DialogOverlay />
      <SdkDialogContent
        {...others}
        class={cn(
          "grid max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] gap-6 overflow-y-auto overscroll-contain rounded-xl bg-popover p-6 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-[var(--motion-slow)] ease-[var(--motion-ease-out)] data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 sm:max-w-md data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 fixed top-1/2 left-1/2 z-50 w-full -translate-x-1/2 -translate-y-1/2 outline-none",
          props.class
        )}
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
type DialogHeaderProps = ComponentProps<"div">
const DialogHeader = (props: DialogHeaderProps) => (
  <div
    data-slot="dialog-header"
    {...props}
    class={cn("gap-2 flex flex-col", props.class)}
  />
)
type DialogFooterProps = (Omit<ComponentProps<"div">, "class"> & {
  class?: string
}) & {
  showCloseButton?: boolean
}
const DialogFooter = (props: DialogFooterProps) => {
  const others = omit(props, "children", "showCloseButton")
  return (
    <div
      data-slot="dialog-footer"
      {...others}
      class={cn(
        "gap-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        props.class
      )}
    >
      {props.children}
      <Show when={props.showCloseButton}>
        <SdkDialogClose
          render={(partProps) => <Button {...partProps} variant="outline" />}
        >
          Close
        </SdkDialogClose>
      </Show>
    </div>
  )
}
type DialogTitleProps = Omit<ComponentProps<typeof SdkDialogTitle>, "class"> & {
  class?: string
}
const DialogTitle = (props: DialogTitleProps) => (
  <SdkDialogTitle {...props} class={cn("leading-none font-medium", props.class)} />
)
type DialogDescriptionProps = Omit<
  ComponentProps<typeof SdkDialogDescription>,
  "class"
> & {
  class?: string
}
const DialogDescription = (props: DialogDescriptionProps) => (
  <SdkDialogDescription
    {...props}
    class={cn("text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground", props.class)}
  />
)
/**
 * The Desk's dialog convenience layer on top of the Solid UI primitives.
 *
 * The SDK models a dialog as a root plus parts; the Desk's call sites describe
 * one with `open`/`title`/`footer`/`onClose`, which is the API every screen
 * already uses. This is a reusable extension, not a second dialog engine:
 * focus trapping, Escape, the backdrop and the animation are Solid UI's.
 */
export interface AppDialogProps {
  open: boolean
  title: string
  onClose: () => void
  children?: JSX.Element
  footer?: JSX.Element
  description?: string
  class?: string
  showCloseButton?: boolean
  closeLabel?: string
}

function AppDialog(props: AppDialogProps) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open) props.onClose()
      }}
    >
      <DialogContent
        class={props.class}
        showCloseButton={props.showCloseButton}
        closeLabel={props.closeLabel ?? t("common.close")}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <Show when={props.description}>
            <DialogDescription>{props.description}</DialogDescription>
          </Show>
        </DialogHeader>
        {props.children}
        <Show when={props.footer}>
          <DialogFooter>{props.footer}</DialogFooter>
        </Show>
      </DialogContent>
    </Dialog>
  )
}

export {
  Dialog,
  AppDialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
  type DialogCloseProps,
  type DialogContentProps,
  type DialogDescriptionProps,
  type DialogFooterProps,
  type DialogHeaderProps,
  type DialogOverlayProps,
  type DialogProps,
  type DialogTitleProps,
  type DialogTriggerProps
}

/**
 * A full-screen view on the phone.
 *
 * The account and the workspace "More" screen are not sheets: they own the
 * viewport, with a back button, a title and an optional action cluster, like a
 * native screen. Solid UI's dialog still provides focus trapping, Escape and
 * the route's scroll lock, so this is a presentation of the dialog, not a
 * second overlay engine.
 */

import type { JSX } from "@solidjs/web";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";

import { Icon } from "./icons";
import { swipeDismiss } from "./swipe-dismiss";
import { st } from "./text";

export interface MobileScreenProps {
  open: boolean;
  title: string;
  onClose: () => void;
  actions?: JSX.Element;
  children: JSX.Element;
}

export function MobileScreen(props: MobileScreenProps): JSX.Element {
  const swipe = swipeDismiss(() => props.onClose());
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open) {
          props.onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        class="ferris-mobile-screen fixed inset-0! left-0! top-0! z-50 flex! h-dvh! max-h-none! w-screen! max-w-none! translate-x-0! translate-y-0! flex-col gap-0! overflow-hidden! rounded-none! border-0! bg-background! p-0! sm:max-w-none!"
      >
        <div class="flex min-h-0 flex-1 flex-col" {...swipe}>
        <header class="flex min-h-14 shrink-0 items-center gap-2 border-b border-border px-2 pt-[var(--app-safe-top)]">
          <Button
            variant="ghost"
            size="icon-sm"
            class="size-10"
            aria-label={st("common.back")}
            title={st("common.back")}
            onClick={props.onClose}
          >
            <Icon name="chevron-left" class="size-[1.125rem]" />
          </Button>
          <DialogTitle class="min-w-0 flex-1 truncate text-base font-semibold">
            {props.title}
          </DialogTitle>
          {props.actions}
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom,0px)]">
          {props.children}
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

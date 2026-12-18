/**
 * The toast adapter: `Effect::Notify` and the pages' own status messages.
 */

import type { Level } from "@bindings/Level";

import { toast } from "@/components/ui/toast";

/**
 * Queue a toast in the Solid UI toaster.
 *
 * `App` renders the Solid UI `Toaster`; the shared store means every surface
 * (form, list, dashboard, shell) shows the same toast with the same lifecycle.
 * Errors have no timer, so they stay until the reader closes them: the toaster
 * always paints a close button (`common.close`), which is what makes that
 * possible for a keyboard or screen-reader user.
 */
export function pushToast(level: Level, text: string): void {
  const duration = level === "error" ? Infinity : 6000;
  if (level === "error") {
    toast.error(text, { duration });
  } else if (level === "success") {
    toast.success(text, { duration });
  } else if (level === "warning") {
    toast.warning(text, { duration });
  } else {
    toast.info(text, { duration });
  }
}

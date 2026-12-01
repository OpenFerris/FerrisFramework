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
 * Errors stay until the user closes them, as the Desk's did.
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

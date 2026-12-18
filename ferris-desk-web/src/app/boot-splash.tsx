/**
 * The boot splash: the app mark pulsing in the centre of an otherwise empty
 * surface, then fading out when the session, the workspace catalogue and the
 * account preferences are ready.
 *
 * It covers the whole viewport, so the rail's skeleton never paints first (the
 * "loading sidebar" the browser used to reveal during the initial fetch).
 */

import { Portal } from "@solidjs/web";

import { st } from "./text";

export function BootSplash(props: { closing: boolean }) {
  return (
    <Portal>
      <div
        class={["ferris-boot", { "ferris-boot--closing": props.closing }]}
      role="status"
      aria-live="polite"
    >
      <img
        src="/icons/icon-192.png"
        alt=""
        width="72"
        height="72"
        class="ferris-boot__logo"
        decoding="async"
      />
        <span class="sr-only">{st("common.loading")}</span>
      </div>
    </Portal>
  );
}

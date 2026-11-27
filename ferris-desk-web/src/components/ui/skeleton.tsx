/**
 * Skeleton — a pulsing placeholder for content that is still loading, the
 * Solid twin of `ferris_web_ui::components::ui::skeleton`.
 *
 * Decorative by contract: `aria-hidden` keeps screen readers from announcing a
 * shape that carries no information, while the surrounding card owns the
 * `aria-busy`/status message. The colour is the `--muted` token, as in Rust.
 */

import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";

import type { JSX } from "@solidjs/web";

export interface SkeletonProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function Skeleton(props: SkeletonProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <div
      {...rest}
      aria-hidden="true"
      class={clsx("ferris-skeleton animate-pulse rounded-md bg-muted", local.class)}
    />
  );
}

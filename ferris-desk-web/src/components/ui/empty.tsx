/**
 * Empty state — the Solid twin of `ferris_web_ui::components::ui::empty`.
 *
 * The same parts and metrics as the Rust block (dashed border, centred column,
 * a media slot, title/description and an action row). A view uses it for both
 * "no documents" and "nothing matched"; the caller owns the wording (i18n
 * keys), this file owns only the surface.
 */

import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";

import type { JSX } from "@solidjs/web";

export interface EmptyProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function Empty(props: EmptyProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <div
      {...rest}
      class={clsx(
        "ferris-empty flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed p-8 text-center",
        local.class,
      )}
    />
  );
}

export interface EmptyHeaderProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function EmptyHeader(props: EmptyHeaderProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return <div {...rest} class={clsx("flex flex-col items-center gap-2", local.class)} />;
}

export interface EmptyMediaProps extends JSX.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "icon";
}

export function EmptyMedia(props: EmptyMediaProps) {
  const [local, rest] = splitProps(props, ["class", "variant", "children"]);
  const icon = () => local.variant === "icon";
  return (
    <div
      {...rest}
      data-variant={icon() ? "Icon" : "Default"}
      class={clsx(
        "ferris-empty__media mb-2 flex shrink-0 items-center justify-center",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
        icon() &&
          "size-10 rounded-lg bg-muted text-foreground [&_svg:not([class*='size-'])]:size-6",
        local.class,
      )}
    >
      {local.children}
    </div>
  );
}

export interface EmptyTitleProps extends JSX.HTMLAttributes<HTMLHeadingElement> {}

export function EmptyTitle(props: EmptyTitleProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <h3
      {...rest}
      class={clsx("ferris-empty__title text-lg leading-none font-semibold", local.class)}
    />
  );
}

export interface EmptyDescriptionProps extends JSX.HTMLAttributes<HTMLParagraphElement> {}

export function EmptyDescription(props: EmptyDescriptionProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <p {...rest} class={clsx("ferris-empty__description text-sm text-muted-foreground", local.class)} />
  );
}

export interface EmptyContentProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function EmptyContent(props: EmptyContentProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <div {...rest} class={clsx("flex items-center justify-center gap-2", local.class)} />
  );
}

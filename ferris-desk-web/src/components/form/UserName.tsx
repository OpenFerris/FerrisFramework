
/**
 * A user id drawn as the person's name, with the id kept as the tooltip.
 *
 * Every provenance row, assignee and comment author is an id on the wire. The
 * label is blank until the (cached) lookup answers — printing the id first
 * would flash a UUID exactly where the name belongs — and falls back to the id
 * when the user no longer exists, like `users::display` in the reference,
 * instead of leaving the row blank.
 */

import { createTrackedEffect, createSignal, onCleanup, Show, createEffect } from "solid-js";

import { cachedUserLabel, loadUser } from "@/lib/users";

export interface UserNameProps {
  id: string;
  class?: string;
}

export function UserName(props: UserNameProps) {
  const [label, setLabel] = createSignal<string | null>(null);

  createEffect(
    () => props.id,
    (rawId) => {
      const id = rawId.trim();
    setLabel(null);
    if (id === "") {
      return;
    }
    const cached = cachedUserLabel(id);
    if (cached !== undefined) {
      setLabel(cached);
      return;
    }
    let live = true;
    void loadUser(id).then((profile) => {
      if (live) {
        // A deleted/renamed account leaves a readable row; the id stays in the
        // tooltip instead of becoming a UUID in the UI.
        // No readable profile (a worker without `User.read`): keep the id the
        // version/comment row carries instead of replacing it with a vague
        // "Unknown user". The id is also the tooltip.
        setLabel(profile !== null ? profile.label : id);
      }
    });
      return () => {
        live = false;
      };
    },
  );

  return (
    <Show when={label()}>
      {(text) => (
        <span class={props.class ?? "font-medium text-foreground"} title={props.id}>
          {text()}
        </span>
      )}
    </Show>
  );
}

export interface UserAvatarProps {
  id: string;
  class?: string;
}

/**
 * The initials of a user id, for the comment thread.
 *
 * Decorative (`aria-hidden`): the same row prints the resolved name through
 * `UserName`, so announcing the initials twice would only add noise.
 */
export function UserAvatar(props: UserAvatarProps) {
  const [label, setLabel] = createSignal<string | null>(null);

  createEffect(
    () => props.id,
    (rawId) => {
      const id = rawId.trim();
    setLabel(null);
    if (id === "") {
      return;
    }
    const cached = cachedUserLabel(id);
    if (cached !== undefined) {
      setLabel(cached);
      return;
    }
    let live = true;
    void loadUser(id).then((profile) => {
      if (live) {
        setLabel(profile !== null ? profile.label : id);
      }
    });
      return () => {
        live = false;
      };
    },
  );

  return (
    <span
      class={
        props.class ??
        "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground select-none"
      }
      aria-hidden="true"
    >
      {initials(label() ?? props.id)}
    </span>
  );
}

/** The Desk's initials rule (`users::initials`): at most two parts, uppercased. */
export function initials(label: string): string {
  const stem = label.split("@")[0] ?? label;
  let out = "";
  for (const part of stem.split(/[._\- ]/)) {
    const first = part.charAt(0);
    if (first !== "") {
      out += first.toUpperCase();
    }
    if (out.length >= 2) {
      break;
    }
  }
  return out === "" ? "?" : out;
}

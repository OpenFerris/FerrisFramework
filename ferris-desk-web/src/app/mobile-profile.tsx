/**
 * The phone's account screen: identity plus the real actions the user menu
 * offers on the desktop (profile, preferences, theme, security, help and sign
 * out). It is a full-screen view, not a dropdown, so the account is reachable
 * from the top bar without a sheet.
 */

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useViewTransitionNavigate } from "./view-transition";

import { useSession } from "./session";
import { safeHref, userFormRoute, type Workspace } from "@/lib/modules";
import { Icon } from "./icons";
import { MobileScreen } from "./mobile-screen";
import { st } from "./text";

export interface MobileProfileProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  onOpenTheme: () => void;
}

export function MobileProfile(props: MobileProfileProps): JSX.Element {
  const session = useSession();
  const navigate = useViewTransitionNavigate();
  const user = () => session.user();

  const displayName = (): string => {
    const current = user();
    if (current === null) {
      return "";
    }
    return current.full_name.trim() !== "" ? current.full_name : current.email;
  };

  const initials = (): string => {
    const parts = displayName().trim().split(/\s+/).filter((part) => part !== "");
    const letters = parts.slice(0, 2).map((part) => part.slice(0, 1).toUpperCase());
    return letters.join("") || "U";
  };

  const help = (): string | null => safeHref(session.site().help_link);

  const go = (href: string): void => {
    props.onClose();
    void navigate(href);
  };

  const theme = (): void => {
    props.onClose();
    props.onOpenTheme();
  };

  const signOut = (): void => {
    props.onClose();
    void session.signOut();
  };

  return (
    <MobileScreen open={props.open} title={st("desk.profile.title")} onClose={props.onClose}>
      <Show when={user()}>
        {(current) => (
          <>
            <div class="flex items-center gap-4 border-b border-border px-5 py-6">
              <span
                class="flex size-16 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xl font-semibold text-primary"
                aria-hidden="true"
              >
                {initials()}
              </span>
              <div class="min-w-0">
                <p class="truncate text-lg font-semibold text-foreground">{displayName()}</p>
                <p class="truncate text-sm text-muted-foreground">{current().email}</p>
                <Show when={current().roles.length > 0}>
                  <p class="truncate text-xs text-muted-foreground">
                    {current().roles.join(" · ")}
                  </p>
                </Show>
              </div>
            </div>

            <nav class="flex flex-col py-2" aria-label={st("desk.profile.title")}>
              <ProfileRow
                icon="user"
                label={st("desk.user_menu.profile")}
                onClick={() => go(userFormRoute(props.workspaces, current()))}
              />
              <ProfileRow
                icon="settings"
                label={st("desk.profile.preferences")}
                onClick={() => go("/settings")}
              />
              <ProfileRow icon="palette" label={st("desk.theme.change")} onClick={theme} />
              <ProfileRow
                icon="lock"
                label={st("desk.profile.security")}
                onClick={() => go("/settings/security")}
              />
              <Show when={help() !== null}>
                <ProfileRow
                  icon="book"
                  label={st("desk.header.help")}
                  external
                  onClick={() => {
                    const href = help();
                    if (href !== null) {
                      window.open(href, "_blank", "noopener,noreferrer");
                    }
                  }}
                />
              </Show>
            </nav>

            <div class="mt-2 border-t border-border py-2">
              <ProfileRow
                icon="logout"
                label={st("nav.logout")}
                danger
                onClick={signOut}
              />
            </div>
          </>
        )}
      </Show>
    </MobileScreen>
  );
}

function ProfileRow(props: {
  icon: string;
  label: string;
  danger?: boolean;
  external?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={[
        "flex min-h-12 w-full items-center gap-3 px-5 py-3 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        props.danger
          ? "text-destructive hover:bg-destructive/10"
          : "text-foreground hover:bg-accent",
      ]}
      onClick={props.onClick}
    >
      <Icon name={props.icon} class="size-5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 flex-1 truncate">{props.label}</span>
      <Show when={props.external}>
        <Icon name="external" class="size-4 shrink-0 text-muted-foreground" />
      </Show>
      <Show when={!props.external && props.danger !== true}>
        <Icon name="chevron-right" class="size-4 shrink-0 text-muted-foreground" />
      </Show>
    </button>
  );
}

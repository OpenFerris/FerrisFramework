/**
 * Wire shapes of the Desk feeds, mirrored from the Core contract.
 *
 * Every interface below is a field-for-field copy of a `#[derive(Serialize,
 * Deserialize)]` struct in `FerrisCore/ferris-schema/src/contract/`:
 *
 *   - `desk.rs`   -> DeskModule, DeskSidebarEntry, DeskLayout, DeskIcon,
 *                    Notification, NotificationFeed, NotificationSettings,
 *                    DeskEvent, EventFeed, DeskSearchHit
 *   - `identity.rs` -> WebUser
 *   - `site.rs`   -> SiteSettings
 *   - `theme.rs`  -> ThemeSpec
 *
 * They live here, and not in `bindings/`, because ts-rs does not export those
 * contract structs yet (M1). Regenerating the bindings is a Rust change; until
 * it lands this file is the single hand-written mirror, read only through the
 * `parse*` helpers below so a malformed payload becomes an empty/default feed
 * instead of a crash. When the generated files appear, delete this module and
 * import from `@bindings/*` — the shapes are deliberately identical.
 */

export interface WebUser {
  id: string;
  email: string;
  full_name: string;
  username: string | null;
  roles: string[];
  user_type: string;
  /** Chosen locale; `null`/missing follows `Accept-Language`. */
  language?: string | null;
}

/** The unauthenticated placeholder, same shape `WebUser::guest()` sends. */
export const GUEST_USER: WebUser = {
  id: "guest",
  email: "",
  full_name: "Guest",
  username: "Guest",
  roles: ["Guest"],
  user_type: "guest",
  language: null,
};

export function isGuest(user: WebUser | null | undefined): boolean {
  return user === null || user === undefined || user.user_type === "guest";
}

export interface DeskSidebarEntry {
  kind: string;
  name?: string | null;
  label: string;
  doctype?: string | null;
  icon?: string | null;
  route?: string | null;
  href?: string | null;
  open_in_new_tab?: boolean;
  /** Nested links of a group; the API names the key `items`. */
  items?: DeskSidebarEntry[];
}

export interface DeskModule {
  name: string;
  label?: string;
  module?: string;
  icon?: string | null;
  items?: DeskSidebarEntry[];
}

export interface DeskIcon {
  id: string;
  kind: string;
  label?: string;
  icon?: string | null;
  color?: string | null;
  items?: DeskIcon[];
  hidden?: boolean;
}

export interface DeskLayout {
  icons?: DeskIcon[];
  workspaces?: DeskModule[];
}

export interface Notification {
  id: string;
  title: string;
  description: string;
  route: string;
  created_at: string;
  /** Serialized as `"read"` on the wire (`Notification.is_read`). */
  read: boolean;
}

export interface NotificationFeed {
  items: Notification[];
  unread: number;
}

export interface NotificationSettings {
  desktop: boolean;
  notify_on_login: boolean;
}

/**
 * One upcoming event (`DeskEvent` in `contract/desk.rs`), served by
 * `GET /api/events`. There is no `kind` or `route` on the wire: an event is a
 * calendar row, not a notification with a destination.
 */
export interface DeskEvent {
  id: string;
  title: string;
  starts_on: string;
  ends_on: string;
  location: string;
  description: string;
}

export interface EventFeed {
  items: DeskEvent[];
}

export interface DeskSearchHit {
  doctype: string;
  name: string;
  title: string;
  module: string;
  route: string;
}

export interface SiteSettings {
  title_prefix: string;
  home_page: string;
  announcement: string;
  help_link: string;
  logo: string;
  language: string;
}

export interface ThemeSpec {
  id: string;
  label?: string;
  dark?: boolean;
  /** Ordered `--name`, value pairs; applied on `:root`. */
  vars?: Array<[string, string]>;
}

export const EMPTY_FEED: NotificationFeed = { items: [], unread: 0 };

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  desktop: true,
  notify_on_login: true,
};

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  title_prefix: "",
  home_page: "",
  announcement: "",
  help_link: "",
  logo: "",
  language: "",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** A session body, or `null` when it is not the contract's shape. */
export function parseWebUser(value: unknown): WebUser | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = text(value.id);
  const email = text(value.email);
  if (id === "" && email === "") {
    return null;
  }
  return {
    id,
    email,
    full_name: text(value.full_name, email),
    username: optionalText(value.username),
    roles: Array.isArray(value.roles)
      ? value.roles.filter((role): role is string => typeof role === "string")
      : [],
    user_type: text(value.user_type, "system_user"),
    language: optionalText(value.language),
  };
}

function parseEntry(value: unknown): DeskSidebarEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const label = text(value.label);
  const kind = text(value.kind, "route");
  if (label === "" && text(value.route) === "" && text(value.href) === "") {
    return null;
  }
  const children = Array.isArray(value.items)
    ? value.items
        .map(parseEntry)
        .filter((entry): entry is DeskSidebarEntry => entry !== null)
    : [];
  return {
    kind,
    name: optionalText(value.name),
    label,
    doctype: optionalText(value.doctype),
    icon: optionalText(value.icon),
    route: optionalText(value.route),
    href: optionalText(value.href),
    open_in_new_tab: bool(value.open_in_new_tab, false),
    items: children,
  };
}

function parseModule(value: unknown): DeskModule | null {
  if (!isRecord(value)) {
    return null;
  }
  const name = text(value.name);
  if (name === "") {
    return null;
  }
  const items = Array.isArray(value.items)
    ? value.items
        .map(parseEntry)
        .filter((entry): entry is DeskSidebarEntry => entry !== null)
    : [];
  return {
    name,
    label: text(value.label),
    module: text(value.module, name),
    icon: optionalText(value.icon),
    items,
  };
}

export function parseDeskLayout(value: unknown): DeskLayout {
  if (!isRecord(value)) {
    return { icons: [], workspaces: [] };
  }
  const icons = Array.isArray(value.icons)
    ? value.icons.filter((icon): icon is DeskIcon => {
        return isRecord(icon) && typeof icon.id === "string" && typeof icon.kind === "string";
      })
    : [];
  const workspaces = Array.isArray(value.workspaces)
    ? value.workspaces
        .map(parseModule)
        .filter((module): module is DeskModule => module !== null)
    : [];
  return { icons, workspaces };
}

function parseNotification(value: unknown): Notification | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = text(value.id);
  if (id === "") {
    return null;
  }
  return {
    id,
    title: text(value.title),
    description: text(value.description),
    route: text(value.route),
    created_at: text(value.created_at),
    read: bool(value.read, false),
  };
}

export function parseNotificationFeed(value: unknown): NotificationFeed {
  if (!isRecord(value)) {
    return { items: [], unread: 0 };
  }
  const items = Array.isArray(value.items)
    ? value.items
        .map(parseNotification)
        .filter((item): item is Notification => item !== null)
    : [];
  return { items, unread: Math.max(0, Math.trunc(number(value.unread))) };
}

export function parseNotificationSettings(value: unknown): NotificationSettings {
  if (!isRecord(value)) {
    return { ...DEFAULT_NOTIFICATION_SETTINGS };
  }
  return {
    desktop: bool(value.desktop, true),
    notify_on_login: bool(value.notify_on_login, true),
  };
}

function parseEvent(value: unknown): DeskEvent | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = text(value.id);
  if (id === "") {
    return null;
  }
  return {
    id,
    title: text(value.title),
    starts_on: text(value.starts_on),
    ends_on: text(value.ends_on),
    location: text(value.location),
    description: text(value.description),
  };
}

/** `GET /api/events`: the `items` array, or none when the body is not a feed. */
export function parseEventFeed(value: unknown): EventFeed {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return { items: [] };
  }
  return {
    items: value.items
      .map(parseEvent)
      .filter((item): item is DeskEvent => item !== null),
  };
}

export function parseSearchHits(value: unknown): DeskSearchHit[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const hits: DeskSearchHit[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const doctype = text(entry.doctype);
    const name = text(entry.name);
    if (doctype === "" || name === "") {
      continue;
    }
    hits.push({
      doctype,
      name,
      title: text(entry.title),
      module: text(entry.module),
      route: text(entry.route),
    });
  }
  return hits;
}

export function parseSiteSettings(value: unknown): SiteSettings {
  if (!isRecord(value)) {
    return { ...DEFAULT_SITE_SETTINGS };
  }
  return {
    title_prefix: text(value.title_prefix),
    home_page: text(value.home_page),
    announcement: text(value.announcement),
    help_link: text(value.help_link),
    logo: text(value.logo),
    language: text(value.language),
  };
}

export function parseThemes(value: unknown): ThemeSpec[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const themes: ThemeSpec[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "") {
      continue;
    }
    const vars: Array<[string, string]> = [];
    if (Array.isArray(entry.vars)) {
      for (const pair of entry.vars) {
        if (
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === "string" &&
          typeof pair[1] === "string"
        ) {
          vars.push([pair[0], pair[1]]);
        }
      }
    }
    themes.push({
      id: entry.id,
      label: text(entry.label),
      dark: bool(entry.dark, entry.id === "dark"),
      vars,
    });
  }
  return themes;
}

export function parseOauthProviders(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.providers)) {
    return [];
  }
  return value.providers.filter(
    (provider): provider is string => typeof provider === "string" && provider.trim() !== "",
  );
}

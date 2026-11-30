/**
 * Wire shapes of the Desk feeds, mirrored from the Core contract.
 *
 * Every interface below is a field-for-field copy of a `#[derive(Serialize,
 * Deserialize)]` struct in `FerrisCore/ferris-schema/src/contract/`:
 *
 *   - `desk.rs`   -> DeskModule, DeskSidebarEntry, WorkspaceBlock,
 *                    WorkspaceBlocks, DeskLayout, DeskIcon, Notification,
 *                    NotificationFeed, NotificationSettings, DeskEvent,
 *                    EventFeed, DeskSearchHit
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

/**
 * One child-table row of a workspace page (`WorkspaceBlock` in
 * `contract/desk.rs`).
 *
 * The six child tables overlap and the Desk paints one card from one row, so
 * the wire shape is flat. `type` is the table's `type` column; the API emits it
 * under that name and accepts `kind` on the way in, which this mirror keeps as
 * an alias when reading a body that was written in process.
 */
export interface WorkspaceBlock {
  idx: number;
  /** The row's `type` column (`Link`, `Card Break`, `DocType`, `URL`, …). */
  type: string;
  label: string;
  icon: string | null;
  link_type: string | null;
  link_to: string | null;
  url: string | null;
  document_type: string | null;
  /** `quick_list_filter`, kept as the stored JSON string. */
  filter: string | null;
  stats_filter: string | null;
  color: string | null;
  format: string | null;
  doc_view: string | null;
  chart_name: string | null;
  number_card_name: string | null;
  custom_block_name: string | null;
  description: string | null;
  hidden: boolean;
}

/** The six block lists of a workspace page, each in `idx` order. */
export interface WorkspaceBlocks {
  links: WorkspaceBlock[];
  shortcuts: WorkspaceBlock[];
  charts: WorkspaceBlock[];
  number_cards: WorkspaceBlock[];
  quick_lists: WorkspaceBlock[];
  custom_blocks: WorkspaceBlock[];
}

export interface DeskModule {
  name: string;
  label?: string;
  module?: string;
  icon?: string | null;
  items?: DeskSidebarEntry[];
  /**
   * Flags and blocks past `items` are additive (`contract/desk.rs`): a
   * `/api/modules` response from before the workspace page shipped carries
   * none of them, and a page read answers all of them.
   */
  standard?: boolean;
  public?: boolean;
  for_user?: string | null;
  sequence_id?: number;
  hidden?: boolean;
  /** `Workspace.type`: `Workspace`, `Link` or `URL`. */
  kind?: string;
  parent_page?: string | null;
  roles?: string[];
  blocks?: WorkspaceBlocks;
}

/** Whether a module carries any block a workspace page can paint. */
export function hasWorkspaceBlocks(blocks: WorkspaceBlocks | undefined): boolean {
  if (blocks === undefined) {
    return false;
  }
  return (
    blocks.links.length > 0 ||
    blocks.shortcuts.length > 0 ||
    blocks.charts.length > 0 ||
    blocks.number_cards.length > 0 ||
    blocks.quick_lists.length > 0 ||
    blocks.custom_blocks.length > 0
  );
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

/** The buckets the global palette groups a hit under. */
export type DeskSearchKind = "document" | "page" | "report" | "command";

export interface DeskSearchHit {
  /** The hit's bucket; a server that predates `kind` infers it from `doctype`. */
  kind: DeskSearchKind;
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

function parseBlock(value: unknown): WorkspaceBlock | null {
  if (!isRecord(value)) {
    return null;
  }
  const type = text(value.type, text(value.kind));
  const label = text(value.label);
  const target =
    optionalText(value.link_to) ??
    optionalText(value.url) ??
    optionalText(value.document_type) ??
    optionalText(value.chart_name) ??
    optionalText(value.number_card_name) ??
    optionalText(value.custom_block_name);
  if (type === "" && label === "" && (target === null || target.trim() === "")) {
    return null;
  }
  return {
    idx: Math.trunc(number(value.idx)),
    type,
    label,
    icon: optionalText(value.icon),
    link_type: optionalText(value.link_type),
    link_to: optionalText(value.link_to),
    url: optionalText(value.url),
    document_type: optionalText(value.document_type),
    filter: optionalText(value.filter),
    stats_filter: optionalText(value.stats_filter),
    color: optionalText(value.color),
    format: optionalText(value.format),
    doc_view: optionalText(value.doc_view),
    chart_name: optionalText(value.chart_name),
    number_card_name: optionalText(value.number_card_name),
    custom_block_name: optionalText(value.custom_block_name),
    description: optionalText(value.description),
    hidden: bool(value.hidden, false),
  };
}

function parseBlockList(value: unknown): WorkspaceBlock[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(parseBlock)
    .filter((block): block is WorkspaceBlock => block !== null);
}

/**
 * A page's block tables. A pre-page body has no `blocks` key at all, which is
 * an empty page, not an error.
 */
export function parseWorkspaceBlocks(value: unknown): WorkspaceBlocks {
  if (!isRecord(value)) {
    return {
      links: [],
      shortcuts: [],
      charts: [],
      number_cards: [],
      quick_lists: [],
      custom_blocks: [],
    };
  }
  return {
    links: parseBlockList(value.links),
    shortcuts: parseBlockList(value.shortcuts),
    charts: parseBlockList(value.charts),
    number_cards: parseBlockList(value.number_cards),
    quick_lists: parseBlockList(value.quick_lists),
    custom_blocks: parseBlockList(value.custom_blocks),
  };
}

/** One workspace module (the `/api/modules` entry or one page), or `null`. */
export function parseDeskModule(value: unknown): DeskModule | null {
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
  const roles = Array.isArray(value.roles)
    ? value.roles.filter((role): role is string => typeof role === "string")
    : [];
  return {
    name,
    label: text(value.label),
    module: text(value.module, name),
    icon: optionalText(value.icon),
    items,
    standard: bool(value.standard, false),
    public: bool(value.public, false),
    for_user: optionalText(value.for_user),
    sequence_id: Math.trunc(number(value.sequence_id)),
    hidden: bool(value.hidden, false),
    kind: text(value.kind),
    parent_page: optionalText(value.parent_page),
    roles,
    blocks: parseWorkspaceBlocks(value.blocks),
  };
}

/** `GET /api/workspaces`: every page the caller may see, hidden ones included. */
export function parseWorkspacePages(value: unknown): DeskModule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(parseDeskModule)
    .filter((module): module is DeskModule => module !== null);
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
        .map(parseDeskModule)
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

/** The bucket for a hit: the server's `kind`, or the one its doctype implies. */
export function searchKind(doctype: string, value?: unknown): DeskSearchKind {
  if (value === "page" || value === "report" || value === "command" || value === "document") {
    return value;
  }
  if (doctype === "Page" || doctype === "Web Page") {
    return "page";
  }
  if (doctype === "Report") {
    return "report";
  }
  return "document";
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
      kind: searchKind(doctype, entry.kind),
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

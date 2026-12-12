
/**
 * The shell's top-bar action registry.
 *
 * The Desk has exactly one bar per route: the form publishes its status, primary
 * action and "⋯" menu into the shell bar instead of drawing a second card inside
 * the page (`ferris-web/src/components/views/form/topbar/*`); a list or a
 * collection view publishes the shared view switcher, reload and "New"
 * (`lib/collection-actions.ts`, the twin of `use_collection_actions`); the
 * desktop publishes its arrange/Edit controls. The shell owns the bar (it is a
 * sibling of `<Routes>`), so a route cannot hand it props; it publishes them
 * through this registry, the Solid twin of the `TopBarActions`/`TopBarStatus`
 * context the Leptos views write into.
 *
 * The registry is a plain signal: `publish` replaces the whole state on every
 * change and `null` restores the shell's default bar (search, bell, user menu)
 * when the route unmounts. Actions are closures created per publish, which is
 * harmless in Solid — unlike the Leptos callbacks, they are not owned by a
 * reactive run that a later state change disposes.
 *
 * The neutral names (`TopBarProvider`, `TopBarState`, `useTopBar`,
 * `TopBarRegistry`) are the public API for routes that are not forms; the
 * `FormBar*` names stay as the historical aliases the form already imports.
 */

import { createContext,
  createSignal,
  useContext,
  type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

import type { ListIconName } from "@/components/list/icons";

export type FormBarStatusVariant =
  | "secondary"
  | "muted"
  | "warning"
  | "success"
  | "destructive";

export interface FormBarStatus {
  label: string;
  variant: FormBarStatusVariant;
  /** Optional CSS color applied to the badge text when the server declares one. */
  color?: string;
}

export interface FormBarPrimary {
  label: string;
  /** Inert while a mutation is in flight (`FormView.saving`). */
  disabled: boolean;
  /** The plain button's action. Omitted when the primary opens a menu. */
  run?: () => void;
  /** Leading glyph, e.g. the `+` on a list's "New". */
  icon?: ListIconName;
  /** When present the primary is a dropdown (a list with rows selected). */
  menu?: FormBarMenuItem[];
}

/** One icon-only action beside the primary (`Reload`, `Export`). */
export interface FormBarIcon {
  icon: ListIconName;
  /** Accessible name; also the tooltip and the dropdown's trigger name. */
  label: string;
  /** The plain button's action. Omitted when the icon opens a menu. */
  run?: () => void;
  /** When present the icon opens a dropdown instead of running `run`. */
  menu?: FormBarMenuItem[];
  /**
   * Keep this action while the route is in full-screen mode.
   *
   * The Desk filters the action slot down to the full-screen toggle
   * (`top_bar/render.rs:305-322`): the board owns the screen, so its edit
   * controls must not remain reachable. Every other action defaults to hidden.
   */
  keepInFullscreen?: boolean;
}

export interface FormBarMenuItem {
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  /** Leading glyph (a `DocType Action` icon; unknown names paint nothing). */
  icon?: ListIconName;
  /** Menu subtitle: the action's own description or rule hint. */
  description?: string;
  /** Keyboard hint shown at the trailing edge (display only). */
  shortcut?: string;
  /** The row's own request is in flight; the item paints a spinner. */
  busy?: boolean;
  /**
   * When present the item is a real link instead of an action. The bar paints
   * it as `<a href>`; `sameOrigin` documents in prose are kept local by the
   * caller (see `lib/website.ts::siteRoute`).
   */
  href?: string;
  /** Open the link in a new tab (`target="_blank"`, `rel="noopener"`). */
  newTab?: boolean;
  run?: () => void;
  /**
   * When non-empty the item is a submenu: the bar opens these children instead
   * of running `run`. `label`/`icon`/`description` name the submenu, while the
   * leaf fields (`run`, `href`, `disabled`, `busy`, `description`, `icon`) keep
   * their meaning on each child.
   */
  items?: FormBarMenuItem[];
}

export interface FormBarMenuGroup {
  items: FormBarMenuItem[];
}

/** One collection mode a DocType offers (`ViewSpec` in Core). */
export interface FormBarSwitcherOption {
  label: string;
  href: string;
  /** Lucide name shown beside the label (Core's collection icon). */
  icon?: string;
}

/** One labelled action a route draws in the bar (a dashboard's edit buttons). */
export interface FormBarButton {
  label: string;
  /** Leading glyph, e.g. the `+` on "Add widget". */
  icon?: ListIconName;
  variant?: "default" | "secondary" | "outline" | "ghost";
  disabled?: boolean;
  /** Accessible name when the label alone is not enough. */
  title?: string;
  /** Draw the icon alone; `label` becomes its accessible name and tooltip. */
  iconOnly?: boolean;
  /** Keep this action while the route is in full-screen mode. */
  keepInFullscreen?: boolean;
  /** The action's request is in flight; the button paints a spinner. */
  busy?: boolean;
  run: () => void;
}

/**
 * The view switcher: the collection modes a DocType offers.
 *
 * Mirrors `TopBarAction::view_switcher` in
 * `FerrisCore/ferris-web-ui/src/components/desk/top_bar/specs.rs:172-211`: the
 * trigger shows the current mode, the menu offers the others. The list is
 * published whole — including the current option — so the bar can name the
 * active view without a second lookup.
 */
export interface FormBarSwitcher {
  /**
   * The control's label: the current mode's name, which is both the trigger's
   * text and its accessible name (`DropdownSpec.label` in the Desk).
   */
  label: string;
  /** Every mode the DocType offers, in UI order, current one included. */
  options: FormBarSwitcherOption[];
  /** The option the current route is on; drives the trigger's label. */
  current: FormBarSwitcherOption;
}

/**
 * Everything a route contributes to the shell's one bar.
 *
 * `publish(state)` replaces this whole object: there is no partial merge, so a
 * route always describes its complete bar. All action slots are optional and
 * empty by default; the shell decides the order and the responsive rules.
 */
export interface FormBarState {
  status: FormBarStatus | null;
  /**
   * The document type the bar belongs to, when the route is document-shaped.
   *
   * The bar is the only place that knows which document is on screen; a
   * dashboard publishes no doctype (its bar is not a document bar), so this
   * stays optional.
   */
  doctype?: string;
  /** Page title drawn beside the breadcrumbs (`TopBarTitle` in Core). */
  title?: string | null;
  /** The transient "Saving…" companion of the status pill, if any. */
  saving: boolean;
  primary: FormBarPrimary | null;
  /** Groups are drawn with a divider between them, like the Desk's menu. */
  groups: FormBarMenuGroup[];
  /** Icon buttons between the breadcrumbs and the primary action. */
  actions?: FormBarIcon[];
  /**
   * Labelled buttons a route draws as its action slot (the dashboard's
   * Edit/Save/Cancel/Add/Configuration). They are painted before the primary
   * and, like every action, disappear in full screen unless marked.
   */
  buttons?: FormBarButton[];
  /** The collection-mode switcher, published only when there is a choice. */
  switcher?: FormBarSwitcher | null;
  /**
   * The bar's layout overrides (`TopBarChromeSpec` in Core).
   *
   * A dashboard uses it to take the screen: full screen hides the sidebar,
   * breadcrumbs, status, search and personal shortcuts, and keeps only the
   * `keepInFullscreen` actions plus the optional title.
   */
  chrome?: FormBarChrome | null;
}

/** `TopBarChromeSpec`: the two flags that describe one bar layout. */
export interface FormBarChrome {
  /** The route is in full-screen mode. */
  fullscreen: boolean;
  /** Title to draw in full screen; `null` keeps the bar to the exit action. */
  title: string | null;
}

export interface FormBarRegistry {
  state: Accessor<FormBarState | null>;
  publish: (next: FormBarState | null) => void;
}

const FormBarContext = createContext<FormBarRegistry | null>(null);

export function FormBarProvider(props: { children?: JSX.Element }): JSX.Element {
  const [state, setState] = createSignal<FormBarState | null>(null);
  const registry: FormBarRegistry = { state, publish: setState };
  return (
    <FormBarContext value={registry}>{props.children}</FormBarContext>
  );
}

/**
 * The top-bar action registry, or `null` outside the shell (standalone renders
 * and tests).
 *
 * A route publishes its complete bar with `publish(state)` — replacing the
 * previous state, never merging — and must `publish(null)` on cleanup so the
 * next route starts from the shell's default bar.
 */
export function useFormBar(): FormBarRegistry | null {
  return useContext(FormBarContext) ?? null;
}

// ── Neutral public names ──────────────────────────────────────────────────
// The registry is not form-specific: collection views and the desktop publish
// into the same seam. These aliases are the names new routes should import;
// `FormBar*` remains for the form and the list, which predate the rename.

export {
  FormBarProvider as TopBarProvider,
  useFormBar as useTopBar,
};

/** The state a route publishes into the shell's single top bar. */
export type TopBarState = FormBarState;

/** The registry a route reads and writes through `useTopBar()`. */
export type TopBarRegistry = FormBarRegistry;

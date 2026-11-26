/**
 * The form's contribution to the shell's top bar.
 *
 * The Desk has exactly one bar per route: the form publishes its status, primary
 * action and "⋯" menu into the shell bar instead of drawing a second card inside
 * the page (`ferris-web/src/components/views/form/topbar/*`). The shell owns the
 * bar (it is a sibling of `<Routes>`), so the form cannot hand it props; it
 * publishes them through this registry, the Solid twin of the
 * `TopBarActions`/`TopBarStatus` context the Leptos `FormTopBar` writes into.
 *
 * The registry is a plain signal: `publish` replaces the whole state on every
 * change and `null` restores the shell's default bar (search, bell, user menu)
 * when the form unmounts. Actions are closures created per publish, which is
 * harmless in Solid — unlike the Leptos callbacks, they are not owned by a
 * reactive run that a later state change disposes.
 */

import {
  createContext,
  createSignal,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js";

import type { ListIconName } from "@/components/list/icons";

export type FormBarStatusVariant =
  | "secondary"
  | "warning"
  | "success"
  | "destructive";

export interface FormBarStatus {
  label: string;
  variant: FormBarStatusVariant;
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
  label: string;
  run: () => void;
}

export interface FormBarMenuItem {
  label: string;
  disabled?: boolean;
  destructive?: boolean;
  run: () => void;
}

export interface FormBarMenuGroup {
  items: FormBarMenuItem[];
}

export interface FormBarState {
  status: FormBarStatus | null;
  /** The transient "Saving…" companion of the status pill, if any. */
  saving: boolean;
  primary: FormBarPrimary | null;
  /** Groups are drawn with a divider between them, like the Desk's menu. */
  groups: FormBarMenuGroup[];
  /** Icon buttons between the breadcrumbs and the primary action. */
  actions?: FormBarIcon[];
}

export interface FormBarRegistry {
  state: Accessor<FormBarState | null>;
  publish: (next: FormBarState | null) => void;
}

const FormBarContext = createContext<FormBarRegistry>();

export function FormBarProvider(props: { children?: JSX.Element }): JSX.Element {
  const [state, setState] = createSignal<FormBarState | null>(null);
  const registry: FormBarRegistry = { state, publish: setState };
  return (
    <FormBarContext.Provider value={registry}>{props.children}</FormBarContext.Provider>
  );
}

/** The registry, or `null` outside the shell (standalone renders and tests). */
export function useFormBar(): FormBarRegistry | null {
  return useContext(FormBarContext) ?? null;
}

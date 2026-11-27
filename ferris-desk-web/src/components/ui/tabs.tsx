/**
 * Tabs — the Solid twin of `ferris_web_ui::components::ui::tabs`.
 *
 * WAI-ARIA tab model: `role="tablist"` → `role="tab"` with
 * `aria-selected`/`aria-controls`/`tabindex`, and `role="tabpanel"` with
 * `aria-labelledby`. Arrow keys, Home and End move focus *and* selection
 * (automatic activation), the same model the Rust widget implements.
 *
 * The id pairs are derived from the caller's `id` plus a slug of the value, so
 * two tab groups on one page cannot point at each other's panels. Colours and
 * the Line indicator live in the same utility vocabulary as the Rust block.
 */

import { ariaBool } from "@/lib/aria";
import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createContext, createSignal, createUniqueId, useContext, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

import { callHandler } from "./handler";

interface TabsContextValue {
  selected: Accessor<string>;
  select: (value: string) => void;
  base: string;
}

interface TabsListContextValue {
  variant: Accessor<TabsVariant>;
}

const TabsContext = createContext<TabsContextValue>();
const TabsListContext = createContext<TabsListContextValue>();

function useTabs(component: string): TabsContextValue {
  const context = useContext(TabsContext);
  if (context === undefined) {
    throw new Error(`${component} must be rendered inside <Tabs>`);
  }
  return context;
}

/** A DOM-id-safe slug of a tab value: `sales orders` → `sales-orders`. */
export function tabSlug(value: string): string {
  let slug = "";
  for (const character of value) {
    if (/[a-z0-9]/i.test(character)) {
      slug += character.toLowerCase();
    } else if (!slug.endsWith("-")) {
      slug += "-";
    }
  }
  return slug.replace(/^-+|-+$/g, "");
}

export type TabsOrientation = "horizontal" | "vertical";
export type TabsVariant = "default" | "line";

export interface TabsProps extends JSX.HTMLAttributes<HTMLDivElement> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Prefix for the tab/panel ids; defaults to a generated one. */
  id?: string;
  orientation?: TabsOrientation;
}

export function Tabs(props: TabsProps) {
  const [local, rest] = splitProps(props, [
    "value",
    "defaultValue",
    "onValueChange",
    "id",
    "orientation",
    "class",
    "children",
  ]);
  const generated = createUniqueId();
  const [internal, setInternal] = createSignal(local.defaultValue ?? "");
  const selected = () => local.value ?? internal();
  const orientation = () => (local.orientation === "vertical" ? "Vertical" : "Horizontal");

  const select = (value: string) => {
    if (local.value === undefined) {
      setInternal(value);
    }
    local.onValueChange?.(value);
  };

  return (
    <TabsContext value={{ selected, select, base: local.id ?? `tabs-${generated}` }}>
      <div
        {...rest}
        class={clsx(
          "group/tabs flex gap-2",
          orientation() === "Horizontal" ? "flex-col" : "flex-row",
          local.class,
        )}
        data-orientation={orientation()}
      >
        {local.children}
      </div>
    </TabsContext>
  );
}

export interface TabsListProps extends JSX.HTMLAttributes<HTMLDivElement> {
  variant?: TabsVariant;
}

export function TabsList(props: TabsListProps) {
  const [local, rest] = splitProps(props, ["variant", "class", "children", "onKeyDown"]);
  const tabs = useTabs("TabsList");
  const variant = () => local.variant ?? "default";
  const isLine = () => variant() === "line";

  const onKeyDown = (
    event: KeyboardEvent & { currentTarget: HTMLDivElement; target: Element },
  ) => {
    callHandler(local.onKeyDown, event);
    if (event.defaultPrevented) {
      return;
    }
    const triggers = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
    );
    const index = triggers.indexOf(document.activeElement as HTMLElement);
    if (index < 0) {
      return;
    }

    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (index + 1) % triggers.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (index + triggers.length - 1) % triggers.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? triggers.length - 1
              : -1;
    if (next < 0) {
      return;
    }
    event.preventDefault();
    const target = triggers[next];
    target?.focus();
    const value = target?.dataset.value;
    if (value !== undefined) {
      tabs.select(value);
    }
  };

  return (
    <TabsListContext value={{ variant }}>
      <div
        {...rest}
        role="tablist"
        data-variant={isLine() ? "Line" : "Default"}
        class={clsx(
          "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground",
          "max-md:max-w-full max-md:flex-nowrap max-md:overflow-x-auto max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden",
          "group-data-[orientation=Horizontal]/tabs:h-8 group-data-[orientation=Horizontal]/tabs:max-md:h-11",
          "group-data-[orientation=Vertical]/tabs:h-fit group-data-[orientation=Vertical]/tabs:flex-col",
          isLine() ? "gap-1 rounded-none bg-transparent p-0 max-md:pb-2" : "bg-muted",
          local.class,
        )}
        onKeyDown={onKeyDown}
      >
        {local.children}
      </div>
    </TabsListContext>
  );
}

export interface TabsTriggerProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  value: string;
}

export function TabsTrigger(props: TabsTriggerProps) {
  const [local, rest] = splitProps(props, ["value", "class", "children", "onClick"]);
  const tabs = useTabs("TabsTrigger");
  const list = useContext(TabsListContext);
  const isLine = () => (list?.variant() ?? "default") === "line";
  const isActive = () => tabs.selected() === local.value;
  const slug = () => tabSlug(local.value);

  return (
    <button
      {...rest}
      type="button"
      role="tab"
      id={`${tabs.base}-tab-${slug()}`}
      aria-controls={`${tabs.base}-panel-${slug()}`}
      aria-selected={ariaBool(isActive())}
      tabindex={isActive() ? 0 : -1}
      data-value={local.value}
      data-state={isActive() ? "Active" : "Inactive"}
      class={clsx(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap transition-all cursor-pointer select-none max-md:px-3 max-md:min-h-10",
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
        "disabled:pointer-events-none disabled:opacity-50",
        "group-data-[orientation=Vertical]/tabs:w-full group-data-[orientation=Vertical]/tabs:justify-start",
        "after:absolute after:bg-foreground after:transition-opacity",
        "group-data-[orientation=Horizontal]/tabs:after:inset-x-0 group-data-[orientation=Horizontal]/tabs:after:bottom-[-5px] group-data-[orientation=Horizontal]/tabs:after:h-0.5",
        "group-data-[orientation=Vertical]/tabs:after:inset-y-0 group-data-[orientation=Vertical]/tabs:after:-right-1 group-data-[orientation=Vertical]/tabs:after:w-0.5",
        isActive() ? "text-foreground" : "text-foreground/60 hover:text-foreground",
        !isLine() && isActive() && "bg-background shadow-sm",
        isLine() && (isActive() ? "after:opacity-100" : "after:opacity-0"),
        local.class,
      )}
      onClick={(event) => {
        tabs.select(local.value);
        callHandler(local.onClick, event);
      }}
    >
      {local.children}
    </button>
  );
}

export interface TabsContentProps extends JSX.HTMLAttributes<HTMLDivElement> {
  value: string;
}

export function TabsContent(props: TabsContentProps) {
  const [local, rest] = splitProps(props, ["value", "class", "children"]);
  const tabs = useTabs("TabsContent");
  const slug = () => tabSlug(local.value);
  const isActive = () => tabs.selected() === local.value;

  return (
    <div
      {...rest}
      role="tabpanel"
      id={`${tabs.base}-panel-${slug()}`}
      aria-labelledby={`${tabs.base}-tab-${slug()}`}
      tabindex={0}
      class={clsx(
        "flex-1 text-sm outline-none",
        "group-data-[orientation=Horizontal]/tabs:mt-2 group-data-[orientation=Vertical]/tabs:ml-4",
        !isActive() && "hidden",
        local.class,
      )}
    >
      {local.children}
    </div>
  );
}

/**
 * The live `/api/ui-extensions` feed.
 *
 * One provider under `SessionProvider` owns the registry for the whole tab:
 *
 *   - **one fetch at boot** (once the session probe says there is a user);
 *   - a **visibility refetch**: when the tab returns to the foreground the feed
 *     is asked again, so a plugin reload that landed meanwhile is picked up
 *     without a restart;
 *   - a manual [`UiFeedContextValue.refresh`] for the error state's Retry;
 *   - a **revision gate**: a refetch whose `revision` did not move swaps
 *     nothing, so unrelated components do not remount;
 *   - **errors are state**, not an endless skeleton: `error` carries the
 *     reason and the page offers Retry.
 *
 * The `form.view` host, the plugin page, website pages and the widget host all
 * read this one object through [`useUiFeed`]. Selection applies the `requires`
 * visibility rule against the signed-in account's roles (see
 * [`requiresSatisfied`]) so an extension the user cannot see is never mounted,
 * while keeping the server's own permissions as the real access boundary.
 */

import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  onSettled,
  useContext,
  type Accessor,
} from "solid-js";
import type { JSX } from "@solidjs/web";

import { useSession } from "@/app/session";
import { t } from "@/app/text";
import {
  parseUiFeed,
  type AppUi,
  type SlotExtension,
  type UiExtension,
  type WidgetDef,
} from "@/components/dashboard/model";
import { resolveRefIn, type UiFeed } from "@/lib/dashboard";
import { apiGet, errorText } from "@/lib/effects";
import { loadExtAssets, resetExtAssets } from "@/lib/ext-assets";

export type { SlotExtension, UiExtension };

/**
 * Whether the signed-in user satisfies a declaration's `requires`.
 *
 * The server publishes `requires` but does not filter the feed: the reference
 * Desk treats it as a **visibility** rule, not an access boundary (the docs say
 * so explicitly). The client only knows the account's roles, so a requirement
 * is read as one or more role names separated by `,` or `|`, compared
 * case-insensitively. The explicit `role:` and `permission:` prefixes are
 * accepted as aliases because the WIT string is free-form; a `permission:` term
 * can only match when the install happens to name a role the same way.
 *
 * `*`/`any` (any case) always passes. An unsatisfied requirement hides the
 * extension/widget instead of mounting it with the rule silently ignored. This
 * is deliberately conservative: an unrecognised capability hides the surface it
 * guards, and the data it would read is still protected by the server's own
 * permissions.
 */
export function requiresSatisfied(
  requires: string | null | undefined,
  roles: readonly string[],
): boolean {
  if (requires === null || requires === undefined) {
    return true;
  }
  const requirement = requires.trim();
  if (requirement === "" || requirement === "*" || requirement.toLowerCase() === "any") {
    return true;
  }
  const granted = new Set(
    roles
      .map((role) => role.trim().toLowerCase())
      .filter((role) => role !== ""),
  );
  const terms = requirement
    .split(/[|,]/)
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term !== "");
  if (terms.length === 0) {
    return true;
  }
  return terms.some((term) => {
    const name = term.startsWith("role:")
      ? term.slice("role:".length).trim()
      : term.startsWith("permission:")
        ? term.slice("permission:".length).trim()
        : term;
    return name !== "" && granted.has(name);
  });
}

/**
 * The `form.view` declaration a doctype should defer to: the first one in feed
 * order that **names** the doctype, matching the reference's stricter rule (a
 * whole-view override cannot apply to every form by omission).
 */
export function formViewIn(
  apps: readonly AppUi[],
  doctype: string,
  roles: readonly string[],
): SlotExtension | null {
  for (const app of apps) {
    for (const extension of app.extensions ?? []) {
      if (
        extension.slot === "form.view" &&
        extension.doctype !== undefined &&
        extension.doctype !== "" &&
        extension.doctype.toLowerCase() === doctype.toLowerCase() &&
        requiresSatisfied(extension.requires, roles)
      ) {
        return { owner: app.owner, extension };
      }
    }
  }
  return null;
}

export interface UiFeedContextValue {
  /** Payload fingerprint: the remount gate for the `form.view` host and widgets. */
  revision: Accessor<string>;
  apps: Accessor<AppUi[]>;
  loading: Accessor<boolean>;
  /** The last feed failure; `null` when the feed loaded. */
  error: Accessor<string | null>;
  /** Roles of the signed-in account, for `requires`. */
  roles: Accessor<readonly string[]>;
  /** Ask the feed again (Retry, or a manual reload). */
  refresh: () => Promise<void>;
  /** The `form.view` declaration for `doctype` (named doctype only). */
  formViewFor: (doctype: string) => SlotExtension | null;
  /** A widget definition by `owner` + `name`, or `null`. */
  widgetDef: (owner: string, name: string) => WidgetDef | null;
  /** Resolve `owner.name` / bare `name` against the feed. */
  resolveWidgetRef: (
    defaultOwner: string,
    reference: string,
  ) => { owner: string; def: WidgetDef } | null;
  /** Whether the current user satisfies a requirement string. */
  visible: (requires: string | null | undefined) => boolean;
}

const UiFeedContext = createContext<UiFeedContextValue>();

export function UiFeedProvider(props: { children?: JSX.Element }): JSX.Element {
  const session = useSession();
  const [feed, setFeed] = createSignal<UiFeed>({ revision: "", apps: [] });
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  const roles = (): readonly string[] => session.user()?.roles ?? [];

  let inFlight: Promise<void> | null = null;
  let loadedOnce = false;

  const refresh = (): Promise<void> => {
    if (inFlight !== null) {
      return inFlight;
    }
    const run = (async () => {
      setLoading(true);
      setError(null);
      const outcome = await apiGet("/api/ui-extensions");
      // The user may have signed out while the request was in flight: do not
      // repopulate the feed the logout just cleared.
      if (session.status() !== "authenticated") {
        setLoading(false);
        return;
      }
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        setError(errorText(outcome, t("components.ext.feed_load_error")));
        setLoading(false);
        return;
      }
      const parsed = parseUiFeed(outcome.body);
      if (parsed === null) {
        setError(t("components.ext.feed_format_error"));
        setLoading(false);
        return;
      }
      const previous = feed();
      // First load always swaps (even an empty feed); afterwards only a new
      // revision is a change. A refetch that changed nothing costs one request
      // and zero re-renders.
      if (!loadedOnce || parsed.revision !== previous.revision) {
        loadedOnce = true;
        setFeed(parsed);
        loadExtAssets(parsed.apps, parsed.revision);
      }
      setError(null);
      setLoading(false);
    })().catch((failure: unknown) => {
      setError(failure instanceof Error ? failure.message : String(failure));
      setLoading(false);
    });
    inFlight = run;
    void run.finally(() => {
      if (inFlight === run) {
        inFlight = null;
      }
    });
    return run;
  };

  const visible = (requires: string | null | undefined): boolean =>
    requiresSatisfied(requires, roles());

  const formViewFor = (doctype: string): SlotExtension | null =>
    formViewIn(feed().apps, doctype, roles());

  const widgetDef = (owner: string, name: string): WidgetDef | null =>
    feed()
      .apps.find((app) => app.owner === owner)
      ?.widgets.find((def) => def.name === name) ?? null;

  const resolveWidgetRef = (
    defaultOwner: string,
    reference: string,
  ): { owner: string; def: WidgetDef } | null =>
    resolveRefIn(feed().apps, defaultOwner, reference);

  // Boot: wait for the session probe, then fetch once. Logging out drops the
  // previous user's plugin UI; logging back in fetches the feed afresh.
  createEffect(
    () => session.status(),
    (status) => {
      if (status === "authenticated") {
        void refresh();
        return;
      }
      if (status === "anonymous") {
        loadedOnce = false;
        setFeed({ revision: "", apps: [] });
        setError(null);
        setLoading(false);
        resetExtAssets();
        return;
      }
      if (status === "offline") {
        setLoading(false);
      }
    },
  );

  // A tab that comes back to the foreground asks again, so a plugin reload is
  // picked up without restarting the Desk. One listener for the provider's
  // lifetime.
  const onVisibility = (): void => {
    if (document.visibilityState === "visible" && session.status() === "authenticated") {
      void refresh();
    }
  };
  onSettled(() => {
    document.addEventListener("visibilitychange", onVisibility);
  });
  onCleanup(() => {
    document.removeEventListener("visibilitychange", onVisibility);
    resetExtAssets();
  });

  const value: UiFeedContextValue = {
    revision: () => feed().revision,
    apps: () => feed().apps,
    loading,
    error,
    roles,
    refresh,
    formViewFor,
    widgetDef,
    resolveWidgetRef,
    visible,
  };

  return <UiFeedContext value={value}>{props.children}</UiFeedContext>;
}

export function useUiFeed(): UiFeedContextValue {
  const value = useContext(UiFeedContext);
  if (value === undefined) {
    throw new Error("useUiFeed must be used inside <UiFeedProvider>");
  }
  return value;
}

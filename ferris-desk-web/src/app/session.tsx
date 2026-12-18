
/**
 * The session context: one owner for "who is signed in", the site settings and
 * the auth guard's decisions.
 *
 * Boot sequence, mirroring the Leptos shell (`ferris-web/src/app/mod.rs`):
 *
 *   1. one `GET /api/auth/session` — the probe that also hands the browser its
 *      CSRF token for the next mutating request;
 *   2. the public locale policy and the message catalogue, needed by `/login`
 *      before there is a session;
 *   3. once authenticated, the install's presentation settings.
 *
 * A 401 from any *later* request is reported by `lib/effects.ts` and lands here:
 * a signed-in session raises the relogin dialog (so an open form survives),
 * an anonymous one falls through to the route guard's `/login?next=`.
 */

import { createContext,
  createSignal,
  onCleanup,
  onSettled,
  useContext,
  type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useLocation, useNavigate } from "@solidjs/router";

import {
  DEFAULT_SITE_SETTINGS,
  isGuest,
  type SiteSettings,
  type WebUser,
} from "@/app/types";
import { currentTarget, loginRedirect, LOGIN_PATH } from "@/app/routing";
import { setUnauthorizedHandler, pushToast } from "@/lib/effects";
import { invalidateDeskIcons } from "@/lib/desktop";
import { invalidateDoc } from "@/lib/doc-cache";
import { invalidateFormCache } from "@/lib/form-cache";
import { invalidateListCache } from "@/lib/list-cache";
import { invalidateMeta } from "@/lib/meta-cache";
import { invalidateNavigation } from "@/lib/modules";
import { invalidateWorkspacePage } from "@/lib/workspaces";
import {
  fetchSiteSettings,
  logout,
  probeSession,
  type SessionProbe,
} from "@/lib/session";
import { expiryDecision } from "@/lib/session-expiry";
import { ensureCatalogue, resetCatalogue } from "@/lib/translate";

export type SessionStatus = "loading" | "authenticated" | "anonymous" | "offline";

export interface SessionContextValue {
  status: Accessor<SessionStatus>;
  user: Accessor<WebUser | null>;
  site: Accessor<SiteSettings>;
  /** Why the probe could not answer (network / 5xx). `null` when it did. */
  error: Accessor<string | null>;
  /** The session expired under a signed-in user; the relogin dialog is open. */
  expired: Accessor<boolean>;
  /** Adopt a fresh identity after a successful sign-in. */
  adopt: (user: WebUser, welcome?: string | null) => void;
  signOut: () => Promise<void>;
  clearExpired: () => void;
  /** Leave the page for `/login?next=<current>`, dropping the local identity. */
  goToLogin: () => void;
  /** Re-run the boot probe after an offline start. */
  retry: () => void;
}

const SessionContext = createContext<SessionContextValue>();

export function SessionProvider(props: { children?: JSX.Element }): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();

  const [status, setStatus] = createSignal<SessionStatus>("loading");
  const [user, setUser] = createSignal<WebUser | null>(null);
  const [site, setSite] = createSignal<SiteSettings>({ ...DEFAULT_SITE_SETTINGS });
  const [error, setError] = createSignal<string | null>(null);
  const [expired, setExpired] = createSignal(false);

  let disposed = false;
  /**
   * The single in-flight revalidation of a suspicious 401.
   *
   * `probeSession()` reads `/api/auth/session`, which the transport keeps in
   * `UNAUTHORIZED_IS_EXPECTED`, so the probe itself can never re-enter the
   * handler; the slot still limits a burst of 401s to one probe and keeps the
   * decision idempotent.
   */
  let revalidating: Promise<SessionProbe> | null = null;

  const revalidateSession = (): Promise<SessionProbe> => {
    revalidating ??= probeSession()
      // `probeSession` reports transport failures as `offline`; this guard only
      // keeps an unexpected throw from becoming an unhandled rejection, and it
      // degrades to the same "cannot prove the session" answer.
      .catch((): SessionProbe => ({ kind: "offline", message: "The session probe failed." }))
      .finally(() => {
        revalidating = null;
      });
    return revalidating;
  };

  /**
   * Tell the catalogue loader which language the account asked for.
   *
   * `lib/translate.ts` reads `<html lang>` first; the static SPA entry always
   * says `en`. The signed-in account's stored language has to win, otherwise
   * the picker's reload would bring back the English catalogue.
   */
  const applyDocumentLanguage = (language: string | null | undefined): void => {
    if (typeof document === "undefined") {
      return;
    }
    const chosen = (language ?? "").trim();
    const tag =
      chosen !== ""
        ? chosen
        : typeof navigator === "undefined"
          ? ""
          : navigator.language.trim();
    if (tag !== "") {
      document.documentElement.lang = tag;
    }
  };

  const loadSite = (): void => {
    void (async () => {
      const settings = await fetchSiteSettings();
      if (settings !== null) {
        setSite(settings);
      }
    })();
  };

  const bootstrap = (): void => {
    setStatus("loading");
    setError(null);
    void (async () => {
      const probe = await probeSession();
      // The catalogue needs the account's language before it loads: the static
      // entry point says `en`, and a signed-in Spanish user must not be given
      // English just because `index.html` was written that way.
      applyDocumentLanguage(probe.kind === "authenticated" ? probe.user.language : null);
      // The catalogue is part of boot, not a background improvement: every
      // chrome label reads it, so the shell must not paint before it lands.
      const catalogue = ensureCatalogue();
      await catalogue;
      if (probe.kind === "authenticated") {
        setUser(probe.user);
        setStatus("authenticated");
        loadSite();
        // An OAuth sign-in answers with the session probe instead of a login
        // body, so the one-shot greeting the server wrote into the session
        // arrives here. It is a toast, not a notification.
        if (probe.welcome !== null) {
          pushToast("info", probe.welcome);
        }
        return;
      }
      if (probe.kind === "anonymous") {
        setUser(null);
        setStatus("anonymous");
        return;
      }
      // No backend (or a 5xx): we do not know whether there is a session. The
      // shell renders its offline state instead of bouncing through /login.
      setUser(null);
      setError(probe.message);
      setStatus("offline");
    })();
  };

  onSettled(() => {
    bootstrap();
    // The transport reports a 401; the shell decides. While a user is signed
    // in we keep the page mounted and raise the relogin dialog; a guest is sent
    // to `/login` by the route guard as soon as its status becomes anonymous.
    //
    // A 401 is not proof of expiry: a stale keep-alive, a proxy or a request
    // that outlived its session can answer 401 while the session is healthy.
    // So a signed-in 401 is revalidated once (`probeSession`) before the
    // dialog opens, and a probe that still names a user dismisses it.
    setUnauthorizedHandler(() => {
      if (isGuest(user()) || status() !== "authenticated") {
        // A guest — or a request that outlived the session it belonged to — is
        // sent to the sign-in page by the route guard.
        setUser(null);
        setStatus("anonymous");
        return;
      }
      // The dialog is already up; another 401 cannot say anything new.
      if (expired()) {
        return;
      }
      void (async () => {
        const probe = await revalidateSession();
        if (disposed) {
          return;
        }
        // Re-read the state: the probe is asynchronous and a sign-out may have
        // landed while it was open.
        const decision = expiryDecision(
          probe,
          !isGuest(user()) && status() === "authenticated",
        );
        if (decision === "ignore" && probe.kind === "authenticated") {
          setUser(probe.user);
          setError(null);
          return;
        }
        if (decision === "expired") {
          setExpired(true);
          return;
        }
        if (decision === "anonymous") {
          setUser(null);
          setStatus("anonymous");
        }
      })();
    });
  });

  onCleanup(() => {
    disposed = true;
    revalidating = null;
    setUnauthorizedHandler(null);
  });

  /**
   * Drop every cache that belongs to the signed-in identity.
   *
   * The navigation, metadata, documents and the list/form paint caches are
   * per-user. A sign-in in the same tab must never paint the previous
   * identity's rows or document before the server reauthorizes the read.
   */
  const forgetIdentityCaches = (): void => {
    invalidateNavigation();
    invalidateMeta();
    invalidateDoc();
    invalidateListCache();
    invalidateFormCache();
    invalidateWorkspacePage();
    invalidateDeskIcons();
  };

  const adopt = (me: WebUser, welcome: string | null = null): void => {
    setUser(me);
    setStatus("authenticated");
    setError(null);
    setExpired(false);
    // The welcome the server attached to this sign-in is a toast, not a
    // notification: the feed is never touched.
    if (welcome !== null) {
      pushToast("info", welcome);
    }
    // The navigation is per-user: never hand the previous identity's
    // workspaces to the one that just signed in.
    forgetIdentityCaches();
    loadSite();
    void ensureCatalogue();
  };

  const signOut = async (): Promise<void> => {
    await logout();
    setUser(null);
    setStatus("anonymous");
    setExpired(false);
    forgetIdentityCaches();
    navigate(LOGIN_PATH, { replace: true });
  };

  const goToLogin = (): void => {
    const target = currentTarget(location.pathname, location.search);
    setExpired(false);
    setUser(null);
    setStatus("anonymous");
    forgetIdentityCaches();
    navigate(loginRedirect(target), { replace: true });
  };

  const value: SessionContextValue = {
    status,
    user,
    site,
    error,
    expired,
    adopt,
    signOut,
    clearExpired: () => setExpired(false),
    goToLogin,
    // A failed catalogue promise is dropped before the probe runs again, so a
    // retry re-fetches the labels instead of reusing the rejection/empty run.
    retry: () => {
      resetCatalogue();
      bootstrap();
    },
  };

  return <SessionContext value={value}>{props.children}</SessionContext>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === undefined) {
    throw new Error("useSession must be used inside <SessionProvider>");
  }
  return value;
}

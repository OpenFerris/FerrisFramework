/**
 * The Desk's route rules, as pure functions.
 *
 * The shapes and the reserved words are the Leptos Desk's
 * (`ferris-web/src/app/routes.rs`, `views/doc_route.rs`,
 * `views/services/form_service`): the Solid shell must resolve the same URLs
 * the same way, or a bookmark stops meaning what it meant.
 *
 * Pure on purpose: these are the only pieces of the route table that can be
 * tested without a DOM, and a wrong dispatcher silently opens a form over a
 * kanban board.
 */

export const DESK_PATH = "/desk";
export const LOGIN_PATH = "/login";
/** Password recovery (`/desk/reset?token=…`), outside the shell like `/login`. */
export const PASSWORD_RESET_PATH = "/desk/reset";
/** Email verification (`/desk/verify-email?token=…`), outside the shell too. */
export const VERIFY_EMAIL_PATH = "/desk/verify-email";

/** Third-segment keywords that name a collection view, not a document. */
export const COLLECTION_VIEWS = [
  "list",
  "kanban",
  "calendar",
  "tree",
  "gantt",
  "report",
] as const;

export type CollectionView = (typeof COLLECTION_VIEWS)[number];

export type DocSegment =
  | { kind: "layout" }
  | { kind: "collection"; view: CollectionView }
  | { kind: "document" };

/** `layout` is the fourth reserved word: it opens the layout editor. */
export const LAYOUT_SEGMENT = "layout";

export function isCollectionView(segment: string): segment is CollectionView {
  return (COLLECTION_VIEWS as readonly string[]).includes(segment);
}

/**
 * Which screen `/desk/:module/:doctype/:name` opens.
 *
 * Mirrors `DocRoute`: the segment is lower-cased first (a document called
 * `KANBAN` is shadowed by the keyword, exactly as on the Leptos side), the
 * six collection keywords open their view, `layout` opens the editor and
 * everything else is a document name.
 */
export function resolveDocSegment(segment: string | null | undefined): DocSegment {
  const name = (segment ?? "").toLowerCase();
  if (name === LAYOUT_SEGMENT) {
    return { kind: "layout" };
  }
  if (isCollectionView(name)) {
    return { kind: "collection", view: name };
  }
  return { kind: "document" };
}

/**
 * The `?next=` destination, honoured only when it is a local path.
 *
 * A login page that redirected anywhere a request asked would be an open
 * redirect: `//evil.example` (protocol-relative), an absolute URL, a
 * backslash-smuggled path or a header-injecting newline all fall back to the
 * desk home. Mirrors `desk/login.rs::safe_next` case for case.
 */
export function safeNext(next: string | null | undefined, fallback = "/"): string {
  if (typeof next !== "string") {
    return fallback;
  }
  if (
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.includes("\\") &&
    !next.includes("\n") &&
    !next.includes("\r")
  ) {
    return next;
  }
  return fallback;
}

/** The destination after a successful sign-in; `/login` itself is a loop. */
export function postLoginTarget(next: string | null | undefined): string {
  const target = safeNext(next, "/");
  return target === LOGIN_PATH || target.startsWith(`${LOGIN_PATH}?`) ? "/" : target;
}

/** `/login?next=<path>` with the destination percent-encoded. */
export function loginRedirect(target: string): string {
  return `${LOGIN_PATH}?next=${encodeQuery(target || "/")}`;
}

/** The path and query a 401 should return the user to. */
export function currentTarget(pathname: string, search: string): string {
  const query = (search ?? "").replace(/^\?/, "");
  return query === "" ? pathname : `${pathname}?${query}`;
}

export function isLoginPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === LOGIN_PATH;
}

/**
 * The anonymous recovery screens (`/login`, `/desk/reset`, `/desk/verify-email`).
 *
 * They share one rule with `/login`: they own the whole page (no rail, no top
 * bar) and they must render while the session is `anonymous`, because a
 * recovery link arrives precisely when there is no session. Every other Desk
 * route still redirects to `/login?next=…` when anonymous.
 */
export function isPublicAuthPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return (
    path === LOGIN_PATH ||
    path === PASSWORD_RESET_PATH ||
    path === VERIFY_EMAIL_PATH
  );
}

/** `/desk` (trailing slash insignificant) draws the desk grid, not the chrome. */
export function isDeskHome(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === DESK_PATH;
}

/**
 * Is this a Desk route? Everything under `/desk` belongs to the Desk chrome
 * (the grid, a workspace list, a document form), while `/settings`, `/report`,
 * `/calendar` and the website are separate surfaces.
 */
export function isDeskPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  return path === DESK_PATH || path.startsWith(`${DESK_PATH}/`);
}

/**
 * Does this page render without the desk chrome? `/login` and the two recovery
 * screens own the whole page and `/desk` is the grid itself. A declared app
 * page can also opt out; `declaredBarePath` in `lib/plugin-routes` adds the
 * feed-driven half.
 */
export function isBareChrome(pathname: string): boolean {
  return isPublicAuthPath(pathname) || isDeskHome(pathname);
}

const UNRESERVED = /^[A-Za-z0-9\-_.~]$/;
const encoder = new TextEncoder();

/** Percent-encode one path segment exactly like `ferris_web_shared::route`. */
export function pathSegment(value: string): string {
  let out = "";
  for (const byte of encoder.encode(value)) {
    const text = String.fromCharCode(byte);
    out += UNRESERVED.test(text) ? text : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Percent-encode a value for a query string (space becomes `%20`, not `+`). */
export function encodeQuery(value: string): string {
  return pathSegment(value);
}

/** Decode `%XX` escapes; invalid UTF-8 leaves the text as it arrived. */
export function percentDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Crumb text: percent-decoded with the first letter capitalised. */
export function crumbLabel(segment: string): string {
  const decoded = percentDecode(segment);
  if (decoded === "") {
    return decoded;
  }
  const first = decoded.slice(0, 1).toUpperCase();
  return `${first}${decoded.slice(1)}`;
}

/** `/desk/a/b` and `/desk/a/b/c` match the target `/desk/a/b`. */
export function routeIsActive(current: string, target: string): boolean {
  if (target === "") {
    return false;
  }
  return current === target || current.startsWith(`${target}/`);
}

/**
 * Translation helpers for the shell.
 *
 * `translate()` in `lib/translate.ts` takes the core's `MessageKey` shape. The
 * shell only ever needs a plain catalogue key (it is chrome, not a reducer
 * message), so this wrapper keeps callers from constructing `{ key, args }` by
 * hand at every label.
 *
 * `st()` adds an English fallback for the handful of chrome strings that must
 * still read as prose when the catalogue cannot load at all — the documented
 * "no backend" boot: `/api/i18n` is unreachable, so `translate` returns the key
 * and `/login` would otherwise be a wall of identifiers. The catalogue remains
 * the source of truth: a translated value always wins, the fallback only fills
 * a missing one, and no second catalogue is maintained.
 */

import { interpolate, translate } from "@/lib/translate";

export function t(key: string, args: Array<[string, string]> = []): string {
  return translate({ key, args });
}

/** A catalogue label, or `fallback` while the catalogue has not caught up. */
export function tOr(key: string, fallback: string, args: Array<[string, string]> = []): string {
  const value = t(key, args);
  return value === key ? interpolate(fallback, args) : value;
}

const FALLBACKS: Record<string, string> = {
  "common.loading": "Loading…",
  "common.close": "Close",
  "common.cancel": "Cancel",
  "common.error": "Something went wrong",
  "components.form.field.server_unavailable": "Server unavailable.",
  "views.common.reload": "Reload",

  "login.title": "Ferris Desk",
  "login.subtitle": "Sign in to continue",
  "login.email": "Email or username",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.mfa_hint": "Enter the code from your authenticator app",
  "login.mfa_code": "Verification code",
  "login.mfa_verify": "Verify",
  "login.error.empty_credentials": "Enter your email and password",
  "login.error.empty_code": "Enter the verification code",
  "login.oauth_continue": "or continue with",
  "desk.login.back_to_login": "Back to sign in",
  "desk.login.dev_account": "Local development account: admin@local / ferrisAdmin123",

  "nav.desk": "Desk",
  "nav.login": "Sign in",
  "nav.logout": "Sign out",
  "nav.settings": "Settings",
  "nav.workspaces": "Workspaces",

  "desk.nav.label": "Desk navigation",
  "desk.nav.search": "Search",
  "desk.nav.notifications": "Notifications",
  "desk.nav.menu": "Menu",
  "desk.drawer.label": "Side menu",
  "desk.drawer.title": "Menu",
  "desk.drawer.close": "Close menu",

  "desk.breadcrumb.layout": "Layout",
  "desk.breadcrumb.new": "New",
  "desk.breadcrumb.list": "List",
  "desk.breadcrumb.kanban": "Kanban",
  "desk.breadcrumb.calendar": "Calendar",
  "desk.breadcrumb.tree": "Tree",
  "desk.breadcrumb.gantt": "Gantt",
  "desk.breadcrumb.report": "Report",
  "desk.breadcrumb.permissions": "Permissions",
  "desk.breadcrumb.security": "Security",
  "desk.breadcrumb.about": "About",
  "desk.breadcrumb.general": "General",

  "desk.search.dialog": "Global search",
  "desk.search.placeholder": "Search documents, reports…",
  "desk.search.input_label": "Search documents, reports and records",
  "desk.search.results": "Search results",
  "desk.search.searching": "Searching…",
  "desk.search.unavailable": "Search is unavailable right now.",
  "desk.search.no_results": "No results.",
  "desk.search.empty_hint": "Type to search documents, reports and pages.",
  "desk.search.group.recents": "Recent",
  "desk.search.group.results": "Results",
  "desk.search.hint_nav": "↑↓ move · Enter open · Esc close",
  "desk.search.hint_toggle": "Ctrl+K opens and closes",

  "desk.notifications.title": "Notifications",
  "desk.notifications.mark_all_read": "Mark all as read",
  "desk.notifications.empty_title": "You're all caught up",
  "desk.notifications.empty_body": "New notifications will appear here.",
  "desk.notifications.dismiss": "Dismiss",
  "desk.notifications.dismiss_label": "Dismiss notification",
  "desk.notifications.now": "now",
  "desk.notifications.label_unread": "Notifications ({count} unread)",

  "desk.relogin.title": "Your session has expired",
  "desk.relogin.description": "Sign in again to pick up where you left off.",
  "desk.relogin.submitting": "Signing in…",
  "desk.relogin.too_many_sessions": "Too many active sessions. {message}",
  "desk.relogin.mfa_required":
    "Your account requires a two-factor code; sign in from the sign-in page.",
  "desk.relogin.invalid_response": "The sign-in response is not valid.",

  "desk.theme.select": "Select theme",
  "desk.theme.choose": "Choose a theme:",
  "desk.theme.change": "Change theme",

  "desk.topbar.open_menu": "Open menu",
  "desk.topbar.home": "Desk home",
  "desk.topbar.search": "Search the desk",
  "desk.topbar.search_placeholder": "Search…",
  "desk.topbar.user_menu": "Open user menu",

  "desk.user_menu.profile": "My profile",
  "desk.sidebar.search_title": "Search (Ctrl+K)",
  "desk.sidebar.collapse": "Collapse sidebar",
  "desk.sidebar.expand": "Expand sidebar",
  "desk.sidebar.toggle": "Toggle sidebar",
  "desk.sidebar.getting_started": "Getting started",
  "desk.header.help": "Help",
  "desk.desktop.empty": "There are no workspaces yet.",
  "desk.language.label": "Language",
  "desk.language.en": "English",
  "desk.language.es": "Español",
};

/** A catalogue key with the shell's offline fallback (see the module docs). */
export function st(key: string, args: Array<[string, string]> = []): string {
  const language = "desk.language.";
  const fallback =
    FALLBACKS[key] ?? (key.startsWith(language) ? key.slice(language.length) : key);
  return tOr(key, fallback, args);
}

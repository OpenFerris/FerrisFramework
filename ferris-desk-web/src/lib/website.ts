/**
 * The one website helper the generic form still needs: a safe local route for
 * the "View on site" link of a published `Web Page`/`Web Form`.
 *
 * The site itself is served by the website crate; the Desk does not build a
 * portal, a form renderer or an administrator preview over it.
 */

/**
 * A local site route, or `null`.
 *
 * `href` is an attribute, so a stored `route` must stay same-origin: only a
 * rooted path survives, never `//host`, a scheme or a backslash-smuggled path.
 */
export function siteRoute(route: string | null | undefined): string | null {
  const value = (route ?? "").trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return null;
  }
  return value;
}

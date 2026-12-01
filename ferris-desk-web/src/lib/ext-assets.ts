/**
 * Plugin UI assets: classification, URL building, script injection and the
 * shadow-root stylesheet cache.
 *
 * The Solid counterpart of `ferris-web/src/ext/{assets,loader}.rs` (Fase 1/F6).
 * Two rules are load-bearing:
 *
 * 1. **Scripts live in `document.head` once per versioned URL**, as
 *    `<script type="module">`; they are what `customElements.define()` the
 *    plugin's elements.
 * 2. **Stylesheets never go into the document.** Each is fetched once, its
 *    constructed sheet is adopted (by reference) into every shadow root that
 *    asks for it, and a browser without constructable stylesheets gets the same
 *    text as one `<style>` per root. That is what keeps app A's CSS out of app
 *    B's surface and out of the Desk.
 *
 * Only `.js`/`.mjs`/`.cjs` and `.css` manifest entries are loadable; anything
 * else is skipped rather than guessed at.
 *
 * ## Versioning a reload
 *
 * The feed carries one `revision` fingerprint. Asset URLs are loaded as
 * `…?v=<revision>` so a hot-reloaded app gets a fresh module URL instead of the
 * browser reusing the old module graph. This is a deliberate improvement over
 * the reference loader (which deduped by bare URL and kept the first script
 * forever): the new module can define a different element, and an app that
 * guards `customElements.define` by tag and version gets the new one. A module
 * that calls `define()` unconditionally still throws on a redefinition — the
 * browser reports it and the already-registered element keeps working — so
 * plugin authors must make `define()` idempotent. `resetExtAssets()` (run when
 * the feed provider unmounts) removes the elements this module added.
 */

import type { AppUi } from "@/components/dashboard/model";
import { rawRequest } from "./effects";

export type AssetKind = "script" | "stylesheet";

/** `/plugins/{owner}/asset/{path}` — where the host relays an app's UI asset. */
export function assetUrl(owner: string, path: string): string {
  return `/plugins/${owner}/asset/${path}`;
}

/** The asset's significant path: query string and fragment do not name a file. */
function cleanPath(path: string): string {
  return path.split(/[?#]/)[0] ?? path;
}

/** `"js" | "mjs" | "cjs" | "css"` in any case, or `null` for anything else. */
export function assetKind(path: string): AssetKind | null {
  const tail = cleanPath(path).split("/").pop() ?? "";
  const dot = tail.lastIndexOf(".");
  if (dot <= 0 || dot === tail.length - 1) {
    return null;
  }
  const extension = tail.slice(dot + 1).toLowerCase();
  if (extension === "js" || extension === "mjs" || extension === "cjs") {
    return "script";
  }
  if (extension === "css") {
    return "stylesheet";
  }
  return null;
}

export function isScriptAsset(path: string): boolean {
  return assetKind(path) === "script";
}

export function isStylesheetAsset(path: string): boolean {
  return assetKind(path) === "stylesheet";
}

/** Deduplicated script + stylesheet URLs of every app, in declaration order. */
export function assetUrls(apps: readonly AppUi[]): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const app of apps) {
    for (const path of app.assets ?? []) {
      if (assetKind(path) === null) {
        continue;
      }
      const url = assetUrl(app.owner, path);
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  }
  return urls;
}

/**
 * The stylesheet URLs of `owners`, deduplicated and in declaration order.
 * A `form.view` host adopts the CSS of the app that declares the view; a
 * widget or website page adopts the CSS of its publishing app.
 */
export function stylesheetUrlsForOwners(
  apps: readonly AppUi[],
  owners: readonly string[],
): string[] {
  return assetUrls(apps.filter((app) => owners.includes(app.owner))).filter(isStylesheetAsset);
}

/**
 * Append `?v=<revision>` (or `&v=…`) so a plugin reload fetches a fresh asset.
 * An empty revision (a fixture or the first malformed answer) leaves the URL
 * untouched instead of inventing a version.
 */
export function withRevision(url: string, revision: string): string {
  const value = revision.trim();
  if (value === "") {
    return url;
  }
  // A row URL that already carries a content version (`?v=<hash>`, written by
  // the `Widget` endpoint) keeps it: the row's hash is more precise than the
  // feed-wide revision and rewriting it would defeat the per-row cache key.
  const query = url.includes("?") ? (url.split("?")[1] ?? "") : "";
  if (/(^|&)v=/.test(query)) {
    return url;
  }
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${encodeURIComponent(value)}`;
}

/**
 * A same-origin, absolute path usable as a script/style/iframe URL, or `null`.
 *
 * Only the shape is checked here: a leading `/`, no scheme, no
 * protocol-relative `//host`, no backslash, no control character and no `.` or
 * `..` segment. Callers add their own prefix allowlist (`localWidgetAsset` for
 * widget rows).
 */
export function sameOriginPath(value: string | null | undefined): string | null {
  const url = (value ?? "").trim();
  if (url === "" || !url.startsWith("/") || url.startsWith("//")) {
    return null;
  }
  if (url.includes("://") || url.includes("\\")) {
    return null;
  }
  for (const char of url) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }
  const path = cleanPath(url);
  if (path.split("/").some((segment) => segment === "." || segment === "..")) {
    return null;
  }
  return url;
}

/**
 * A widget row's `code_url`/`style_url`: only `/api/widgets/…` (the canonical
 * per-row endpoint) or `/plugins/…` (the app's own asset route) is loadable.
 * The row is data an administrator can edit, so this is a prefix allowlist, not
 * a blocklist (WEB-02 on the reference side).
 */
export function localWidgetAsset(value: string | null | undefined): string | null {
  const url = sameOriginPath(value);
  if (url === null) {
    return null;
  }
  if (!url.startsWith("/api/widgets/") && !url.startsWith("/plugins/")) {
    return null;
  }
  return url;
}

/* -------------------------------------------------------------------------- */
/* Scripts                                                                    */
/* -------------------------------------------------------------------------- */

const loadedScripts = new Set<string>();
const scriptElements = new Set<HTMLScriptElement>();
const scriptPromises = new Map<string, Promise<void>>();

/** Inject one module script into `document.head`, once per versioned URL.
 *
 * The returned promise settles on `load` or `error`: a failed asset is not a
 * reason to leave every mount empty forever, so callers upgrade whatever the
 * script managed to define and paint an explicit fallback otherwise.
 */
export function loadScript(url: string, revision = ""): Promise<void> {
  if (typeof document === "undefined") {
    return Promise.resolve();
  }
  const versioned = withRevision(url, revision);
  const known = scriptPromises.get(versioned);
  if (known !== undefined) {
    return known;
  }
  const head = document.head;
  if (head === null) {
    return Promise.resolve();
  }
  loadedScripts.add(versioned);
  const script = document.createElement("script");
  script.type = "module";
  script.src = versioned;
  script.dataset.ferrisAsset = "1";
  scriptElements.add(script);
  const pending = new Promise<void>((resolve) => {
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => resolve(), { once: true });
  });
  scriptPromises.set(versioned, pending);
  head.appendChild(script);
  return pending;
}

/** Inject every script of the current manifest and prime every stylesheet. */
export function loadExtAssets(apps: readonly AppUi[], revision = ""): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const url of assetUrls(apps)) {
    if (isScriptAsset(url)) {
      pending.push(loadScript(url, revision));
    } else if (isStylesheetAsset(url)) {
      ensureStylesheet(url, revision);
    }
  }
  return Promise.all(pending).then(() => undefined);
}

/* -------------------------------------------------------------------------- */
/* Shadow-root stylesheets                                                    */
/* -------------------------------------------------------------------------- */

interface CssEntry {
  state: "pending" | "ready" | "failed";
  text?: string;
  sheet?: CSSStyleSheet;
}

interface Wish {
  root: ShadowRoot;
  urls: string[];
}

const cssEntries = new Map<string, CssEntry>();
const wishes: Wish[] = [];

/** Whether this browser can construct and adopt a `CSSStyleSheet`. */
function canConstruct(): boolean {
  return (
    typeof CSSStyleSheet !== "undefined" &&
    typeof CSSStyleSheet.prototype.replaceSync === "function"
  );
}

function sheetFor(text: string): CSSStyleSheet | undefined {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    return sheet;
  } catch {
    return undefined;
  }
}

function sameRoot(a: ShadowRoot, b: ShadowRoot): boolean {
  return a === b;
}

/**
 * Adopt `urls`' stylesheets into `root`, fetching each versioned URL once.
 * Idempotent: the root's wish list is replaced, never appended to, so a
 * re-mount cannot accumulate duplicates.
 */
export function adoptStyles(
  root: ShadowRoot,
  urls: readonly string[],
  revision = "",
): void {
  const versioned = [...new Set(urls.map((url) => withRevision(url, revision)))];
  const existing = wishes.find((wish) => sameRoot(wish.root, root));
  if (existing === undefined) {
    wishes.push({ root, urls: versioned });
  } else {
    existing.urls = versioned;
  }
  applyWish(root, versioned);
  for (const url of versioned) {
    ensureStylesheetVersioned(url);
  }
}

/** Drop the root's wish list and remove the `<style>` fallbacks it owns. */
export function releaseShadowStyles(root: ShadowRoot): void {
  const index = wishes.findIndex((wish) => sameRoot(wish.root, root));
  if (index >= 0) {
    wishes.splice(index, 1);
  }
  for (const style of root.querySelectorAll("style[data-ferris-sheet]")) {
    style.remove();
  }
}

/**
 * Start fetching a manifest stylesheet once. A failed fetch is not retried on
 * every mount; a new feed revision produces a new URL and therefore a retry.
 */
export function ensureStylesheet(url: string, revision = ""): void {
  ensureStylesheetVersioned(withRevision(url, revision));
}

function ensureStylesheetVersioned(url: string): void {
  if (typeof fetch !== "function") {
    return;
  }
  const current = cssEntries.get(url);
  if (current !== undefined) {
    return;
  }
  cssEntries.set(url, { state: "pending" });
  void (async () => {
    try {
      const response = await rawRequest(url, { accept: "text/css" });
      if (!response.ok) {
        cssEntries.set(url, { state: "failed" });
        return;
      }
      const text = await response.text();
      const entry: CssEntry = { state: "ready", text };
      const sheet = canConstruct() ? sheetFor(text) : undefined;
      if (sheet !== undefined) {
        entry.sheet = sheet;
      }
      cssEntries.set(url, entry);
      for (const wish of [...wishes]) {
        if (wish.urls.includes(url)) {
          applyWish(wish.root, wish.urls);
        }
      }
    } catch {
      cssEntries.set(url, { state: "failed" });
    }
  })();
}

/** Re-point `root` at exactly its wanted sheets, dropping stale adoptions. */
function applyWish(root: ShadowRoot, urls: readonly string[]): void {
  for (const style of root.querySelectorAll<HTMLStyleElement>("style[data-ferris-sheet]")) {
    if (!urls.includes(style.dataset.ferrisSheet ?? "")) {
      style.remove();
    }
  }
  const adopted: CSSStyleSheet[] = [];
  const inline: Array<[string, string]> = [];
  for (const url of urls) {
    const entry = cssEntries.get(url);
    if (entry === undefined || entry.state !== "ready") {
      continue;
    }
    if (entry.sheet !== undefined) {
      adopted.push(entry.sheet);
    } else if (entry.text !== undefined) {
      inline.push([url, entry.text]);
    }
  }
  let adoptedApplied = true;
  try {
    root.adoptedStyleSheets = adopted;
  } catch {
    adoptedApplied = false;
  }
  if (!adoptedApplied) {
    // A root that refuses adopted sheets still gets every ready stylesheet as
    // inline text, including the ones that had a constructed sheet above.
    for (const url of urls) {
      const entry = cssEntries.get(url);
      if (
        entry?.text !== undefined &&
        !inline.some(([seen]) => seen === url)
      ) {
        inline.push([url, entry.text]);
      }
    }
  }
  for (const [url, text] of inline) {
    ensureInline(root, url, text);
  }
}

function ensureInline(root: ShadowRoot, url: string, text: string): void {
  if (typeof document === "undefined") {
    return;
  }
  const selector = `style[data-ferris-sheet="${cssAttribute(url)}"]`;
  const existing = root.querySelector(selector);
  if (existing !== null) {
    if (existing.textContent !== text) {
      existing.textContent = text;
    }
    return;
  }
  const style = document.createElement("style");
  style.dataset.ferrisSheet = url;
  style.textContent = text;
  root.appendChild(style);
}

/** Escape a URL for a quoted attribute selector (CSS.escape covers more, but this is enough). */
function cssAttribute(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Remove every script and stylesheet this module added, and forget the caches.
 * Called when the feed provider unmounts (a full reload clears the page
 * anyway; this keeps a remount from stacking old plugin modules).
 */
export function resetExtAssets(): void {
  for (const script of scriptElements) {
    script.remove();
  }
  scriptElements.clear();
  loadedScripts.clear();
  scriptPromises.clear();
  const roots = wishes.map((wish) => wish.root);
  wishes.length = 0;
  for (const root of roots) {
    releaseShadowStyles(root);
  }
  cssEntries.clear();
}

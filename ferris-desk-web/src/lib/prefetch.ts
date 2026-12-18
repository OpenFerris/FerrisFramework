/**
 * Prefetch helpers for navigation.
 *
 * Central chokepoint for warming caches on hover/focus so the actual navigation
 * reuses the in-flight read instead of starting a duplicate request. All network
 * goes through `effects.ts` transport, so CSRF/401 handling stays intact.
 */

import { loadMeta } from "@/lib/meta-cache";
import { loadDoc } from "@/lib/doc-cache";
import { loadDesk } from "@/lib/wasm";
import { fetchWorkspacePage } from "@/lib/workspaces";

/** Warm the metadata cache for a DocType. */
export function prefetchMeta(doctype: string): void {
  const clean = doctype.trim();
  if (clean === "") return;
  void loadMeta(clean);
}

/** Warm the workspace binding a `/desk/workspace/{name}` route needs. */
export function prefetchWorkspace(name: string): void {
  const clean = name.trim();
  if (clean === "") return;
  void fetchWorkspacePage(clean);
}

/** Warm the wasm artifact for a feature. */
export function prefetchDesk(feature: "form" | "list"): void {
  void loadDesk(feature);
}

/** Warm the document cache for a (doctype, name) pair. */
export function prefetchDocument(doctype: string, name: string, single: boolean): void {
  const clean = doctype.trim();
  if (clean === "") return;
  void loadMeta(clean);
  void loadDoc(clean, name.trim(), single);
  void loadDesk("form");
}

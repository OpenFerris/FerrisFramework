/**
 * The caller's granted custom permissions for one DocType.
 *
 * `requires` may name a `Permission Type` (`custom:approve`, exposed to the
 * rule language as `doc.custom_permissions`), but the session payload does not
 * carry the grants. `GET /api/doctype/permissions/{doctype}` is the one
 * endpoint that resolves them, so an action's affordance reads it once per
 * DocType. The server still re-authorizes every call: this only decides
 * whether the row is offered.
 */

import { createEffect, createSignal, type Accessor } from "solid-js";

import { apiGet } from "@/lib/effects";

interface CustomPermissionEntry {
  perm_type?: unknown;
  granted?: unknown;
}

/** The wire names that are actually granted, comma-separated for `rules`. */
export function grantedPermissionNames(body: unknown): string {
  if (body === null || typeof body !== "object") {
    return "";
  }
  const custom = (body as { custom?: unknown }).custom;
  if (!Array.isArray(custom)) {
    return "";
  }
  return (custom as CustomPermissionEntry[])
    .flatMap((entry) => {
      if (entry === null || typeof entry !== "object") {
        return [];
      }
      return entry.granted === true && typeof entry.perm_type === "string"
        ? [entry.perm_type]
        : [];
    })
    .join(",");
}

/**
 * Fetch the grants for `doctype` and keep them while the DocType stays the
 * same. A failed request is an empty list (fail-closed for the affordance),
 * never a thrown error: the server is the authority.
 */
export function useCustomPermissions(
  doctype: Accessor<string | undefined>,
): Accessor<string> {
  const [granted, setGranted] = createSignal("");

  createEffect(
    () => doctype(),
    (current) => {
      if (current === undefined || current.trim() === "") {
        setGranted("");
        return;
      }
      void apiGet(`/api/doctype/permissions/${encodeURIComponent(current)}`).then(
        (outcome) => {
          if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
            setGranted("");
            return;
          }
          setGranted(grantedPermissionNames(outcome.body));
        },
      );
    },
  );

  return granted;
}

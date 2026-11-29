/**
 * The 401 decision, pure so it is testable without a browser or a session.
 *
 * `src/app/session.tsx` no longer trusts the first 401 it sees: a stale
 * keep-alive, a proxy or a request that outlived its session can answer 401
 * while the user is still signed in. It revalidates once with
 * `probeSession()` and asks this function what to do with the answer.
 */

import type { SessionProbe } from "./session";

export type ExpiryDecision =
  /** The probe still knows a user: the 401 was transient, keep the page. */
  | "ignore"
  /** A signed-in user whose session is gone: raise the relogin dialog. */
  | "expired"
  /** Nobody is signed in: let the route guard take the visitor to `/login`. */
  | "anonymous";

/**
 * Decide what one revalidated probe means for the current view.
 *
 * `signedIn` is the state after the probe resolves, not the state at 401 time:
 * a sign-out that raced the probe must not reopen an expiry dialog.
 */
export function expiryDecision(probe: SessionProbe, signedIn: boolean): ExpiryDecision {
  if (!signedIn) {
    return "anonymous";
  }
  if (probe.kind === "authenticated") {
    return "ignore";
  }
  // `anonymous` and `offline` are both "we cannot prove the session is alive".
  // The signed-in page stays mounted so an open form is not lost, and the
  // relogin dialog owns the recovery.
  return "expired";
}

/** Convenience for callers that only care about the dialog. */
export function shouldExpire(probe: SessionProbe, signedIn: boolean): boolean {
  return expiryDecision(probe, signedIn) === "expired";
}

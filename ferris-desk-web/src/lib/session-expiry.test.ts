import { describe, expect, it } from "vitest";

import type { WebUser } from "@/app/types";
import type { SessionProbe } from "./session";
import { expiryDecision, shouldExpire } from "./session-expiry";

const ada: WebUser = {
  id: "ada@example.com",
  email: "ada@example.com",
  full_name: "Ada",
  username: "ada",
  roles: ["System Manager"],
  user_type: "user",
  language: null,
};

const authenticated: SessionProbe = { kind: "authenticated", user: ada, welcome: null };

describe("expiryDecision", () => {
  it("ignores a 401 the probe proves transient", () => {
    expect(expiryDecision(authenticated, true)).toBe("ignore");
    expect(shouldExpire(authenticated, true)).toBe(false);
  });

  it("expires a signed-in session the probe no longer knows", () => {
    expect(expiryDecision({ kind: "anonymous" }, true)).toBe("expired");
    expect(shouldExpire({ kind: "anonymous" }, true)).toBe(true);
  });

  it("treats an unreachable probe as expired rather than guessing", () => {
    // Offline means "cannot prove the session is alive"; the open form stays
    // mounted and the relogin dialog owns the recovery.
    expect(expiryDecision({ kind: "offline", message: "Failed to fetch" }, true)).toBe(
      "expired",
    );
  });

  it("sends a guest to the route guard instead of the dialog", () => {
    expect(expiryDecision({ kind: "anonymous" }, false)).toBe("anonymous");
    expect(expiryDecision(authenticated, false)).toBe("anonymous");
    expect(shouldExpire(authenticated, false)).toBe(false);
  });
});

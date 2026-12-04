import { describe, expect, it } from "vitest";

import { grantedPermissionNames } from "./custom-permissions";

describe("grantedPermissionNames", () => {
  it("keeps only the granted permission types", () => {
    expect(
      grantedPermissionNames({
        custom: [
          { perm_type: "approve", granted: true },
          { perm_type: "verify", granted: false },
          { perm_type: "close", granted: true },
        ],
      }),
    ).toBe("approve,close");
  });

  it("is empty for a missing, malformed or anonymous payload", () => {
    expect(grantedPermissionNames(null)).toBe("");
    expect(grantedPermissionNames({})).toBe("");
    expect(grantedPermissionNames({ custom: "approve" })).toBe("");
    expect(grantedPermissionNames({ custom: [{ perm_type: 1, granted: true }] })).toBe("");
  });
});

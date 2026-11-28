/**
 * The pure parsers behind the User Permission card.
 *
 * The server is the authority; these functions only decide what a malformed
 * payload may paint. A row with no `user`, `allow` or `for_value` cannot name
 * a policy and is dropped; a user with no name cannot be selected.
 */

import { describe, expect, it } from "vitest";

import {
  parseDeskUsers,
  parseUserPermissionRules,
  permissionRuleKey,
} from "./user-permissions-model";

describe("parseUserPermissionRules", () => {
  it("keeps the stored key and flags", () => {
    const rules = parseUserPermissionRules([
      {
        user: "u1",
        allow: "Customer",
        for_value: "CUST-A",
        applicable_for: "Sales Order",
        apply_to_all_doctypes: false,
        hide_descendants: true,
      },
    ]);
    expect(rules).toHaveLength(1);
    expect(permissionRuleKey(rules[0]!)).toBe("u1\u0000Customer\u0000CUST-A");
    expect(rules[0]!.applicable_for).toBe("Sales Order");
    expect(rules[0]!.hide_descendants).toBe(true);
  });

  it("drops rows that cannot name a policy and treats absent flags as false", () => {
    const rules = parseUserPermissionRules([
      { user: "", allow: "Customer", for_value: "CUST-A" },
      { user: "u1", allow: "", for_value: "CUST-A" },
      { user: "u1", allow: "Customer", for_value: "" },
      { user: "u2", allow: "Customer", for_value: "CUST-B" },
      "not-a-rule",
    ]);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.user).toBe("u2");
    expect(rules[0]!.applicable_for).toBeNull();
    expect(rules[0]!.apply_to_all_doctypes).toBe(false);
    expect(rules[0]!.hide_descendants).toBe(false);
  });

  it("takes an empty or non-array body as no rules", () => {
    expect(parseUserPermissionRules(null)).toEqual([]);
    expect(parseUserPermissionRules({ data: [] })).toEqual([]);
  });
});

describe("parseDeskUsers", () => {
  it("labels with full name, then email, then the id", () => {
    const users = parseDeskUsers({
      data: [
        { name: "u1", full_name: "Ada", email: "ada@example.com" },
        { name: "u2", full_name: "", email: "grace@example.com" },
        { name: "u3" },
      ],
    });
    expect(users.map((user) => user.label)).toEqual([
      "Ada",
      "grace@example.com",
      "u3",
    ]);
    expect(users[0]!.name).toBe("u1");
  });

  it("drops nameless and duplicate rows", () => {
    const users = parseDeskUsers([
      { name: "" },
      { name: "u1", full_name: "Ada" },
      { name: "u1", full_name: "Ada again" },
    ]);
    expect(users).toHaveLength(1);
    expect(users[0]!.label).toBe("Ada");
  });

  it("takes a malformed body as an empty catalogue", () => {
    expect(parseDeskUsers(null)).toEqual([]);
    expect(parseDeskUsers({ data: null })).toEqual([]);
  });
});

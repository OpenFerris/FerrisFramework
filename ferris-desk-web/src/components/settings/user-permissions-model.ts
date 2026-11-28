/**
 * The `User Permission` wire shapes, parsed once so the card never trusts a
 * malformed payload.
 *
 * The server (`ferris-api::router::user_permissions`) answers with the stored
 * rule: `user`, `allow`, `for_value`, `applicable_for` and the two flags. The
 * natural key is `(user, allow, for_value)` — the same key the store updates —
 * so the row id used by the list is derived here, not invented per render.
 */

export interface UserPermissionRule {
  /** `User.name` (an id, not an email). */
  user: string;
  /** The `DocType` whose values are allowed. */
  allow: string;
  /** The one allowed value of `allow`. */
  for_value: string;
  /** The `DocType` narrowed when the rule is scoped to one, if any. */
  applicable_for: string | null;
  apply_to_all_doctypes: boolean;
  hide_descendants: boolean;
}

/** One selectable user, resolved from the `User` list. */
export interface DeskUser {
  /** `User.name`, the value a rule stores. */
  name: string;
  /** `full_name`, or the email when it is empty. */
  label: string;
  email: string;
}

export interface UserPermissionInput {
  user: string;
  allow: string;
  for_value: string;
  /** Preserved when the screen re-submits an existing natural key. */
  applicable_for?: string | null;
  apply_to_all_doctypes?: boolean;
  hide_descendants?: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function optionalText(value: unknown): string | null {
  const trimmed = text(value).trim();
  return trimmed === "" ? null : trimmed;
}

/** The natural key, stable across a re-read of the same rule. */
export function permissionRuleKey(rule: UserPermissionRule): string {
  return `${rule.user}\u0000${rule.allow}\u0000${rule.for_value}`;
}

/** The list endpoint's body, with malformed rows dropped. */
export function parseUserPermissionRules(value: unknown): UserPermissionRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: UserPermissionRule[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const user = text(entry.user).trim();
    const allow = text(entry.allow).trim();
    const forValue = text(entry.for_value).trim();
    if (user === "" || allow === "" || forValue === "") {
      continue;
    }
    rules.push({
      user,
      allow,
      for_value: forValue,
      applicable_for: optionalText(entry.applicable_for),
      apply_to_all_doctypes: flag(entry.apply_to_all_doctypes),
      hide_descendants: flag(entry.hide_descendants),
    });
  }
  rules.sort((left, right) =>
    permissionRuleKey(left).localeCompare(permissionRuleKey(right)),
  );
  return rules;
}

/**
 * The `User` list envelope (`{ data: [...] }`), projected to the two fields the
 * picker needs. A malformed or empty payload is an empty catalogue, never a
 * crash; the card shows the server's message separately.
 */
export function parseDeskUsers(value: unknown): DeskUser[] {
  const rows = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value.data)
      ? value.data
      : [];
  const users: DeskUser[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) {
      continue;
    }
    const name = text(row.name).trim();
    if (name === "" || seen.has(name)) {
      continue;
    }
    const fullName = text(row.full_name).trim();
    const email = text(row.email).trim();
    const label = fullName !== "" ? fullName : email !== "" ? email : name;
    seen.add(name);
    users.push({ name, label, email });
  }
  users.sort((left, right) => left.label.localeCompare(right.label));
  return users;
}

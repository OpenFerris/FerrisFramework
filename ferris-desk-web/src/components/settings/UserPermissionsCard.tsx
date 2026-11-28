/**
 * Settings -> Permissions: the User Permission editor.
 *
 * A `User Permission` narrows one account to one value of a linked `DocType`
 * ("this clerk sees only Customer A"). The document engine already enforces
 * the stored rows on every read and write (`ferris-document`'s permission
 * pass); this card only manages them through the admin API
 * (`/api/authz/user-permissions`), which republishes the runtime snapshot on
 * every accepted write.
 *
 * The caller's roles gate the controls, exactly like the DocType's own
 * permission: System Manager or Administrator may pick a user, add and remove
 * rules; anybody else only sees their own rules and is told why the controls
 * are disabled. The card performs no policy check of its own beyond that — the
 * server validates the link targets (user and DocType), the natural key and
 * the flags, and its message is what the screen shows.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { useSession } from "@/app/session";
import { t, tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input, Select } from "@/components/ui/input";

import {
  deleteUserPermission,
  loadDeskUsers,
  loadUserPermissions,
  saveUserPermission,
} from "./user-permissions-api";
import {
  permissionRuleKey,
  type DeskUser,
  type UserPermissionRule,
} from "./user-permissions-model";
import {
  DocTypeSelect,
  Feedback,
  LoadingBlock,
  SettingsField,
  SettingsPanel,
} from "./Section";

export function UserPermissionsCard(props: { catalogue: string[] }) {
  const session = useSession();
  const roles = (): readonly string[] => session.user()?.roles ?? [];
  const isAdmin = createMemo(
    () => roles().includes("System Manager") || roles().includes("Administrator"),
  );
  const ownId = (): string => session.user()?.id ?? "";

  const [users, setUsers] = createSignal<DeskUser[]>([]);
  const [usersError, setUsersError] = createSignal<string | null>(null);
  const [selectedUser, setSelectedUser] = createSignal("");
  const [rules, setRules] = createSignal<UserPermissionRule[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [allow, setAllow] = createSignal("");
  const [forValue, setForValue] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [deleting, setDeleting] = createSignal<string | null>(null);

  const readUsers = async (): Promise<void> => {
    setUsersError(null);
    const result = await loadDeskUsers();
    if (!result.ok) {
      setUsers([]);
      setUsersError(result.message);
      return;
    }
    setUsers(result.value);
    if (!isAdmin()) {
      // A non-admin may only read their own rules; the server refuses any
      // other user, so the picker is never shown to them.
      setSelectedUser(ownId());
    }
  };

  const readRules = async (target: string): Promise<void> => {
    const requested = target.trim();
    if (requested === "") {
      setRules(null);
      return;
    }
    setLoading(true);
    setError(null);
    const result = await loadUserPermissions(requested);
    setLoading(false);
    // The picker can move on while the read is in flight; a slow answer for
    // the previous user must not overwrite the new selection.
    if (selectedUser().trim() !== requested) {
      return;
    }
    if (!result.ok) {
      setRules(null);
      setError(result.message);
      return;
    }
    setRules(result.value);
  };

  onSettled(() => {
    void (async () => {
      if (!isAdmin()) {
        setSelectedUser(ownId());
        await readRules(ownId());
        return;
      }
      await readUsers();
    })();
  });

  const add = async (): Promise<void> => {
    const target = selectedUser().trim();
    if (target === "") {
      setError(t("views.userperm.need_user"));
      return;
    }
    const doctype = allow().trim();
    if (doctype === "") {
      setError(t("views.userperm.need_doctype"));
      return;
    }
    const value = forValue().trim();
    if (value === "") {
      setError(t("views.userperm.need_value"));
      return;
    }
    // Re-submitting an existing natural key is an update in the store. Send
    // the flags the rule already has so re-adding it cannot silently clear a
    // scope this screen does not edit.
    const existing = rules()?.find(
      (rule) =>
        rule.user === target && rule.allow === doctype && rule.for_value === value,
    );
    setSaving(true);
    setError(null);
    setNotice(null);
    const result = await saveUserPermission({
      user: target,
      allow: doctype,
      for_value: value,
      applicable_for: existing?.applicable_for ?? null,
      apply_to_all_doctypes: existing?.apply_to_all_doctypes ?? false,
      hide_descendants: existing?.hide_descendants ?? false,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setForValue("");
    setNotice(t("views.userperm.saved"));
    await readRules(target);
  };

  const remove = async (rule: UserPermissionRule): Promise<void> => {
    if (!isAdmin() || deleting() !== null) {
      return;
    }
    const key = permissionRuleKey(rule);
    setDeleting(key);
    setError(null);
    setNotice(null);
    const result = await deleteUserPermission(rule);
    setDeleting(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(t("views.userperm.deleted"));
    await readRules(rule.user);
  };

  const scopeOf = (rule: UserPermissionRule): string => {
    if (rule.applicable_for !== null && rule.applicable_for !== "") {
      return rule.applicable_for;
    }
    if (rule.apply_to_all_doctypes) {
      return t("views.userperm.scope_all");
    }
    return t("views.userperm.scope_plain", [["allow", rule.allow]]);
  };

  const retry = (): void => {
    if (selectedUser().trim() !== "") {
      void readRules(selectedUser());
      return;
    }
    if (isAdmin()) {
      void readUsers();
    }
  };

  const idle = createMemo(
    () => !loading() && selectedUser().trim() === "" && rules() === null,
  );

  return (
    <SettingsPanel
      title={t("views.userperm.title")}
      description={t("views.userperm.description")}
    >
      <Show when={!isAdmin()}>
        <Feedback kind="warning" message={t("views.userperm.disabled")} />
      </Show>

      <Show when={isAdmin()}>
        <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
          <SettingsField
            id="userperm-user"
            class="w-full sm:w-80"
            label={t("views.userperm.user_label")}
            hint={
              usersError() !== null
                ? tOr("views.userperm.error_load_users", "Could not load the user list.")
                : undefined
            }
          >
            <Select
              id="userperm-user"
              class="h-8"
              value={selectedUser()}
              disabled={users().length === 0}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setSelectedUser(next);
                setRules(null);
                setError(null);
                setNotice(null);
                void readRules(next);
              }}
            >
              <option value="">{t("views.userperm.choose_user")}</option>
              <For each={users()}>
                {(user) => <option value={user.name}>{user.label}</option>}
              </For>
            </Select>
          </SettingsField>

          <Button
            variant="outline"
            size="sm"
            disabled={users().length === 0 || loading()}
            onClick={() => void readUsers()}
          >
            {t("views.userperm.load")}
          </Button>
        </div>
      </Show>

      <Show when={usersError() !== null}>
        <Feedback kind="error" message={usersError()} />
        <div>
          <Button variant="outline" size="sm" onClick={() => void readUsers()}>
            {t("views.userperm.load")}
          </Button>
        </div>
      </Show>

      <Show when={loading()}>
        <LoadingBlock lines={4} label={t("views.userperm.loading")} />
      </Show>

      <Feedback kind="error" message={error()} />
      <Show when={error() !== null}>
        <div>
          <Button variant="outline" size="sm" disabled={loading()} onClick={retry}>
            {t("views.userperm.load")}
          </Button>
        </div>
      </Show>
      <Feedback kind="success" message={notice()} />

      <Show when={idle()}>
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{t("views.userperm.idle_title")}</EmptyTitle>
            <EmptyDescription>{t("views.userperm.idle_description")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Show>

      <Show when={rules()}>
        {(current) => (
          <Show
            when={current().length > 0}
            fallback={
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>{t("views.userperm.empty_title")}</EmptyTitle>
                  <EmptyDescription>{t("views.userperm.empty_description")}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            }
          >
            <div
              class="w-full overflow-x-auto"
              role="region"
              aria-label={t("views.userperm.table_aria")}
              tabindex={0}
            >
              <table class="w-full min-w-[640px] border-collapse text-sm">
                <thead class="bg-muted/40">
                  <tr class="border-b border-border">
                    <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                      {t("views.userperm.col_allow")}
                    </th>
                    <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                      {t("views.userperm.col_value")}
                    </th>
                    <th scope="col" class="px-3 py-2 text-left font-semibold text-foreground">
                      {t("views.userperm.col_scope")}
                    </th>
                    <th scope="col" class="px-3 py-2 text-right font-semibold text-foreground">
                      {t("views.userperm.col_actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <For each={current()}>
                    {(rule) => (
                      <tr class="border-b border-border last:border-0">
                        <th
                          scope="row"
                          class="px-3 py-2 text-left font-medium whitespace-nowrap text-foreground"
                        >
                          {rule.allow}
                        </th>
                        <td class="px-3 py-2 text-foreground">{rule.for_value}</td>
                        <td class="px-3 py-2 text-muted-foreground">
                          {scopeOf(rule)}
                          <Show when={rule.hide_descendants}>
                            <span class="ml-2 text-xs">
                              {tOr("views.userperm.tree_badge", "Includes tree descendants")}
                            </span>
                          </Show>
                        </td>
                        <td class="px-3 py-2 text-right">
                          <Button
                            variant="destructive"
                            size="xs"
                            disabled={!isAdmin() || deleting() !== null}
                            aria-label={tOr(
                              "views.userperm.remove_aria",
                              "Remove the {allow} permission for {value}",
                              [
                                ["allow", rule.allow],
                                ["value", rule.for_value],
                              ],
                            )}
                            onClick={() => void remove(rule)}
                          >
                            {deleting() === permissionRuleKey(rule)
                              ? t("views.userperm.removing")
                              : t("views.userperm.remove")}
                          </Button>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Show>
        )}
      </Show>

      <div class="grid gap-3 border-t border-border pt-4 sm:grid-cols-3 sm:items-end">
        <SettingsField
          id="userperm-allow"
          label={t("views.userperm.allow_label")}
          hint={props.catalogue.length === 0 ? t("views.userperm.need_catalogue") : undefined}
        >
          <DocTypeSelect
            id="userperm-allow"
            value={allow()}
            options={props.catalogue}
            disabled={!isAdmin() || saving() || props.catalogue.length === 0}
            onChange={setAllow}
          />
        </SettingsField>

        <SettingsField
          id="userperm-value"
          label={t("views.userperm.value_label")}
          hint={t("views.userperm.value_placeholder")}
        >
          <Input
            id="userperm-value"
            class="h-8"
            value={forValue()}
            disabled={!isAdmin() || saving()}
            placeholder={t("views.userperm.value_placeholder")}
            onInput={(event) => setForValue(event.currentTarget.value)}
          />
        </SettingsField>

        <div class="flex items-end">
          <Button
            variant="default"
            size="sm"
            disabled={!isAdmin() || saving() || selectedUser().trim() === ""}
            onClick={() => void add()}
          >
            {saving() ? t("views.userperm.adding") : t("views.userperm.add")}
          </Button>
        </div>
      </div>
    </SettingsPanel>
  );
}

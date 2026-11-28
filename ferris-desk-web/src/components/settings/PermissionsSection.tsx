/**
 * Settings -> Permissions: the DocPerm matrix, custom permission types and the
 * User Permission catalogue.
 *
 * `RolePermissionsCard` comes first (the DocPerm matrix), then
 * `CustomPermissionsCard` (permission types and grants). User Permission is an
 * ordinary DocType with a list and a form, so the third surface is a link to
 * those records instead of a second editor over the same table: the generic
 * form owns validation, the engine runs the same `BeforeValidate` hook and the
 * snapshot refresh, and there is only one write path to maintain.
 */

import { createSignal, onSettled, Show } from "solid-js";

import { useSession } from "@/app/session";
import { t } from "@/app/text";
import { Button } from "@/components/ui/button";

import { fetchDeskCatalogue } from "./api";
import { CustomPermissionsCard } from "./CustomPermissions";
import { RolePermissionsCard } from "./RolePermissions";
import { Feedback, SettingsPanel } from "./Section";

export default function PermissionsSection() {
  const session = useSession();
  const [catalogue, setCatalogue] = createSignal<string[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const isAdmin = (): boolean => {
    const roles = session.user()?.roles ?? [];
    return roles.includes("System Manager") || roles.includes("Administrator");
  };

  onSettled(() => {
    void (async () => {
      const result = await fetchDeskCatalogue();
      if (result.ok) {
        setCatalogue(result.value.doctypes);
      } else {
        setError(result.message);
      }
    })();
  });

  return (
    <div class="flex flex-col gap-4">
      <Show when={error()}>
        {(message) => <Feedback kind="warning" message={message()} />}
      </Show>
      <RolePermissionsCard catalogue={catalogue()} />
      <CustomPermissionsCard catalogue={catalogue()} />
      <SettingsPanel
        title={t("views.userperm.title")}
        description={t("views.userperm.description")}
      >
        <Show when={!isAdmin()}>
          <Feedback kind="warning" message={t("views.userperm.admin_only")} />
        </Show>
        <p class="text-sm text-muted-foreground">
          {t("views.userperm.doctype_description")}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button as="a" href="/desk/Users/User Permission">
            {t("views.userperm.open_list")}
          </Button>
          <Show when={isAdmin()}>
            <Button
              as="a"
              variant="outline"
              href="/desk/Users/User Permission/new"
            >
              {t("views.userperm.open_new")}
            </Button>
          </Show>
        </div>
      </SettingsPanel>
    </div>
  );
}

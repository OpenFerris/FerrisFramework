/**
 * Settings -> Permissions: all three permission surfaces.
 *
 * `RolePermissionsCard` comes first (the DocPerm matrix), then
 * `CustomPermissionsCard` (permission types and grants), then
 * `UserPermissionsCard` (the per-user value restrictions the engine applies on
 * every read and write). The first two read the same DocType catalogue, fetched
 * once here from `/api/desk-layout`, so the pickers cannot disagree and the
 * page opens with a single catalogue request.
 */

import { createSignal, onSettled, Show } from "solid-js";

import { fetchDeskCatalogue } from "./api";
import { CustomPermissionsCard } from "./CustomPermissions";
import { RolePermissionsCard } from "./RolePermissions";
import { Feedback } from "./Section";
import { UserPermissionsCard } from "./UserPermissionsCard";

export default function PermissionsSection() {
  const [catalogue, setCatalogue] = createSignal<string[]>([]);
  const [error, setError] = createSignal<string | null>(null);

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
      <UserPermissionsCard catalogue={catalogue()} />
    </div>
  );
}

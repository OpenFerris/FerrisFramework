/**
 * Settings -> Permissions: both permission surfaces, in the Leptos order.
 *
 * `RolePermissionsCard` comes first (the DocPerm matrix), then
 * `CustomPermissionsCard` (permission types and grants). Both read the same
 * DocType catalogue, fetched once here from `/api/desk-layout`, so the two
 * pickers cannot disagree and the page opens with a single catalogue request.
 */

import { createSignal, onSettled, Show } from "solid-js";

import { fetchDeskCatalogue } from "./api";
import { CustomPermissionsCard } from "./CustomPermissions";
import { RolePermissionsCard } from "./RolePermissions";
import { Feedback } from "./Section";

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
    </div>
  );
}

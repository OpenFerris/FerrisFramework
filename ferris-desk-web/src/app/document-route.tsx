/**
 * The document half of `/desk/:module/:doctype/:name`.
 *
 * A document opens either the metadata form or a dashboard backed by that
 * document (`ferris-web/src/views/doc_route.rs`): the metadata's `view` decides,
 * and the decision has to be made *before* mounting the page because both own
 * their own load. This component fetches that one flag and hands the route to
 * the page that owns it; everything else (loading, error, missing metadata) is
 * left to the page, which already renders those states.
 *
 * `FormPage` fetches the metadata again. That is one extra GET per document
 * open; the alternative is threading a `DynMeta` through both pages, which
 * would make the dispatch a second owner of the form's metadata. Metadata is
 * cached by the browser and the cost is a single small request.
 */

import { useParams } from "@solidjs/router";
import { createResource, lazy, Show } from "solid-js";

import { Skeleton } from "@/components/ui/skeleton";
import { isDashboardMeta } from "@/lib/dashboard";
import { apiGet } from "@/lib/effects";
const DashboardDocPage = lazy(() => import("@/pages/DashboardDocPage"));
const FormPage = lazy(() => import("@/pages/FormPage"));

async function loadMeta(doctype: string | undefined): Promise<unknown> {
  if (doctype === undefined || doctype === "") {
    return null;
  }
  const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    // A failed read is the form's error to report; `null` means "not a
    // dashboard", never "no such document".
    return null;
  }
  return outcome.body;
}

export default function DocumentRoute() {
  const params = useParams();
  const [meta] = createResource(() => params.doctype, loadMeta);

  return (
    <Show
      when={meta() !== undefined}
      fallback={
        <div class="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4">
          <Skeleton class="h-8 w-56" />
          <Skeleton class="h-4 w-full" />
          <Skeleton class="h-4 w-3/4" />
        </div>
      }
    >
      <Show when={isDashboardMeta(meta())} fallback={<FormPage />}>
        <DashboardDocPage />
      </Show>
    </Show>
  );
}

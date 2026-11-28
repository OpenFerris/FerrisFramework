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
 * `FormPage` asks for the same metadata through `lib/meta-cache`; the cache
 * shares the body and any in-flight read, so a document open still costs one
 * metadata GET, not two.
 */

import { useParams } from "@solidjs/router";
import { createMemo, lazy, Loading, Show } from "solid-js";

import { Skeleton } from "@/components/ui/skeleton";
import { isDashboardMeta } from "@/lib/dashboard";
import { loadMeta } from "@/lib/meta-cache";
const DashboardDocPage = lazy(() => import("@/pages/DashboardDocPage"));
const FormPage = lazy(() => import("@/pages/FormPage"));

export default function DocumentRoute() {
  const params = useParams();
  // Solid 2 replaces `createResource` with an async memo: the read suspends
  // inside the `Loading` boundary and resolves to the metadata object.
  const meta = createMemo(() => loadMeta(params.doctype ?? ""));

  return (
    <Loading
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
    </Loading>
  );
}

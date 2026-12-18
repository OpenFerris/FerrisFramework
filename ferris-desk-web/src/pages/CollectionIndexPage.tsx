/**
 * `/desk/:module/:doctype`: the DocType's collection index.
 *
 * The index has no view of its own; it opens the view the account last used
 * for this DocType, or the declared `default_view`, and falls back to the
 * list. Explicit view routes (`…/list`, `…/calendar`, …) never pass here, so
 * switching views is never redirected back to the remembered one.
 */

import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { createEffect, lazy, Show } from "solid-js";

import { useCollectionIndex } from "@/app/collection-index";
import { PageLoading } from "@/components/ui/page";
import { collectionViewRoute } from "@/lib/list-views";

const ListPage = lazy(() => import("./ListPage"));

export default function CollectionIndexPage() {
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const doctype = () => params.doctype ?? "";
  const target = useCollectionIndex(doctype);
  let redirectedTo: string | null = null;

  createEffect(
    () => {
      const view = target.view();
      const module = params.module ?? "";
      const type = doctype().trim();
      if (view === null || view === "list" || module === "" || type === "") {
        return null;
      }
      return `${collectionViewRoute(view, module, type)}${location.search}${location.hash}`;
    },
    (href) => {
      if (href === null) {
        redirectedTo = null;
        return;
      }
      if (href === redirectedTo) {
        return;
      }
      redirectedTo = href;
      navigate(href, { replace: true });
    },
  );

  return (
    <Show
      when={target.view() === "list"}
      fallback={
        <div class="p-4" role="status" aria-live="polite">
          <PageLoading lines={3} />
        </div>
      }
    >
      <ListPage />
    </Show>
  );
}

/**
 * `<WebsitePage>`: an app-declared website route (`website.routes`).
 *
 * The Desk matches the path with `resolvePluginRoute` and hands the winning
 * `{ owner, route }` here. The page's element is mounted into an open shadow
 * root with the declaring app's CSS, exactly like the `form.view` host; the host
 * paints a real fallback when the app never defines it instead of leaving a
 * blank full-page hole.
 *
 * `route.type` is exposed as `data-type` so a `bare` page (no sidebar/top bar)
 * still knows which contract it was mounted under; the chrome decision itself
 * is `declaredBarePath` in `lib/plugin-routes.ts`, read by the shell.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { t, tOr } from "@/app/text";
import type { WebsiteRoute } from "@/components/dashboard/model";
import { adoptStyles, stylesheetUrlsForOwners } from "@/lib/ext-assets";
import {
  componentTag,
  disposeSlot,
  mountContainer,
  shadowRootOf,
  waitForElement,
} from "@/lib/ext-mount";
import { useUiFeed } from "@/lib/ui-feed";
import { Button } from "@/components/ui/button";

export interface WebsitePageProps {
  /** App that published the route. */
  owner: string;
  /** The route declaration that matched the current path. */
  route: WebsiteRoute;
}

export function WebsitePage(props: WebsitePageProps): JSX.Element {
  const feed = useUiFeed();
  let anchor: HTMLDivElement | undefined;
  let generation = 0;

  const [failed, setFailed] = createSignal<string | null>(null);
  const [retry, setRetry] = createSignal(0);

  const signature = createMemo(() =>
    [
      feed.revision(),
      props.owner,
      props.route.path,
      props.route.component,
      props.route.type,
      retry(),
    ].join("|"),
  );

  createEffect(signature, () => {
    if (anchor === undefined) {
      return;
    }
    const mine = ++generation;
    const anchorNode = anchor;
    setFailed(null);

    const component = props.route.component.trim();
    if (component === "") {
      setFailed(t("components.error.no_runtime"));
      return;
    }
    if (component === "iframe") {
      // A website route has no `props` in the contract, so there is no `src`
      // to build a same-origin frame from. Refuse explicitly instead of
      // mounting `<ferris-iframe>` and pretending it is an iframe.
      setFailed(
        tOr(
          "components.ext.feed_format_error",
          "The extensions catalogue arrived in an unexpected format.",
        ),
      );
      return;
    }

    void (async () => {
      const tag = componentTag(component);
      const defined = await waitForElement(tag);
      if (generation !== mine) {
        return;
      }
      if (!defined) {
        setFailed(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
            [["tag", tag]],
          ),
        );
        return;
      }

      const shadow = shadowRootOf(anchorNode);
      if (shadow === null) {
        setFailed(t("components.ext.feed_format_error"));
        return;
      }
      const container = mountContainer(shadow);
      let child = container.firstChild;
      while (child !== null) {
        container.removeChild(child);
        child = container.firstChild;
      }
      adoptStyles(
        shadow,
        stylesheetUrlsForOwners(feed.apps(), [props.owner]),
        feed.revision(),
      );

      try {
        const element = document.createElement(tag);
        element.setAttribute("data-path", props.route.path);
        element.setAttribute("data-component", component);
        element.setAttribute("data-owner", props.owner);
        element.setAttribute("data-type", props.route.type);
        container.appendChild(element);
      } catch {
        setFailed(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
            [["tag", tag]],
          ),
        );
      }
    })();
  });

  onCleanup(() => {
    generation += 1;
    if (anchor !== undefined) {
      disposeSlot(anchor);
    }
  });

  return (
    <div class="flex h-full min-h-0 flex-col">
      <Show when={failed()}>
        {(message) => (
          <div class="p-4">
            <div
              class="rounded-md border border-dashed p-3 text-xs text-destructive"
              role="alert"
              data-route={props.route.path}
            >
              <p>{message()}</p>
              <Button
                variant="outline"
                size="sm"
                class="mt-2"
                onClick={() => setRetry((value) => value + 1)}
              >
                {t("views.common.retry")}
              </Button>
            </div>
          </div>
        )}
      </Show>
      <div
        ref={anchor}
        class="h-full min-h-0"
        data-route={props.route.path}
        data-type={props.route.type}
        hidden={failed() !== null}
      />
    </div>
  );
}

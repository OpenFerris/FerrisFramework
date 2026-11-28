/**
 * `<CodeWidget>`: one plugin dashboard widget whose body is a custom element
 * loaded from the `Widget` DocType's stored module.
 *
 * The module and stylesheet URLs come from the row, so they are treated as
 * **data**: only a same-origin path under `/api/widgets/…` or `/plugins/…` is
 * loaded (`localWidgetAsset`), with no scheme, no protocol-relative form, no
 * backslash, no control character and no `.`/`..` segment. The row is an
 * administrator-only document, but the reader applies its own gate anyway
 * (WEB-02 on the reference side).
 *
 * A widget with no code, a refused URL, or an element the app never defines
 * renders an explicit, host-styled fallback naming the reference. It never
 * mounts `<ferris-iframe>` pretending to be a widget and never leaves a
 * silent hole; an `iframe` component is only implemented for the declared
 * `form.view` extension.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { t, tOr } from "@/app/text";
import {
  adoptStyles,
  loadExtAssets,
  loadScript,
  localWidgetAsset,
  stylesheetUrlsForOwners,
} from "@/lib/ext-assets";
import {
  componentTag,
  disposeSlot,
  mountContainer,
  shadowRootOf,
  waitForElement,
} from "@/lib/ext-mount";
import { useUiFeed } from "@/lib/ui-feed";
import { Button } from "@/components/ui/button";

export interface CodeWidgetProps {
  /** Publishing app: owns the shared stylesheet the widget inherits. */
  owner: string;
  /** Reference as declared (`owner.name` or a bare name), mirrored as `data-widget`. */
  reference: string;
  /** Custom element the definition names, without the `ferris-` prefix. */
  component: string;
  /** Host-resolved title, exposed as `data-label`. */
  label: string;
  /** Instance parameter values, sent as `data-params` (JSON array of pairs). */
  params: Array<[string, string]>;
  codeUrl?: string;
  styleUrl?: string;
  /** Instance id, kept on the anchor for the desk's own hooks. */
  instanceId?: string;
  /** Definition kind (`stat`/`chart`/`table`), for the anchor's `data-type`. */
  kind?: string;
}

type Phase = "loading" | "ready" | "error";

export function CodeWidget(props: CodeWidgetProps): JSX.Element {
  const feed = useUiFeed();
  let anchor: HTMLDivElement | undefined;
  let generation = 0;

  const [phase, setPhase] = createSignal<Phase>("loading");
  const [message, setMessage] = createSignal<string | null>(null);
  const [retry, setRetry] = createSignal(0);

  const paramsJson = createMemo(() => JSON.stringify(props.params));
  const signature = createMemo(() =>
    [
      props.owner,
      props.reference,
      props.component,
      props.codeUrl ?? "",
      props.styleUrl ?? "",
      paramsJson(),
      feed.revision(),
      retry(),
    ].join("|"),
  );

  createEffect(signature, () => {
    if (anchor === undefined) {
      return;
    }
    const mine = ++generation;
    const anchorNode = anchor;
    setPhase("loading");
    setMessage(null);

    const component = props.component.trim();
    const codeUrl = localWidgetAsset(props.codeUrl);
    if (component === "" || codeUrl === null) {
      setPhase("error");
      setMessage(
        tOr("views.widget.missing_code", "Widget without code: {reference}", [
          ["reference", props.reference],
        ]),
      );
      return;
    }

    const revision = feed.revision();
    loadExtAssets(feed.apps(), revision);
    loadScript(codeUrl, revision);

    void (async () => {
      const tag = componentTag(component);
      const defined = await waitForElement(tag);
      if (generation !== mine) {
        return;
      }
      if (!defined) {
        setPhase("error");
        setMessage(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
          ),
        );
        return;
      }

      const shadow = shadowRootOf(anchorNode);
      if (shadow === null) {
        setPhase("error");
        setMessage(
          tOr("views.widget.missing_code", "Widget without code: {reference}", [
            ["reference", props.reference],
          ]),
        );
        return;
      }
      const container = mountContainer(shadow);
      let child = container.firstChild;
      while (child !== null) {
        container.removeChild(child);
        child = container.firstChild;
      }

      const urls = stylesheetUrlsForOwners(feed.apps(), [props.owner]);
      const styleUrl = localWidgetAsset(props.styleUrl);
      if (styleUrl !== null && !urls.includes(styleUrl)) {
        urls.push(styleUrl);
      }
      adoptStyles(shadow, urls, revision);

      try {
        const element = document.createElement(tag);
        element.setAttribute("data-widget", props.reference);
        element.setAttribute("data-component", component);
        element.setAttribute("data-label", props.label);
        element.setAttribute("data-params", paramsJson());
        container.appendChild(element);
        setPhase("ready");
      } catch {
        setPhase("error");
        setMessage(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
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
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <Show when={phase() === "error"}>
        <div
          class="m-3 rounded-md border border-dashed p-3 text-xs text-muted-foreground"
          role="alert"
          data-name="WidgetPlaceholder"
          data-widget-mount={componentTag(props.component)}
        >
          <p>{message()}</p>
          <p class="mt-1">
            <code>{componentTag(props.component)}</code>
          </p>
          <Button
            variant="outline"
            size="sm"
            class="mt-2"
            onClick={() => setRetry((value) => value + 1)}
          >
            {t("views.common.retry")}
          </Button>
        </div>
      </Show>
      <div
        ref={anchor}
        class="min-h-0 min-w-0 flex-1"
        data-widget={props.reference}
        data-instance={props.instanceId}
        data-type={props.kind}
        data-params={paramsJson()}
        aria-busy={phase() === "loading" ? "true" : "false"}
        hidden={phase() === "error"}
      />
    </div>
  );
}

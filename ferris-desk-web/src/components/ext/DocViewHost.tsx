/**
 * `<DocViewHost>`: an app-declared **whole doctype view** (`form.view`).
 *
 * The metadata form exists to edit one document, so a replacement has to
 * receive it. The host resolves the route's document (a Single through its
 * single endpoint, `new` as `null`), waits for the app's element to be defined,
 * creates it **after** the data is known so `connectedCallback` already sees
 * `data-doc`, appends it, then dispatches one `ferris-document` CustomEvent
 * with `{ doctype, name, module, document }`.
 *
 * A navigation or a feed change invalidates the previous run with a generation
 * token, so a slow document read can never paint over a newer route.
 *
 * The form page wires this through [`useFormViewExtension`]; when it returns
 * `null` the built-in metadata form is the right renderer.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

import { t, tOr } from "@/app/text";
import { apiGet, errorText, type FetchSuccess } from "@/lib/effects";
import { isSingle } from "@/lib/meta";
import { adoptStyles, stylesheetUrlsForOwners } from "@/lib/ext-assets";
import {
  componentTag,
  createExtensionElement,
  disposeSlot,
  mountContainer,
  shadowRootOf,
  SLOT_FORM_VIEW,
  waitForElement,
} from "@/lib/ext-mount";
import { useUiFeed, type SlotExtension } from "@/lib/ui-feed";
import type { UiExtension } from "@/components/dashboard/model";
import { docStatus } from "@/lib/list-format";
import type { JsonValue } from "@/types/bridge";
import { Button } from "@/components/ui/button";

export interface DocViewHostProps {
  /** App that declared the view (from the feed). */
  owner: string;
  /** The `form.view` declaration. */
  extension: UiExtension;
  /** Current doctype (`/desk/:module/:doctype/:name`). */
  doctype: string;
  /** Current workspace/module segment. */
  module: string;
  /** Document name; the doctype itself for a Single, `new`/empty when creating. */
  name: string;
}

/** The `form.view` declaration `doctype` should defer to, or `null`. */
export function useFormViewExtension(
  doctype: Accessor<string> | string,
): Accessor<SlotExtension | null> {
  const feed = useUiFeed();
  const read = typeof doctype === "function" ? doctype : () => doctype;
  return createMemo(() => {
    const current = read().trim();
    return current === "" ? null : feed.formViewFor(current);
  });
}

type Phase = "loading" | "ready" | "error";

export function DocViewHost(props: DocViewHostProps): JSX.Element {
  const feed = useUiFeed();
  let anchor: HTMLDivElement | undefined;
  let generation = 0;

  const [phase, setPhase] = createSignal<Phase>("loading");
  const [message, setMessage] = createSignal<string | null>(null);
  const [retry, setRetry] = createSignal(0);

  const signature = createMemo(() => {
    try {
      return JSON.stringify([
        feed.revision(),
        retry(),
        props.owner,
        props.doctype,
        props.module,
        props.name,
        props.extension,
      ]);
    } catch {
      return [feed.revision(), props.owner, props.doctype, props.module, props.name].join("|");
    }
  });

  createEffect(signature, () => {
    if (anchor === undefined) {
      return;
    }
    const mine = ++generation;
    const anchorNode = anchor;
    setPhase("loading");
    setMessage(null);

    void (async () => {
      const tag = componentTag(props.extension.component);
      const isFrame = props.extension.component === "iframe";
      const defined = isFrame || (await waitForElement(tag));
      if (generation !== mine) {
        return;
      }
      if (!defined) {
        setPhase("error");
        setMessage(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
            [["tag", tag]],
          ),
        );
        return;
      }

      const loaded = await loadDocument(props.doctype, props.name);
      if (generation !== mine) {
        return;
      }

      const shadow = shadowRootOf(anchorNode);
      if (shadow === null) {
        setPhase("error");
        setMessage(t("components.ext.feed_format_error"));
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

      const element = createExtensionElement(props.extension, {
        doctype: props.doctype,
        rowData: loaded.ok ? loaded.value : undefined,
      });
      if (element === null) {
        setPhase("error");
        setMessage(
          tOr(
            "components.error.no_runtime",
            "The app runtime is not available.",
            [["tag", tag]],
          ),
        );
        return;
      }

      element.setAttribute("data-name", props.name);
      element.setAttribute("data-module", props.module);
      element.setAttribute("data-owner", props.owner);
      element.setAttribute("data-component", props.extension.component);
      if (props.extension.label !== undefined && props.extension.label !== "") {
        element.setAttribute("data-label", props.extension.label);
      }

      let documentReady = false;
      if (loaded.ok) {
        const documentJson = JSON.stringify(loaded.value);
        element.setAttribute("data-doc", documentJson);
        element.setAttribute("data-docstatus", docstatusOf(loaded.value));
        documentReady = true;
      } else {
        element.removeAttribute("data-props");
        element.setAttribute("data-error", loaded.message);
      }

      container.appendChild(element);
      setPhase("ready");
      if (documentReady && loaded.ok) {
        // After append: `connectedCallback` has run, so a listener it
        // registered there receives this event. A same-origin iframe cannot
        // receive a parent-document CustomEvent; it reads the same payload
        // from `window.frameElement`'s `data-doc`/`data-props` instead.
        element.dispatchEvent(
          new CustomEvent("ferris-document", {
            detail: {
              doctype: props.doctype,
              name: props.name,
              module: props.module,
              document: loaded.value,
            },
          }),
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
    <div class="flex min-h-0 flex-col">
      <Show when={phase() === "error"}>
        <div
          class="rounded-md border border-dashed p-3 text-xs text-destructive"
          role="alert"
        >
          <p>{message() ?? t("components.ext.feed_format_error")}</p>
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
      <Show when={phase() === "loading"}>
        <p class="p-6 text-sm text-muted-foreground" role="status">
          {t("common.loading")}
        </p>
      </Show>
      <div
        ref={anchor}
        class="min-h-0"
        data-slot={SLOT_FORM_VIEW}
        data-doctype={props.doctype}
        aria-busy={phase() === "loading" ? "true" : "false"}
        hidden={phase() === "error"}
      />
    </div>
  );
}

type Loaded =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

/**
 * Read the document the route names.
 *
 * - `new`/empty resolves to `null`: the plugin renders its own create view;
 * - a Single is read through `/api/single/{doctype}`;
 * - everything else through `/api/resource/{doctype}/{name}`.
 *
 * A failure is returned, never swallowed, so the element receives
 * `data-error` instead of an empty document it would mistake for real data.
 */
async function loadDocument(doctype: string, name: string): Promise<Loaded> {
  if (name === "" || name === "new") {
    return { ok: true, value: null };
  }
  const meta = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!isSuccess(meta)) {
    return { ok: false, message: errorText(meta, t("components.ext.doctype_unregistered", [["doctype", doctype]])) };
  }
  const path = isSingle(meta.body)
    ? `/api/single/${encodeURIComponent(doctype)}`
    : `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`;
  const outcome = await apiGet(path);
  if (!isSuccess(outcome)) {
    return { ok: false, message: errorText(outcome, t("components.form.write.error.reload")) };
  }
  return { ok: true, value: outcome.body };
}

function isSuccess(outcome: Awaited<ReturnType<typeof apiGet>>): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/** `docstatus` as the string the element reads; `"0"` for a null/create payload. */
function docstatusOf(doc: unknown): string {
  const value =
    doc !== null && typeof doc === "object"
      ? (doc as { docstatus?: unknown }).docstatus
      : undefined;
  // The wire uses words (`draft`/`submitted`/`cancelled`); the custom-element
  // contract keeps the historical numeric rank.
  const status = docStatus(value as JsonValue);
  return status === "submitted" ? "1" : status === "cancelled" ? "2" : "0";
}

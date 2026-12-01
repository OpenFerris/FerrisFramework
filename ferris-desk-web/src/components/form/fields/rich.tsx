/**
 * The two rich-text fieldtypes, on the same libraries the reference Desk
 * vendors.
 *
 * - `Text Editor` is Quill over a contenteditable div, with the `snow` theme
 *   and the reference's toolbar (`bold`, `italic`, `underline`, `link`,
 *   `blockquote`, `code-block`, ordered/bullet lists, `clean`). The value is
 *   still the editor's HTML string, so the wire contract does not change.
 * - `Markdown Editor` is a monospace textarea and, on toggle, a preview parsed
 *   with `marked`.
 *
 * Both libraries arrive through `lib/form-vendors.ts`: a dynamic `import()`
 * runs only when a field of that type mounts, so a form without rich fields
 * pays nothing. Quill's `snow` stylesheet and Leaflet's base CSS travel with
 * their chunk for the same reason.
 *
 * Security is unchanged from the reference: every HTML string painted with
 * `innerHTML` first goes through `sanitizeHtml` (CMP-10), and marked's output is
 * sanitized before it reaches the DOM. The sanitizer is for rendering only —
 * the stored value round-trips exactly as Quill wrote it.
 *
 * Both widgets keep a dependency-free fallback: if the vendor chunk fails to
 * load (an offline deploy, a blocked asset), the field stays editable instead
 * of becoming a dead box, and the console names the failure.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createSignal, onCleanup, onSettled, Show, createEffect } from "solid-js";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { sanitizeHtml } from "@/lib/form-html";
import { renderMarkdown } from "@/lib/form-markdown";
import { translate } from "@/lib/translate";
import { t } from "@/app/text";
import {
  loadMarked,
  loadQuill,
  type MarkedNamespace,
  type QuillInstance,
} from "@/lib/form-vendors";

import type { ControlProps } from "./types";

const QUILL_OPTIONS = {
  theme: "snow",
  modules: {
    toolbar: [
      ["bold", "italic", "underline", "link"],
      ["blockquote", "code-block"],
      [{ list: "ordered" }, { list: "bullet" }],
      ["clean"],
    ],
  },
};

export function RichTextControl(props: ControlProps) {
  const [ready, setReady] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let container: HTMLDivElement | undefined;
  let editor: QuillInstance | null = null;
  let disposed = false;
  /** The exact HTML the last `text-change` wrote to the core. */
  let lastEmitted: string | null = null;

  const ariaLabel = () => props.field.label || props.field.fieldname;

  const emit = () => {
    if (editor !== null && !disposed) {
      const html = editor.root.innerHTML;
      lastEmitted = html;
      props.onText(html);
    }
  };

  onSettled(() => {
    void (async () => {
      const Quill = await loadQuill();
      if (disposed || container === undefined) {
        return;
      }
      if (Quill === null) {
        setFailed(true);
        return;
      }
      const placeholder =
        props.field.placeholder !== null
          ? props.field.placeholder
          : props.field.placeholder_key !== null
            ? translate(props.field.placeholder_key)
            : "";
      try {
        editor = new Quill(container, { ...QUILL_OPTIONS, placeholder });
        editor.on("text-change", emit);
        editor.root.addEventListener("blur", () => props.onBlur());
        if (props.readOnly) {
          editor.enable(false);
        }
        setReady(true);
        // Quill normalizes the initial markup; paint the stored value through
        // its clipboard so the first render matches the document.
        applyExternal(props.field.value.text);
      } catch (error) {
        console.error("ferris: Quill refused the editor container", error);
        setFailed(true);
      }
    })();
  });

  const applyExternal = (html: string) => {
    if (editor === null || disposed) {
      return;
    }
    const clean = sanitizeHtml(html);
    if (editor.root.innerHTML === clean) {
      return;
    }
    try {
      editor.setContents(editor.clipboard.convert({ html: clean }));
    } catch (error) {
      // A malformed delta must not take the editor down; the source fallback
      // still shows the stored value.
      console.error("ferris: Quill could not convert the stored HTML", error);
    }
  };

  // External changes (a load, a `fetch_from`, another widget) flow in. A
  // text-change caused by our own `setContents` settles because Quill's
  // normalized HTML is then written back to the core once.
  createEffect(
    () => [props.field.value.text, ready()] as const,
    ([value]) => {
      if (ready() && value !== lastEmitted) {
        applyExternal(value);
      }
    },
  );

  createEffect(
    () => props.readOnly,
    (readOnly) => {
      if (editor !== null) {
        editor.enable(!readOnly);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
    editor = null;
  });

  return (
    <div class="flex min-w-0 flex-col gap-2 ferris-quill" data-name="__TextEditorField">
      <Show
        when={!failed()}
        fallback={
          <Textarea
            id={props.id}
            code
            rows={8}
            spellcheck={false}
            readonly={props.readOnly}
            value={props.field.value.text}
            aria-label={ariaLabel()}
            aria-describedby={props.describedBy}
            onInput={(event) => props.onText(event.currentTarget.value)}
            onBlur={() => props.onBlur()}
          />
        }
      >
        {/* Quill owns this subtree from the moment it initializes; the id and
            the data-name are the reference's DOM hooks. The toolbar is a
            sibling Quill injects into this wrapper. */}
        <div
          ref={(node) => (container = node)}
          id={`${props.id}-quill`}
          class="text-sm max-md:text-base"
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel()}
          aria-describedby={props.describedBy}
          aria-invalid={ariaBool(props.field.error !== null)}
          aria-readonly={ariaBool(props.readOnly)}
        />
      </Show>
    </div>
  );
}

export function MarkdownControl(props: ControlProps) {
  const [preview, setPreview] = createSignal(false);
  const [html, setHtml] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let marked: MarkedNamespace | null = null;
  let renderToken = 0;
  let disposed = false;

  const render = async (source: string) => {
    const token = ++renderToken;
    if (marked === null) {
      setLoading(true);
      marked = await loadMarked();
      if (disposed || token !== renderToken) {
        return;
      }
    }
    if (marked === null) {
      // No marked bundle: the built-in renderer still gives a safe preview.
      setHtml(renderMarkdown(source));
      setLoading(false);
      return;
    }
    try {
      const parsed = await marked.parse(source);
      if (disposed || token !== renderToken) {
        return;
      }
      setHtml(sanitizeHtml(String(parsed)));
    } catch (error) {
      console.error("ferris: marked could not parse the preview", error);
      setHtml(renderMarkdown(source));
    }
    setLoading(false);
  };

  createEffect(
    () => [preview(), props.field.value.text] as const,
    ([show]) => {
      if (!show) {
        return;
      }
      void render(props.field.value.text);
    },
  );

  onCleanup(() => {
    disposed = true;
  });

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__MarkdownField">
      <Show
        when={preview()}
        fallback={
          <Textarea
            id={props.id}
            code
            rows={6}
            readonly={props.readOnly}
            value={props.field.value.text}
            placeholder={
              props.field.placeholder !== null
                ? props.field.placeholder
                : props.field.placeholder_key !== null
                  ? translate(props.field.placeholder_key)
                  : ""
            }
            maxlength={props.field.max_length ?? undefined}
            class="font-mono text-sm max-md:text-base"
            aria-invalid={ariaBool(props.field.error !== null)}
            aria-required={ariaBool(props.required)}
            aria-describedby={props.describedBy}
            onInput={(event) => props.onText(event.currentTarget.value)}
            onBlur={() => props.onBlur()}
          />
        }
      >
        <div class="min-h-24 rounded-md border bg-card p-3 text-sm leading-relaxed text-card-foreground">
          <Show
            when={!loading()}
            fallback={<p class="text-sm text-muted-foreground">{t("components.form.field.preview_loading")}</p>}
          >
            <div innerHTML={html()} />
          </Show>
        </div>
      </Show>
      <div class="flex justify-end">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setPreview(!preview())}
        >
          {preview() ? t("components.form.field.edit") : t("components.form.field.preview")}
        </Button>
      </div>
    </div>
  );
}

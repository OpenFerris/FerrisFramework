/**
 * The two rich-text fieldtypes.
 *
 * The Leptos Desk loads Quill and marked from the extension host. M3 cannot add
 * an npm dependency and the host is M7, so this is the dependency-free slice:
 *
 * - `Text Editor` is a real `contenteditable` with the small toolbar the form
 *   needs, and its stored HTML is scrubbed through the same allow-list the
 *   Leptos build applies (`lib/form-html.ts`) before it is painted;
 * - `Markdown Editor` is the source textarea plus a safe preview
 *   (`lib/form-markdown.ts`).
 *
 * Both keep the stored value exactly as the user wrote it: the sanitizer is for
 * *rendering*, never for round-tripping the document.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { sanitizeHtml } from "@/lib/form-html";
import { renderMarkdown } from "@/lib/form-markdown";

import type { ControlProps } from "./types";

type EditorMode = "rich" | "source";

export function RichTextControl(props: ControlProps) {
  const [mode, setMode] = createSignal<EditorMode>("rich");
  let editor: HTMLDivElement | undefined;

  const emit = () => {
    if (editor !== undefined) {
      props.onText(editor.innerHTML);
    }
  };

  // External changes (a load, a `fetch_from`, another widget) flow in; the
  // editor's own keystrokes are skipped because it holds the focus, which is
  // what keeps the caret from jumping on every dispatch.
  createEffect(() => {
    mode();
    const value = props.field.value.text;
    const node = editor;
    if (node === undefined) {
      return;
    }
    if (typeof document !== "undefined" && document.activeElement === node) {
      return;
    }
    const clean = sanitizeHtml(value);
    if (node.innerHTML !== clean) {
      node.innerHTML = clean;
    }
  });

  const exec = (command: string, value?: string) => {
    if (editor === undefined) {
      return;
    }
    editor.focus();
    // `execCommand` is deprecated but it is the only editing primitive that
    // ships with the browser; a real editor bundle arrives with the host.
    document.execCommand?.(command, false, value);
    emit();
  };

  const addLink = () => {
    const url = window.prompt("Link URL", "https://");
    if (url !== null && url.trim() !== "") {
      exec("createLink", url.trim());
    }
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__TextEditorField">
      <Show when={!props.readOnly}>
        <div class="flex flex-wrap items-center gap-1 rounded-md border bg-muted/40 p-1">
          <Button variant="ghost" size="sm" aria-label="Bold" onClick={() => exec("bold")}>
            <span class="font-bold">B</span>
          </Button>
          <Button variant="ghost" size="sm" aria-label="Italic" onClick={() => exec("italic")}>
            <span class="italic">I</span>
          </Button>
          <Button variant="ghost" size="sm" aria-label="Underline" onClick={() => exec("underline")}>
            <span class="underline">U</span>
          </Button>
          <Button variant="ghost" size="sm" aria-label="Bulleted list" onClick={() => exec("insertUnorderedList")}>
            • List
          </Button>
          <Button variant="ghost" size="sm" aria-label="Link" onClick={addLink}>
            Link
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMode(mode() === "rich" ? "source" : "rich")}
          >
            {mode() === "rich" ? "HTML" : "Editor"}
          </Button>
        </div>
      </Show>

      <Show
        when={mode() === "rich"}
        fallback={
          <Textarea
            id={props.id}
            code
            rows={8}
            spellcheck={false}
            readonly={props.readOnly}
            value={props.field.value.text}
            aria-label={props.field.label || props.field.fieldname}
            aria-describedby={props.describedBy}
            onInput={(event) => props.onText(event.currentTarget.value)}
          />
        }
      >
        <div
          ref={(node) => (editor = node)}
          id={props.id}
          class="min-h-28 rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          contenteditable={!props.readOnly}
          role="textbox"
          aria-multiline="true"
          aria-label={props.field.label || props.field.fieldname}
          aria-describedby={props.describedBy}
          aria-invalid={props.field.error !== null}
          onInput={emit}
          onBlur={() => props.onBlur()}
        />
      </Show>
      <p class="text-xs text-muted-foreground">
        Rich-text rendering is the built-in editor; the Quill bundle mounts here when
        the extension host lands.
      </p>
    </div>
  );
}

export function MarkdownControl(props: ControlProps) {
  const [preview, setPreview] = createSignal(false);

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
            placeholder={props.field.placeholder ?? "Markdown source"}
            maxlength={props.field.max_length ?? undefined}
            aria-invalid={props.field.error !== null}
            aria-required={props.required}
            aria-describedby={props.describedBy}
            onInput={(event) => props.onText(event.currentTarget.value)}
            onBlur={() => props.onBlur()}
          />
        }
      >
        <div
          class="min-h-24 rounded-md border bg-card px-3 py-2 text-sm leading-relaxed text-card-foreground"
          innerHTML={renderMarkdown(props.field.value.text)}
        />
      </Show>
      <div class="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setPreview(!preview())}>
          {preview() ? "Edit" : "Preview"}
        </Button>
      </div>
    </div>
  );
}

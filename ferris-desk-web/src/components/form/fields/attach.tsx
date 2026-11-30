/**
 * The file fieldtypes: `Attach*` (one value, upload or URL), `Image` (a
 * read-only view of the file another field owns) and `Attachment Gallery` (the
 * `/api/engagement` side list).
 *
 * The uploaders use `uploadFile` from `lib/files.ts` and the same `/api/files`
 * endpoint; the gallery additionally registers the upload in
 * `/api/engagement/<doctype>/<name>/attachments`, which needs a saved
 * document — hence the "save first" state on a new one.
 */

import { on } from "@/lib/solid-compat";

import { createMemo, createSignal, createTrackedEffect, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiGet, apiRequest, errorText, type FetchOutcome } from "@/lib/effects";
import { displayFileUrl, fileUrl, splitFileUrl, uploadFile } from "@/lib/files";

import { t } from "@/app/text";
import { parseAttachments, type Attachment } from "../api-types";
import type { ControlProps } from "./types";

function okBody(outcome: FetchOutcome): unknown {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300 ? outcome.body : null;
}

/**
 * `Image` is a display field, not an upload: `options` names the field that
 * holds the file, Frappe's `Image`/`data-fieldname` contract. The control never
 * writes, so the source field stays the only owner of the value. An empty
 * `options` is a configuration mistake, not an empty upload slot.
 */
export function ImageControl(props: ControlProps) {
  const source = () => (props.field.options ?? "").trim();
  const value = () => (source() === "" ? "" : props.ctx.fieldText(source()).trim());
  const parts = () => splitFileUrl(value());
  const alt = () => {
    const label = (props.field.label || "").trim();
    if (label !== "") {
      return label;
    }
    const name = parts().name.trim();
    return name !== "" ? name : props.field.fieldname;
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__ImageField">
      <Show
        when={source() !== ""}
        fallback={
          <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("components.form.image.no_source")}
          </p>
        }
      >
        <Show
          when={value() !== ""}
          fallback={
            <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
              {t("components.form.image.empty")}
            </p>
          }
        >
          <a
            href={parts().href}
            target="_blank"
            rel="noreferrer noopener"
            class="block w-fit max-w-full overflow-hidden rounded-xl border bg-muted"
          >
            <img
              src={parts().href}
              alt={alt()}
              loading="lazy"
              class="max-h-64 w-auto max-w-full object-contain"
            />
          </a>
        </Show>
      </Show>
    </div>
  );
}

export function AttachControl(props: ControlProps) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [urlOpen, setUrlOpen] = createSignal(false);
  const [url, setUrl] = createSignal("");
  let picker: HTMLInputElement | undefined;

  const image = () => props.field.fieldtype === "Attach Image";
  const parts = () => splitFileUrl(props.field.value.text);

  const choose = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const item = await uploadFile(file);
      props.onText(displayFileUrl(item));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const applyUrl = () => {
    const value = url().trim();
    if (value === "") {
      return;
    }
    props.onText(value);
    setUrl("");
    setUrlOpen(false);
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="__AttachField">
      <Show when={props.field.value.text.trim() !== ""}>
        <div class="flex items-center gap-3 rounded-xl border bg-card p-2 text-card-foreground">
          <span class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
            <Show
              when={image()}
              fallback={<span aria-hidden="true">▤</span>}
            >
              <img src={parts().href} alt="" class="size-10 object-cover" />
            </Show>
          </span>
          <a
            href={parts().href}
            target="_blank"
            rel="noreferrer noopener"
            class="min-w-0 flex-1 truncate text-sm text-foreground underline-offset-2 hover:underline"
          >
            {parts().name}
          </a>
          <Show when={!props.readOnly}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("components.form.gallery.remove")}
              onClick={() => props.onText("")}
            >
              <span aria-hidden="true">×</span>
            </Button>
          </Show>
        </div>
      </Show>

      <Show when={props.field.value.text.trim() === "" && !props.readOnly}>
        <div class="flex flex-wrap items-center gap-2">
          <input
            ref={(node) => (picker = node)}
            type="file"
            class="hidden"
            accept={image() ? "image/*" : undefined}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              void choose(file);
              event.currentTarget.value = "";
            }}
          />
          <Button
            id={props.id}
            variant="outline"
            size="sm"
            disabled={busy()}
            onClick={() => picker?.click()}
          >
            {busy()
              ? t("components.form.attach.uploading")
              : image()
                ? t("components.form.attach.choose_image")
                : t("components.form.attach.choose_file")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
            {t("components.form.attach.use_url")}
          </Button>
        </div>
      </Show>

      <Show when={urlOpen() && !props.readOnly}>
        <div class="flex min-w-0 items-center gap-2">
          <Input
            type="url"
            value={url()}
            placeholder={t("components.form.attach.url_placeholder")}
            aria-label={t("components.form.field.url_aria", [
              ["label", props.field.label || props.field.fieldname],
            ])}
            onInput={(event) => setUrl(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyUrl();
              }
            }}
          />
          <Button variant="outline" size="sm" onClick={applyUrl}>
            {t("components.form.attach.use")}
          </Button>
        </div>
      </Show>

      <Show when={error()}>
        {(message) => (
          <p class="text-xs text-destructive" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}

export function AttachmentGalleryControl(props: ControlProps) {
  const [items, setItems] = createSignal<Attachment[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [urlOpen, setUrlOpen] = createSignal(false);
  const [url, setUrl] = createSignal("");
  let picker: HTMLInputElement | undefined;

  const load = async () => {
    if (props.ctx.isNew || props.ctx.name === "") {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const outcome = await apiGet(
      `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments`,
    );
    setLoading(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.attach.load_failed")));
      return;
    }
    setError(null);
    setItems(parseAttachments(okBody(outcome)));
  };

  // The document identity, not the whole view: an effect that read `ctx`
  // directly reloaded the attachment list on every keystroke, because the
  // context object is rebuilt whenever the form projects a new view.
  const identity = createMemo(
    () => `${props.ctx.doctype}\u0000${props.ctx.name}\u0000${props.ctx.isNew}`,
  );
  createTrackedEffect(
    on(identity, () => {
      void load();
    }),
  );

  const register = async (name: string, href: string, size: number) => {
    setBusy(true);
    setError(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments`,
      body: { file_name: name, file_url: href, file_size: size },
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.attach.attach_failed")));
      return;
    }
    await load();
  };

  const choose = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const item = await uploadFile(file);
      await register(item.name || file.name, fileUrl(item), item.size);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    const outcome = await apiRequest({
      method: "DELETE",
      path: `/api/engagement/${encodeURIComponent(props.ctx.doctype)}/${encodeURIComponent(props.ctx.name)}/attachments/${encodeURIComponent(id)}`,
      body: null,
    });
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.attach.remove_failed")));
      return;
    }
    await load();
  };

  return (
    <div
      id={props.id}
      class="flex min-w-0 flex-col gap-2"
      role="group"
      aria-label={props.field.label || props.field.fieldname}
      data-name="__AttachmentGalleryField"
    >
      <Show when={props.ctx.isNew}>
        <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          {t("components.form.gallery.save_first")}
        </p>
      </Show>

      <Show when={!props.ctx.isNew}>
        <Show when={error()}>
          {(message) => (
            <div class="flex flex-wrap items-center gap-2" role="alert">
              <p class="min-w-0 break-words text-xs text-destructive">{message()}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                {t("views.common.retry")}
              </Button>
            </div>
          )}
        </Show>

        <Show when={loading()}>
          <p class="text-xs text-muted-foreground" role="status">
            {t("components.form.gallery.loading")}
          </p>
        </Show>

        <Show when={!loading() && items().length === 0}>
          <p class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("components.form.gallery.empty")}
          </p>
        </Show>

        <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <For each={items()}>
            {(item) => (
              <figure class="flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-2">
                <a href={item.file_url} target="_blank" rel="noreferrer noopener" class="block">
                  <Show
                    when={/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(item.file_name) || item.file_url.startsWith("data:image/")}
                    fallback={
                      <span class="flex h-24 items-center justify-center rounded-md bg-muted text-2xl text-muted-foreground">
                        ▤
                      </span>
                    }
                  >
                    <img
                      src={item.file_url}
                      alt={item.file_name}
                      class="h-24 w-full rounded-md object-cover"
                    />
                  </Show>
                </a>
                <figcaption class="flex min-w-0 items-center justify-between gap-1">
                  <span class="truncate text-xs text-foreground">{item.file_name}</span>
                  <Show when={!props.readOnly}>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("components.form.gallery.remove_named", [
                        ["name", item.file_name],
                      ])}
                      onClick={() => void remove(item.id)}
                    >
                      <span aria-hidden="true">×</span>
                    </Button>
                  </Show>
                </figcaption>
              </figure>
            )}
          </For>
        </div>

        <Show when={!props.readOnly}>
          <div class="flex flex-wrap items-center gap-2">
            <input
              ref={(node) => (picker = node)}
              type="file"
              class="hidden"
              accept="image/*"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                void choose(file);
                event.currentTarget.value = "";
              }}
            />
            <Button variant="outline" size="sm" disabled={busy()} onClick={() => picker?.click()}>
              {busy()
                ? t("components.form.attach.uploading")
                : t("components.form.gallery.upload_image")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setUrlOpen(!urlOpen())}>
              {t("components.form.gallery.attach_url")}
            </Button>
          </div>
          <Show when={urlOpen()}>
            <div class="flex min-w-0 items-center gap-2">
              <Input
                type="url"
                value={url()}
                placeholder={t("components.form.gallery.url_placeholder")}
                aria-label={t("components.form.gallery.url_aria")}
                onInput={(event) => setUrl(event.currentTarget.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={url().trim() === "" || busy()}
                onClick={() => {
                  const value = url().trim();
                  if (value === "") {
                    return;
                  }
                  const name = value.split("/").pop() ?? "attachment";
                  void register(name, value, 0);
                  setUrl("");
                  setUrlOpen(false);
                }}
              >
                {t("components.form.gallery.attach")}
              </Button>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/**
 * The preview half of the Print Format builder.
 *
 * The blob URL is produced by `lib/print.ts` from `/api/print/preview`; this
 * file only paints the mode switch, the output switch, the iframe and the
 * loading/empty/error/retry states. `sandbox=""` for HTML strips scripts from
 * the server's export, exactly like `PrintDialog`.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ariaBool } from "@/lib/aria";
import type { PrintOutput } from "@/lib/print";

export type PrintFormatPreviewSource = "draft" | "stored";

export interface PrintFormatBuilderPreviewProps {
  source: PrintFormatPreviewSource;
  output: PrintOutput;
  url: string | null;
  loading: boolean;
  error: string | null;
  onSource: (source: PrintFormatPreviewSource) => void;
  onOutput: (output: PrintOutput) => void;
  onRetry: () => void;
}

export function PrintFormatBuilderPreview(
  props: PrintFormatBuilderPreviewProps,
) {
  const sourceLabel = (): string =>
    tOr("components.print.builder.preview.source", "Preview source");

  return (
    <div class="flex min-w-0 flex-col gap-3">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex min-w-0 flex-col gap-1.5 text-sm">
          <span class="font-medium">{sourceLabel()}</span>
          <div class="flex flex-wrap gap-2" role="group" aria-label={sourceLabel()}>
            <Button
              size="sm"
              variant={props.source === "draft" ? "default" : "outline"}
              aria-pressed={ariaBool(props.source === "draft")}
              onClick={() => props.onSource("draft")}
            >
              {tOr("components.print.builder.preview.draft", "Draft")}
            </Button>
            <Button
              size="sm"
              variant={props.source === "stored" ? "default" : "outline"}
              aria-pressed={ariaBool(props.source === "stored")}
              onClick={() => props.onSource("stored")}
            >
              {tOr(
                "components.print.builder.preview.stored",
                "Stored format",
              )}
            </Button>
          </div>
        </div>
        <label class="flex items-end gap-2 text-sm">
          <span class="font-medium">
            {tOr("components.print.builder.preview.output", "Output")}
          </span>
          <Select
            size="sm"
            value={props.output}
            onChange={(event) =>
              props.onOutput(event.currentTarget.value as PrintOutput)
            }
          >
            <option value="pdf">
              {tOr("components.print.builder.output.pdf", "PDF")}
            </option>
            <option value="html">
              {tOr("components.print.builder.output.html", "HTML")}
            </option>
          </Select>
        </label>
      </div>

      <p class="text-xs text-muted-foreground">
        {props.source === "stored"
          ? tOr(
              "components.print.builder.preview.note_stored",
              "Rendered by the server from the saved format and its stored sample data, for comparison.",
            )
          : tOr(
              "components.print.builder.preview.note_draft",
              "Rendered by the server from the fields on the left. Nothing is written until you press Save.",
            )}
      </p>

      <div
        class="relative min-h-80 overflow-hidden rounded-lg border border-border bg-muted"
        aria-busy={ariaBool(props.loading)}
      >
        <Show
          when={props.url}
          fallback={
            <div class="flex h-[62vh] min-h-80 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
              <Show
                when={props.loading}
                fallback={
                  <span>
                    {tOr(
                      "components.print.builder.preview.empty",
                      "The preview appears here once the server renders it.",
                    )}
                  </span>
                }
              >
                <Spinner />
                <span>
                  {tOr(
                    "components.print.builder.preview.loading",
                    "Rendering preview…",
                  )}
                </span>
              </Show>
            </div>
          }
        >
          {(url) => (
            <iframe
              src={url()}
              title={tOr(
                "components.print.builder.preview.iframe_title",
                "Print format preview",
              )}
              class="h-[62vh] min-h-80 w-full bg-background"
              sandbox={props.output === "html" ? "" : undefined}
            />
          )}
        </Show>

        <Show when={props.loading && props.url !== null}>
          <p class="absolute right-2 top-2 flex items-center gap-1.5 rounded-md border border-border bg-background/90 px-2 py-1 text-xs text-muted-foreground">
            <Spinner class="size-3" />
            {tOr(
              "components.print.builder.preview.loading",
              "Rendering preview…",
            )}
          </p>
        </Show>
      </div>

      <Show when={props.error}>
        {(message) => (
          <div
            class="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button variant="outline" size="sm" onClick={() => props.onRetry()}>
              {tOr("components.print.builder.preview.retry", "Retry")}
            </Button>
          </div>
        )}
      </Show>
    </div>
  );
}

/**
 * The loading frame the form page paints while metadata/document load.
 *
 * It mirrors the fields card's geometry (a title block and two sections) so the
 * first paint does not jump. When the load already failed the skeleton steps
 * aside for the page's error banner and only keeps the accessible status text.
 */

import { Show } from "solid-js";

import { t } from "@/app/text";
import { Skeleton } from "@/components/ui/skeleton";
import type { WasmFailure } from "@/lib/wasm";

export interface FormSkeletonProps {
  failure: string | null;
  missing: WasmFailure | null;
}

export function FormSkeleton(props: FormSkeletonProps) {
  return (
    <Show
      when={props.failure === null && props.missing === null}
      fallback={<span class="sr-only">{t("views.form.load_error_title")}</span>}
    >
      <div class="flex flex-col gap-3" aria-busy="true" aria-live="polite">
        <h1 id="form-title" class="sr-only">
          {t("views.common.loading")}
        </h1>
        <span class="sr-only">{t("views.common.loading")}</span>
        <Skeleton class="h-14 w-full" />
        <Skeleton class="h-9 w-2/3" />
        <Skeleton class="h-40 w-full" />
        <Skeleton class="h-40 w-full" />
      </div>
    </Show>
  );
}

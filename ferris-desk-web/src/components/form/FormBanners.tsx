/**
 * The form's banner strip: the core's error/notice plus the read-only warning.
 *
 * Every message the core reports is a key (or key + detail), so the strip
 * translates at render time; the docstatus warning is the page's own copy. The
 * strip is always mounted — height 0 while empty — which is what keeps the same
 * gap above the fields as the tour row in `form_view/mod.rs`.
 */

import { Show } from "solid-js";

import { t } from "@/app/text";
import { Notice } from "@/components/ui/page";
import { translate } from "@/lib/translate";
import type { FormView } from "@/types/bridge";

export interface FormBannersProps {
  view: FormView;
}

export function FormBanners(props: FormBannersProps) {
  return (
    <div class="flex flex-col gap-3">
      <Show when={props.view.error}>
        {(message) => (
          <Notice
            message={
              props.view.error_detail === null
                ? translate(message())
                : `${translate(message())} ${props.view.error_detail ?? ""}`
            }
          />
        )}
      </Show>

      <Show when={props.view.notice}>
        {(message) => <Notice tone="success" message={translate(message())} />}
      </Show>

      <Show when={props.view.docstatus !== 0}>
        <Notice
          tone="warning"
          message={
            props.view.docstatus === 1
              ? t("components.form.status.submitted_readonly")
              : t("components.form.status.cancelled_readonly")
          }
        />
      </Show>
    </div>
  );
}

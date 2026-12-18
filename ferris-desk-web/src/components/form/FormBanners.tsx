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

/** Whether the document offers the Amend action the hint would name. */
function canAmend(view: FormView): boolean {
  return (
    view.docstatus === 2 &&
    view.actions.can_amend &&
    (view.workflow === null || view.workflow.capabilities.includes("amend"))
  );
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
              ? t("components.form.status.submitted_readonly_plain")
              : canAmend(props.view)
                ? t("components.form.status.cancelled_readonly")
                : t("components.form.status.cancelled_readonly_plain")
          }
        />
      </Show>
    </div>
  );
}

/**
 * The sidebar's provenance footer: who touched the document and when.
 *
 * The age is derived on render from the stored timestamp; `title` keeps the
 * exact stamp available even when the relative text is all that fits.
 */

import { Show } from "solid-js";

import { t } from "@/app/text";
import { relativeAge } from "@/lib/form-layout";
import { UserName } from "../UserName";
import { FormIcon } from "../FormIcon";

export interface ProvenanceLineProps {
  icon: string;
  label: string;
  who: string;
  at: string;
}

export function ProvenanceLine(props: ProvenanceLineProps) {
  const age = (): string => {
    if (props.at.trim() === "") {
      return "";
    }
    const stamp = Date.parse(props.at);
    if (!Number.isFinite(stamp)) {
      return "";
    }
    if (Date.now() - stamp < 60_000) {
      return t("components.time.now");
    }
    return t("components.time.relative_ago", [
      ["age", relativeAge(props.at, Date.now())],
    ]);
  };
  return (
    <div class="flex items-start gap-2">
      <FormIcon name={props.icon} class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm leading-5 text-muted-foreground">
          {props.label}{" "}
          <Show when={props.who.trim() !== ""} fallback={<span>—</span>}>
            <UserName id={props.who} />
          </Show>
        </p>
        <p class="text-xs text-muted-foreground" title={props.at}>
          {age()}
        </p>
      </div>
    </div>
  );
}

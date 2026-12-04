
/**
 * One section of a form or a settings panel: a heading, an optional
 * disclosure and the measured grid its fields flow into.
 *
 * `FormBody` and the dashboard's widget settings share this component, so a
 * parameter section and a document section are the same box, the same grid and
 * the same disclosure behaviour. The `plain` variant drops the card chrome for
 * a drawer that already has its own surface.
 *
 * A `Section Break` declared `collapsible` gets a real disclosure button
 * (label + `aria-expanded`/`aria-controls`); the initial state is the core's
 * `FormSection.collapsed`, recomputed on every view. A section without the flag
 * renders exactly as before. The live state is local: the user may close a
 * section the metadata opened.
 */

import { createEffect, createSignal, createUniqueId, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { t } from "@/app/text";
import { FormIcon } from "@/components/form/FormIcon";
import { sectionGridClass } from "@/components/form/form-helpers";
import { ariaBool } from "@/lib/aria";
import type { FormSection } from "@/types/bridge";

export interface SectionCardProps {
  section: FormSection;
  /** Number of painted entries, for `sectionGridClass`'s density rule. */
  entries: number;
  /** Cap the declared columns; the settings sheet is narrower than the form. */
  maxCols?: number;
  /** `plain` keeps the heading and grid, without the card surface. */
  variant?: "card" | "plain";
  children: JSX.Element;
}

export function SectionCard(props: SectionCardProps) {
  const bodyId = createUniqueId();
  const [expanded, setExpanded] = createSignal(!props.section.collapsed);
  // The metadata supplies the *initial* state. A new view that recomputes the
  // same value must not reopen a section the user closed, so only a real
  // change of `collapsed` moves the disclosure.
  let lastCollapsed = props.section.collapsed;

  createEffect(
    () => props.section.collapsed,
    (collapsed) => {
      if (collapsed !== lastCollapsed) {
        lastCollapsed = collapsed;
        setExpanded(!collapsed);
      }
    },
  );

  const heading = () =>
    props.section.heading === "" ? t("components.form.general") : props.section.heading;
  const plain = () => props.variant === "plain";

  return (
    <section
      class={
        plain()
          ? "min-w-0"
          : "min-w-0 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] sm:p-5"
      }
      aria-label={heading()}
    >
      <div class={`flex min-w-0 items-center gap-2 ${plain() ? "mb-2" : "mb-3"}`}>
        <Show
          when={props.section.collapsible}
          fallback={
            <h3
              class={
                plain()
                  ? "min-w-0 break-words text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase"
                  : "min-w-0 break-words text-sm font-semibold text-foreground"
              }
            >
              {heading()}
            </h3>
          }
        >
          <button
            type="button"
            class={`flex min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
              plain()
                ? "text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground"
                : "text-sm font-semibold text-foreground hover:text-foreground/80"
            }`}
            aria-expanded={ariaBool(expanded())}
            aria-controls={bodyId}
            onClick={() => setExpanded((open) => !open)}
          >
            <FormIcon
              name="chevron-right"
              class={`size-4 shrink-0 text-muted-foreground transition-transform ${
                expanded() ? "rotate-90" : ""
              }`}
            />
            <span class="min-w-0 break-words">{heading()}</span>
          </button>
        </Show>
      </div>
      <div
        id={bodyId}
        hidden={props.section.collapsible && !expanded()}
        class={sectionGridClass(props.section.cols, props.entries, props.maxCols)}
      >
        {props.children}
      </div>
    </section>
  );
}

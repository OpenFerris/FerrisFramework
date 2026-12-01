
import { ariaBool } from "@/lib/aria";
/**
 * Discrete-choice controls: `Select`, `Check` and `Rating`.
 *
 * The select keeps an empty option so a not-yet-chosen value is representable
 * and can be cleared; `reqd` is enforced by the core, never by the widget. The
 * rating is a real radio group (1–5), stored as text like every other value.
 */

import { For, Show } from "solid-js";

import { Checkbox, Select } from "@/components/ui/input";
import { fieldOptions } from "@/lib/form-layout";
import { t } from "@/app/text";

import type { ControlProps } from "./types";

export function SelectControl(props: ControlProps) {
  return (
    <Select
      id={props.id}
      name={props.field.fieldname}
      disabled={props.readOnly}
      value={props.field.value.text}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onBlur={() => props.onBlur()}
      onChange={(event) => props.onText(event.currentTarget.value)}
    >
      <option value="">—</option>
      <For each={fieldOptions(props.field)}>
        {(option) => <option value={option}>{option}</option>}
      </For>
    </Select>
  );
}

export function CheckControl(props: ControlProps) {
  return (
    <Checkbox
      id={props.id}
      name={props.field.fieldname}
      checked={props.field.value.checked}
      disabled={props.readOnly}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onBlur={() => props.onBlur()}
      onCheckedChange={(checked) => props.onCheck(checked)}
    />
  );
}

const STARS = [1, 2, 3, 4, 5] as const;

export function RatingControl(props: ControlProps) {
  const current = () => {
    const parsed = Number.parseInt(props.field.value.text, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const label = () => props.field.label || props.field.fieldname;
  let stars: Record<number, HTMLButtonElement | undefined> = {};
  const onKeyDown = (event: KeyboardEvent): void => {
    const direction =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (direction === 0 || props.readOnly) {
      return;
    }
    event.preventDefault();
    const next = Math.min(5, Math.max(1, (current() || 1) + direction));
    props.onText(String(next));
    props.onBlur();
    queueMicrotask(() => stars[next]?.focus());
  };
  return (
    <div
      id={props.id}
      class="flex items-center gap-0.5"
      role="radiogroup"
      aria-label={label()}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onKeyDown={onKeyDown}
    >
      <For each={STARS}>
        {(star) => {
          const filled = () => current() >= star;
          return (
            <button
              ref={(element) => (stars[star] = element)}
              type="button"
              role="radio"
              tabindex={star === (current() || 1) ? 0 : -1}
              aria-checked={ariaBool(current() === star)}
              aria-label={t("components.form.field.rating_star", [["star", String(star)]])}
              disabled={props.readOnly}
              class="rounded-sm p-0.5 transition-colors hover:bg-accent disabled:cursor-not-allowed max-md:flex max-md:min-h-10 max-md:min-w-10 max-md:items-center max-md:justify-center"
              onClick={() => {
                props.onText(current() === star ? "" : String(star));
                props.onBlur();
              }}
            >
              <span class={filled() ? "text-warning" : "text-muted-foreground"}>
                {filled() ? "★" : "☆"}
              </span>
            </button>
          );
        }}
      </For>
      <Show when={current() > 0}>
        <button
          type="button"
          class="ms-1 text-xs text-muted-foreground underline-offset-2 hover:underline"
          disabled={props.readOnly}
          onClick={() => {
            props.onText("");
            props.onBlur();
          }}
        >
          {t("components.form.field.clear")}
        </button>
      </Show>
    </div>
  );
}

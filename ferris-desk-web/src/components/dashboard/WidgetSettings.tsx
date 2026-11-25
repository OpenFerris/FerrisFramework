/**
 * One instance's settings: title, subtitle, grid footprint and the parameters
 * its definition declares.
 *
 * The panel edits a draft; "Apply" writes it into the effective list and the
 * grid normalizes. Parameters are written back with the contract's rules
 * (`applyParams`): an untouched default is never frozen into the instance, an
 * empty value removes the key, and a `Check` only stores `"0"` when the
 * definition's default is `"1"`.
 *
 * `depends_on` is deliberately not evaluated here: the form renderer's
 * expression language belongs to the form engine (M3), and inventing a second
 * one in the dashboard is exactly what ADR 0003 §4 forbids.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import { Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { t } from "@/app/text";
import {
  applyParams,
  paramControl,
  paramValue,
  resolveRefIn,
  type AppUi,
  type WidgetDef,
  type WidgetInstance,
  type WidgetParam,
} from "@/lib/dashboard";

export interface WidgetSettingsProps {
  open: boolean;
  instance: WidgetInstance | undefined;
  apps: AppUi[];
  owner: string;
  onClose: () => void;
  onApply: (instance: WidgetInstance) => void;
  onRemove: (id: string) => void;
}

export function WidgetSettings(props: WidgetSettingsProps) {
  const [label, setLabel] = createSignal("");
  const [showTitle, setShowTitle] = createSignal(true);
  const [subtitle, setSubtitle] = createSignal("");
  const [showSubtitle, setShowSubtitle] = createSignal(false);
  const [span, setSpan] = createSignal(6);
  const [rows, setRows] = createSignal(3);
  const [values, setValues] = createSignal<Record<string, string>>({});
  const [errors, setErrors] = createSignal<Record<string, string>>({});

  const definition = (): WidgetDef | undefined =>
    props.instance === undefined
      ? undefined
      : resolveRefIn(props.apps, props.owner, props.instance.widget)?.def;

  const visibleParams = (): WidgetParam[] =>
    (definition()?.params ?? []).filter((param) => !param.hidden);

  // Reset the draft whenever the panel opens on another instance.
  createEffect(() => {
    const instance = props.instance;
    if (!props.open || instance === undefined) {
      return;
    }
    setLabel(instance.label ?? "");
    setShowTitle(instance.show_title ?? true);
    setSubtitle(instance.subtitle ?? "");
    setShowSubtitle(instance.show_subtitle ?? false);
    setSpan(instance.span ?? definition()?.size?.span ?? (definition()?.type === "stat" ? 3 : 6));
    setRows(instance.rows ?? definition()?.size?.rows ?? 3);
    const next: Record<string, string> = {};
    for (const param of visibleParams()) {
      next[param.name] = paramValue(instance, param);
    }
    setValues(next);
    setErrors({});
  });

  const setValue = (name: string, value: string): void => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (current[name] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const apply = (): void => {
    const instance = props.instance;
    const def = definition();
    if (instance === undefined) {
      return;
    }
    const nextErrors: Record<string, string> = {};
    for (const param of visibleParams()) {
      if (param.required && (values()[param.name] ?? "").trim() === "") {
        nextErrors[param.name] = t("components.form.validation.required");
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    const withParams =
      def === undefined ? instance : applyParams(instance, values(), def.params);
    props.onApply({
      ...withParams,
      label: label().trim() === "" ? undefined : label().trim(),
      show_title: showTitle(),
      subtitle: subtitle().trim() === "" ? undefined : subtitle(),
      show_subtitle: showSubtitle(),
      span: span(),
      rows: rows(),
    });
  };

  return (
    <Sheet
      open={props.open}
      title={t("views.dashboard.widget_settings")}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_settings")}
      class="w-[min(22rem,100vw)]"
      footer={
        <div class="flex items-center gap-2">
          <Button
            variant="destructive"
            size="sm"
            class="mr-auto"
            onClick={() => {
              if (props.instance !== undefined) {
                props.onRemove(props.instance.id);
              }
            }}
          >
            {t("views.dashboard.remove")}
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="default" size="sm" onClick={apply}>
            {t("views.common.apply")}
          </Button>
        </div>
      }
    >
      <Show when={props.instance}>
        {(instance) => (
          <>
            <p class="truncate text-[0.7rem] text-muted-foreground">
              <code>{instance().widget}</code>
            </p>

            <label class="flex flex-col gap-1.5">
              <span class="text-xs font-medium">{t("views.dashboard.title_field")}</span>
              <Input
                value={label()}
                placeholder={t("views.dashboard.title_placeholder")}
                onInput={(event) => setLabel(event.currentTarget.value)}
              />
            </label>

            <label class="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                class="ferris-checkbox size-4 accent-primary"
                checked={showTitle()}
                onChange={(event) => setShowTitle(event.currentTarget.checked)}
              />
              <span>{t("views.dashboard.show_title")}</span>
            </label>

            <label class="flex flex-col gap-1.5">
              <span class="text-xs font-medium">{t("views.dashboard.subtitle_field")}</span>
              <Input
                value={subtitle()}
                placeholder={t("views.dashboard.subtitle_placeholder")}
                onInput={(event) => {
                  const value = event.currentTarget.value;
                  const wasUnset = props.instance?.show_subtitle === undefined;
                  setSubtitle(value);
                  if (wasUnset && value.trim() !== "") {
                    setShowSubtitle(true);
                  }
                }}
              />
            </label>

            <label class="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                class="ferris-checkbox size-4 accent-primary"
                checked={showSubtitle()}
                onChange={(event) => setShowSubtitle(event.currentTarget.checked)}
              />
              <span>{t("views.dashboard.show_subtitle")}</span>
            </label>

            <div class="flex gap-3">
              <label class="flex flex-1 flex-col gap-1.5">
                <span class="text-xs font-medium">{t("views.dashboard.columns")}</span>
                <Select
                  value={String(span())}
                  onChange={(event) => setSpan(Number.parseInt(event.currentTarget.value, 10) || 1)}
                >
                  <For each={Array.from({ length: 12 }, (_, index) => index + 1)}>
                    {(value) => <option value={String(value)}>{value}</option>}
                  </For>
                </Select>
              </label>
              <label class="flex flex-1 flex-col gap-1.5">
                <span class="text-xs font-medium">{t("views.dashboard.rows")}</span>
                <Input
                  type="number"
                  min="1"
                  max="64"
                  value={String(rows())}
                  onInput={(event) => setRows(Number.parseInt(event.currentTarget.value, 10) || 1)}
                />
              </label>
            </div>

            <Show when={visibleParams().length > 0}>
              <div class="flex flex-col gap-3 border-t border-border pt-3">
                <For each={visibleParams()}>
                  {(param) => (
                    <ParamField
                      param={param}
                      value={values()[param.name] ?? ""}
                      error={errors()[param.name]}
                      onChange={(value) => setValue(param.name, value)}
                    />
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </Show>
    </Sheet>
  );
}

function ParamField(props: {
  param: WidgetParam;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  const label = () => props.param.label ?? props.param.name;
  const control = () => paramControl(props.param);
  const description = () => props.param.description;

  return (
    <div class="flex flex-col gap-1">
      <label class="flex flex-col gap-1.5">
        <span class="flex items-center gap-1 text-xs font-medium">
          {label()}
          <Show when={props.param.required}>
            <span class="text-destructive" aria-hidden="true">
              *
            </span>
          </Show>
        </span>
        <Show when={control() === "check"}>
          <input
            type="checkbox"
            class="ferris-checkbox size-4 accent-primary"
            checked={props.value === "1"}
            disabled={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onChange={(event) => props.onChange(event.currentTarget.checked ? "1" : "0")}
          />
        </Show>
        <Show when={control() === "select"}>
          <Select
            value={props.value}
            disabled={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onChange={(event) => props.onChange(event.currentTarget.value)}
          >
            <option value="">—</option>
            <For each={props.param.options}>
              {(option) => <option value={option}>{option}</option>}
            </For>
          </Select>
        </Show>
        <Show when={control() === "number"}>
          <Input
            type="number"
            value={props.value}
            placeholder={props.param.placeholder ?? props.param.default ?? ""}
            readOnly={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onInput={(event) => props.onChange(event.currentTarget.value)}
          />
        </Show>
        <Show when={control() === "json"}>
          <Textarea
            code
            rows={3}
            value={props.value}
            placeholder={props.param.placeholder ?? props.param.default ?? ""}
            readOnly={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onInput={(event) => props.onChange(event.currentTarget.value)}
          />
        </Show>
        <Show when={control() === "date" || control() === "time"}>
          <Input
            type={control() === "date" ? "date" : "time"}
            value={props.value}
            readOnly={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onInput={(event) => props.onChange(event.currentTarget.value)}
          />
        </Show>
        <Show when={control() === "text"}>
          <Input
            value={props.value}
            placeholder={props.param.placeholder ?? props.param.default ?? ""}
            readOnly={props.param.read_only}
            aria-invalid={props.error !== undefined}
            onInput={(event) => props.onChange(event.currentTarget.value)}
          />
        </Show>
      </label>
      <Show when={description() !== undefined}>
        <p class="text-[0.65rem] text-muted-foreground">{description()}</p>
      </Show>
      <Show when={props.error !== undefined}>
        <p class="text-xs text-destructive" role="alert">
          {props.error}
        </p>
      </Show>
    </div>
  );
}

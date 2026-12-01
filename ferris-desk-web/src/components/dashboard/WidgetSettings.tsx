
/**
 * One instance's settings: title, subtitle, grid footprint and the parameters
 * its definition declares.
 *
 * The panel edits a draft; "Apply" writes it into the effective list and the
 * grid normalizes. Parameters are written back with the contract's rules
 * (`applyParams`): a non-check value equal to its definition default is not
 * frozen into the instance, an empty value removes the key, and a `Check`
 * stores `"1"` when checked and only stores `"0"` when that overrides a `"1"`
 * default. The `Estilo` section writes the instance's own `StyleSpec`, which
 * the board resolves over the definition's declared style.
 *
 * `depends_on` is deliberately not evaluated here: the form renderer's
 * expression language belongs to the form engine (M3), and inventing a second
 * one in the dashboard is exactly what ADR 0003 §4 forbids.
 */

import { createTrackedEffect, createSignal, For, Show, createEffect } from "solid-js";

import { AppSheet as Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/app/text";
import {
  applyParams,
  BORDER_TOKENS,
  MAX_BORDER_WIDTH,
  MAX_PADDING,
  MAX_RADIUS,
  paramCarriesValue,
  paramControl,
  paramFieldtype,
  paramValue,
  resolveRefIn,
  SHADOW_TOKENS,
  sizingFor,
  SURFACE_TOKENS,
  type AppUi,
  type StyleSpec,
  type WidgetDef,
  type WidgetInstance,
  type WidgetParam,
} from "@/lib/dashboard";
import { ParamField } from "./ParamField";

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
  const [style, setStyle] = createSignal<StyleSpec>({});

  const definition = (): WidgetDef | undefined =>
    props.instance === undefined
      ? undefined
      : resolveRefIn(props.apps, props.owner, props.instance.widget)?.def;

  const visibleParams = (): WidgetParam[] =>
    (definition()?.params ?? []).filter((param) => !param.hidden);

  const paramRows = (): ParamRow[] =>
    buildParamRows(visibleParams(), t("views.dashboard.settings"));

  // Reset the draft whenever the panel opens on another instance.
  createEffect(
    () => [props.open, props.instance, props.apps, props.owner] as const,
    ([open, instance]) => {
      if (!open || instance === undefined) {
        return;
      }
    setLabel(instance.label ?? "");
    setShowTitle(instance.show_title ?? true);
    setSubtitle(instance.subtitle ?? "");
    setShowSubtitle(instance.show_subtitle ?? false);
    const sizing = sizingFor(props.apps, props.owner, instance.widget);
    setSpan(instance.span ?? sizing.size.span);
    setRows(instance.rows ?? sizing.size.rows);
    setStyle(instance.style === undefined ? {} : { ...instance.style });
    const next: Record<string, string> = {};
    for (const param of visibleParams()) {
      next[param.name] = paramValue(instance, param);
    }
      setValues(next);
      setErrors({});
    },
  );

  const updateStyle = (patch: Partial<StyleSpec>): void => {
    setStyle((current) => {
      const merged = { ...current, ...patch };
      return Object.values(merged).every((value) => value === undefined) ? {} : merged;
    });
  };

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
      if (!paramCarriesValue(param) || param.read_only) {
        continue;
      }
      const value = values()[param.name] ?? "";
      if (param.required && value.trim() === "") {
        nextErrors[param.name] = t("components.form.validation.required");
        continue;
      }
      const control = paramControl(param);
      if (value.trim() !== "" && control === "number" && !Number.isFinite(Number(value))) {
        nextErrors[param.name] = t("components.form.validation.number");
      }
      if (value.trim() !== "" && control === "json") {
        try {
          JSON.parse(value);
        } catch {
          nextErrors[param.name] = t("components.form.validation.json");
        }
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
      style:
        Object.values(style()).every((value) => value === undefined) ? undefined : style(),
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
              <Checkbox
                checked={showTitle()}
                onCheckedChange={(checked) => setShowTitle(checked)}
              />
              <span>{t("views.dashboard.show_title")}</span>
            </label>
            <p class="text-[0.65rem] text-muted-foreground">
              {t("views.dashboard.host_paints_note")}
            </p>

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
              <Checkbox
                checked={showSubtitle()}
                onCheckedChange={(checked) => setShowSubtitle(checked)}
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

        <section class="flex flex-col gap-3 border-t border-border pt-3">
          <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
            {t("views.dashboard.style.section")}
          </h3>
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">{t("views.dashboard.style.background")}</span>
            <Select
              value={style().background ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                updateStyle({
                  background: value === "" ? undefined : value,
                  background_custom: undefined,
                });
              }}
            >
              <option value="">{t("views.dashboard.style.default")}</option>
              <option value="none">{t("views.dashboard.style.no_background")}</option>
              <For each={SURFACE_TOKENS}>
                {([token, key]) => <option value={token}>{t(key)}</option>}
              </For>
            </Select>
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">{t("views.dashboard.style.custom_color")}</span>
            <Input
              value={displayCustom(style().background_custom)}
              placeholder="--token"
              onInput={(event) => {
                const value = normaliseCustom(event.currentTarget.value);
                updateStyle({ background: undefined, background_custom: value });
              }}
            />
            <span class="text-[0.65rem] text-muted-foreground">
              {t("views.dashboard.style.custom_hint")}
            </span>
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">{t("views.dashboard.style.border")}</span>
            <Select
              value={style().border_color ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                updateStyle({ border_color: value === "" ? undefined : value });
              }}
            >
              <option value="">{t("views.dashboard.style.default")}</option>
              <For each={BORDER_TOKENS}>
                {([token, key]) => <option value={token}>{t(key)}</option>}
              </For>
            </Select>
          </label>
          <StyleNumber
            label={t("views.dashboard.style.border_width")}
            hint={t("views.dashboard.style.border_width_hint")}
            value={style().border_width}
            max={MAX_BORDER_WIDTH}
            onChange={(value) => updateStyle({ border_width: value })}
          />
          <StyleNumber
            label={t("views.dashboard.style.radius")}
            hint={t("views.dashboard.style.radius_hint")}
            value={style().border_radius}
            max={MAX_RADIUS}
            onChange={(value) => updateStyle({ border_radius: value })}
          />
          <StyleNumber
            label={t("views.dashboard.style.padding")}
            hint={t("views.dashboard.style.padding_hint")}
            value={style().padding}
            max={MAX_PADDING}
            onChange={(value) => updateStyle({ padding: value })}
          />
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">{t("views.dashboard.style.shadow")}</span>
            <Select
              value={style().shadow ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                updateStyle({ shadow: value === "" ? undefined : value });
              }}
            >
              <option value="">{t("views.dashboard.style.default")}</option>
              <For each={SHADOW_TOKENS}>
                {([token, key]) => <option value={token}>{t(key)}</option>}
              </For>
            </Select>
          </label>
        </section>

        <Show when={visibleParams().length > 0}>
          <div class="flex flex-col gap-3 border-t border-border pt-3">
            <For each={paramRows()}>
              {(row) => (
                <Show
                  when={row.kind === "heading"}
                  fallback={
                    <Show when={row.kind === "param" ? row.param : undefined}>
                      {(param) => (
                        <ParamField
                          param={param()}
                          value={values()[param().name] ?? ""}
                          error={errors()[param().name]}
                          onChange={(value) => setValue(param().name, value)}
                        />
                      )}
                    </Show>
                  }
                >
                  <h4 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
                    {(row as { kind: "heading"; label: string }).label}
                  </h4>
                </Show>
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

/**
 * The `background_custom` value a typed answer means.
 *
 * `--token` is a reference to a theme token and is wrapped as `var(--token)`;
 * anything else is passed through for the board's validator (a hex, a colour
 * function or a keyword). Empty clears the override.
 */
function normaliseCustom(value: string): string | undefined {
  const clean = value.trim();
  if (clean === "") {
    return undefined;
  }
  return /^--[A-Za-z0-9-]+$/.test(clean) ? `var(${clean})` : clean;
}

/** The editor shows a token as the operator typed it, not wrapped in `var()`. */
function displayCustom(value: string | undefined): string {
  const match = /^var\((--[A-Za-z0-9-]+)\)$/.exec((value ?? "").trim());
  return match?.[1] ?? value ?? "";
}

/** A bounded number where an empty input means "inherit", never zero. */
function StyleNumber(props: {
  label: string;
  hint?: string;
  value: number | undefined;
  max: number;
  onChange: (value: number | undefined) => void;
}) {
  return (
    <label class="flex flex-col gap-1.5">
      <span class="text-xs font-medium">{props.label}</span>
      <Input
        type="number"
        min="0"
        max={String(props.max)}
        value={props.value === undefined ? "" : String(props.value)}
        onInput={(event) => {
          const raw = event.currentTarget.value.trim();
          if (raw === "") {
            props.onChange(undefined);
            return;
          }
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed)) {
            props.onChange(Math.min(Math.max(parsed, 0), props.max));
          }
        }}
      />
      <Show when={props.hint !== undefined}>
        <span class="text-[0.65rem] text-muted-foreground">{props.hint}</span>
      </Show>
    </label>
  );
}

type ParamRow =
  | { kind: "heading"; label: string }
  | { kind: "param"; param: WidgetParam };

const LAYOUT_MARKERS: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
]);

/**
 * The panel's field order: a definition that declares layout markers keeps
 * them (a `Column Break` has no columns to break here, so it is skipped); a
 * definition without them gets a section per `group`, the shape the properties
 * panel has always had. Display-only and layout params still take their place,
 * they simply never write a value (`applyParams` skips them).
 */
function buildParamRows(params: WidgetParam[], fallbackSection: string): ParamRow[] {
  const rows: ParamRow[] = [];
  const declaredLayout = params.some((param) =>
    LAYOUT_MARKERS.has(paramFieldtype(param)),
  );
  let current: string | null = null;
  for (const param of params) {
    const fieldtype = paramFieldtype(param);
    if (declaredLayout) {
      if (fieldtype === "Column Break" || fieldtype === "HTML") {
        continue;
      }
      if (fieldtype === "Tab Break" || fieldtype === "Section Break" || fieldtype === "Heading") {
        rows.push({ kind: "heading", label: (param.label ?? "").trim() || param.name });
        continue;
      }
      rows.push({ kind: "param", param });
      continue;
    }
    if (fieldtype === "HTML") {
      continue;
    }
    if (fieldtype === "Heading") {
      rows.push({ kind: "heading", label: (param.label ?? "").trim() || param.name });
      continue;
    }
    const group = (param.group ?? "").trim() || fallbackSection;
    if (group !== current) {
      rows.push({ kind: "heading", label: group });
      current = group;
    }
    rows.push({ kind: "param", param });
  }
  return rows;
}

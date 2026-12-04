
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
 * Parameters are laid out like a form: `Tab Break`, `Section Break` and
 * `Column Break` arrange tabs, sections and columns, and `depends_on` is
 * evaluated by the core's own rule engine (`evaluateRule` over the wasm
 * artifact, never a second language). The panel and validation read the same
 * painted projection, so a conditionally hidden parameter is neither drawn nor
 * able to block "Apply"; a draft still keeps every stored value.
 */

import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { SectionCard } from "@/components/form/SectionCard";
import { AppSheet as Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/app/text";
import {
  applyParams,
  BORDER_TOKENS,
  MAX_BORDER_WIDTH,
  MAX_PADDING,
  MAX_RADIUS,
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
import { isWideField } from "@/lib/form-layout";
import { evaluateRule, loadDesk, type RulesArtifact } from "@/lib/wasm";
import type { FormSection } from "@/types/bridge";
import { ParamField } from "./ParamField";
import {
  buildParamLayout,
  paintedParams,
  validateParamValues,
  visibleParamNames,
  type ParamEntry,
  type ParamErrorCode,
  type ParamSection,
} from "./param-layout";
import { paramFieldState } from "./param-state";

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
  const [activeTab, setActiveTab] = createSignal("");
  /** The core's rule engine, loaded on first use; `null` fails open. */
  const [rules, setRules] = createSignal<RulesArtifact | null>(null);

  const definition = (): WidgetDef | undefined =>
    props.instance === undefined
      ? undefined
      : resolveRefIn(props.apps, props.owner, props.instance.widget)?.def;

  const params = (): WidgetParam[] => definition()?.params ?? [];

  /**
   * Only a definition that declares a condition pays for the artifact: an
   * unconditional panel keeps working (and stays cheap) without it.
   */
  createEffect(
    () => [props.open, props.instance, rules()] as const,
    ([open, , loaded]) => {
      if (!open || loaded !== null) {
        return;
      }
      if (!params().some((param) => param.depends_on !== undefined)) {
        return;
      }
      void loadDesk("form").then((loaded) => {
        if (loaded.ok) {
          setRules(loaded.module);
        }
      });
    },
  );

  /**
   * The names the current draft makes visible: `param.hidden` plus the core's
   * `depends_on` result. `evaluateRule` fails open while the artifact loads.
   */
  const visible = createMemo(() =>
    visibleParamNames(params(), values(), (expression, fieldsJson) =>
      evaluateRule(rules(), expression, fieldsJson),
    ),
  );

  const paramTabs = createMemo(() =>
    buildParamLayout(params(), (param) => visible().has(param.name)),
  );

  /** The active tab, falling back when the draft hides the selected one. */
  const tabKey = (): string => {
    const tabs = paramTabs();
    return tabs.some((tab) => tab.key === activeTab()) ? activeTab() : (tabs[0]?.key ?? "");
  };

  const currentSections = (): ParamSection[] =>
    paramTabs().find((tab) => tab.key === tabKey())?.sections ?? [];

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
      // Seed every parameter, including the ones a condition hides right now:
      // `applyParams` writes the draft back, and an unseeded hidden value would
      // be erased on Apply.
      const next: Record<string, string> = {};
      for (const param of params()) {
        next[param.name] = paramValue(instance, param);
      }
      setValues(next);
      setErrors({});
      setActiveTab("");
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
    const codes = validateParamValues(paintedParams(paramTabs()), values());
    for (const [name, code] of Object.entries(codes)) {
      nextErrors[name] = t(PARAM_ERROR_KEYS[code]);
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

        <Show when={paramTabs().length > 0}>
          <div class="flex flex-col gap-3 border-t border-border pt-3">
            <Tabs
              value={tabKey()}
              onValueChange={(value) => setActiveTab(value ?? "")}
              class="w-full"
            >
              <Show when={paramTabs().length > 1}>
                <TabsList
                  variant="line"
                  class="w-full justify-start overflow-x-auto border-b border-border"
                >
                  <For each={paramTabs()} keyed={false}>
                    {(tab) => (
                      <TabsTrigger
                        value={tab().key}
                        class="flex-none px-2 pb-2 text-xs data-[selected]:font-semibold"
                      >
                        {tab().label === "" ? t("components.form.general") : tab().label}
                      </TabsTrigger>
                    )}
                  </For>
                </TabsList>
              </Show>

              <TabsContent value={tabKey()}>
                <div class="flex flex-col gap-4 py-3">
                  <For each={currentSections()} keyed={false}>
                    {(section) => (
                      <SectionCard
                        section={paramFormSection(section())}
                        entries={section().entries.length}
                        maxCols={2}
                        variant="plain"
                      >
                        <For each={section().entries} keyed={false}>
                          {(entry) => (
                            <Show
                              when={paramOf(entry())}
                              fallback={
                                <h4 class="[grid-column:1/-1] text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
                                  {headingOf(entry())}
                                </h4>
                              }
                            >
                              {(param) => (
                                <div
                                  class={
                                    isWideField(
                                      paramFieldState(
                                        param(),
                                        values()[param().name] ?? "",
                                      ),
                                    )
                                      ? "min-w-0 [grid-column:1/-1]"
                                      : "min-w-0"
                                  }
                                >
                                  <ParamField
                                    param={param()}
                                    value={values()[param().name] ?? ""}
                                    error={errors()[param().name]}
                                    onChange={(value) => setValue(param().name, value)}
                                  />
                                </div>
                              )}
                            </Show>
                          )}
                        </For>
                      </SectionCard>
                    )}
                  </For>
                </div>
              </TabsContent>
            </Tabs>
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

/** A parameter error code and the catalogue message it paints. */
const PARAM_ERROR_KEYS: Record<ParamErrorCode, string> = {
  required: "components.form.validation.required",
  number: "components.form.validation.number",
  json: "components.form.validation.json",
};

/** The published shape `SectionCard` reads; the panel only fills its heading. */
function paramFormSection(section: ParamSection): FormSection {
  return {
    tab: "",
    heading: section.label,
    cols: section.columns,
    collapsible: section.collapsible,
    collapsed: section.collapsed,
    items: [],
  };
}

function paramOf(entry: ParamEntry): WidgetParam | undefined {
  return entry.kind === "param" ? entry.param : undefined;
}

function headingOf(entry: ParamEntry): string | undefined {
  return entry.kind === "heading" ? entry.label : undefined;
}

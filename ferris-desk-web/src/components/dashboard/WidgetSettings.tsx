
/**
 * One instance's settings: title, subtitle and the parameters its definition
 * declares. Its grid footprint is changed by dragging/resizing on the board,
 * never from this panel.
 *
 * Every edit is live: each change writes the instance immediately so the board
 * beside the inspector repaints as you type or toggle (Cancel/Save in the bar
 * still discard or persist the whole edit session). Parameters are written
 * back with the contract's rules (`applyParams`): a non-check value equal to
 * its definition default is not frozen into the instance, an empty value
 * removes the key, and a `Check` stores `"1"` when checked and only stores
 * `"0"` when that overrides a `"1"` default. An invalid parameter shows its
 * validation error and keeps its last valid value on the board instead of
 * sending the broken value. The `Personalización` tab writes the instance's
 * own `StyleSpec`, which the board resolves over the definition's declared
 * style.
 *
 * The modal preview renders the **real widget** (`WidgetHost`) with the live
 * title, parameters and style, sized from its own footprint on the fixed grid.
 *
 * Parameters are laid out like a form: `Tab Break`, `Section Break` and
 * `Column Break` arrange tabs, sections and columns, and `depends_on` is
 * evaluated by the core's own rule engine (`evaluateRule` over the wasm
 * artifact, never a second language). The panel and validation read the same
 * painted projection, so a conditionally hidden parameter is neither drawn nor
 * able to block "Apply"; a draft still keeps every stored value.
 */

import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";

import { SectionCard } from "@/components/form/SectionCard";
import { AppSheet as Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/app/text";
import { ariaBool } from "@/lib/aria";
import {
  applyParams,
  BORDER_TOKENS,
  innerStage,
  MAX_BORDER_WIDTH,
  MAX_PADDING,
  MAX_RADIUS,
  paramValue,
  resolveRefIn,
  SHADOW_TOKENS,
  sizingFor,
  type Stage,
  SURFACE_TOKENS,
  tileVars,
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
import { WidgetHost } from "./WidgetHost";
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
import {
  parseVisibilityCondition,
  VISIBILITY_ERROR_KEYS,
  VISIBILITY_PARAM,
} from "./visibility-conditions";

export interface WidgetSettingsProps {
  stage: Stage;
  open: boolean;
  /** Dock the panel in the dashboard instead of opening a modal sheet. */
  inline?: boolean;
  instance: WidgetInstance | undefined;
  apps: AppUi[];
  owner: string;
  onClose: () => void;
  /** Called on every edit with the complete instance to paint live. */
  onChange: (instance: WidgetInstance) => void;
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
  const [visibilityText, setVisibilityText] = createSignal("");
  const [visibilityStored, setVisibilityStored] = createSignal("");
  const [visibilityError, setVisibilityError] = createSignal<string | null>(null);
  const [activeTab, setActiveTab] = createSignal("");
  const [topTab, setTopTab] = createSignal<"layout" | "parameters" | "customization" | "advanced">("layout");
  /** The core's rule engine, loaded on first use; `null` fails open. */
  const [rules, setRules] = createSignal<RulesArtifact | null>(null);

  const definition = (): WidgetDef | undefined =>
    props.instance === undefined
      ? undefined
      : resolveRefIn(props.apps, props.owner, props.instance.widget)?.def;

  // Stable primitive projections: a live edit replaces the instance object on
  // every keystroke, so the controls must reset on a different id/widget, not
  // on a new instance object for the same widget.
  const instanceId = createMemo(() => props.instance?.id);
  const instanceWidget = createMemo(() => props.instance?.widget);

  const params = (): WidgetParam[] => definition()?.params ?? [];

  /**
   * Only a definition that declares a condition pays for the artifact: an
   * unconditional panel keeps working (and stays cheap) without it.
   */
  createEffect(
    () => [props.open, instanceWidget(), rules()] as const,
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

  // Reset the local controls only when the panel opens on another instance:
  // a live edit updates `props.instance` on every keystroke and must not wipe
  // the inputs or jump back to the first tab.
  createEffect(
    () => [props.open, instanceId(), props.apps, props.owner] as const,
    ([open, id]) => {
      const instance = untrack(() => props.instance);
      if (!open || instance === undefined || id === undefined) {
        return;
      }
      setLabel(instance.label ?? "");
      setShowTitle(instance.show_title ?? true);
      setSubtitle(instance.subtitle ?? "");
      setShowSubtitle(instance.show_subtitle ?? false);
      const sizing = sizingFor(props.apps, props.owner, instance.widget, props.stage);
      setSpan(instance.span ?? sizing.size.span);
      setRows(instance.rows ?? sizing.size.rows);
      setStyle(instance.style === undefined ? {} : { ...instance.style });
      const visibility =
        instance.params.find(([name]) => name === VISIBILITY_PARAM)?.[1] ?? "";
      setVisibilityText(visibility);
      setVisibilityStored(visibility);
      setVisibilityError(null);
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
      setTopTab("layout");
    },
  );

  interface LiveOverride {
    label?: string;
    showTitle?: boolean;
    subtitle?: string;
    showSubtitle?: boolean;
    values?: Record<string, string>;
    style?: StyleSpec;
    visibility?: string;
  }

  /**
   * The complete instance the board and the preview read: current controls
   * over the stored instance, with parameters normalized by the same
   * `applyParams` rule the save path uses. A painted parameter with a
   * validation error keeps its last valid stored value, so an intermediate
   * invalid keystroke never paints a broken widget.
   */
  const liveInstance = (override: LiveOverride = {}): WidgetInstance | undefined => {
    const current = props.instance;
    if (current === undefined) {
      return undefined;
    }
    const def = definition();
    const nextLabel = override.label ?? label();
    const nextShowTitle = override.showTitle ?? showTitle();
    const nextSubtitle = override.subtitle ?? subtitle();
    const nextShowSubtitle = override.showSubtitle ?? showSubtitle();
    const nextValues = override.values ?? values();
    const nextStyle = override.style ?? style();
    const names = visibleParamNames(params(), nextValues, (expression, fieldsJson) =>
      evaluateRule(rules(), expression, fieldsJson),
    );
    const painted = paintedParams(
      buildParamLayout(params(), (param) => names.has(param.name)),
    );
    const invalid = validateParamValues(painted, nextValues);
    const source: Record<string, string> = { ...nextValues };
    for (const name of Object.keys(invalid)) {
      const param = params().find((entry) => entry.name === name);
      if (param !== undefined) {
        source[name] = paramValue(current, param);
      }
    }
    const withParams =
      def === undefined ? current : applyParams(current, source, def.params);
    const visibility = (override.visibility ?? visibilityStored()).trim();
    const nextParams: Array<[string, string]> = withParams.params.filter(
      ([name]) => name !== VISIBILITY_PARAM,
    );
    if (visibility !== "") {
      nextParams.push([VISIBILITY_PARAM, visibility]);
    }
    return {
      ...withParams,
      params: nextParams,
      label: nextLabel.trim() === "" ? undefined : nextLabel.trim(),
      show_title: nextShowTitle,
      subtitle: nextSubtitle.trim() === "" ? undefined : nextSubtitle,
      show_subtitle: nextShowSubtitle,
      // Geometry belongs to drag/resize; preserve it rather than overwriting
      // with the values captured when the panel opened.
      span: current.span ?? span(),
      rows: current.rows ?? rows(),
      style: Object.values(nextStyle).every((value) => value === undefined)
        ? undefined
        : nextStyle,
    };
  };

  const emitLive = (override: LiveOverride = {}): void => {
    const next = liveInstance(override);
    if (next !== undefined) {
      props.onChange(next);
    }
  };

  const updateVisibility = (raw: string): void => {
    setVisibilityText(raw);
    if (raw.trim() === "") {
      setVisibilityError(null);
      setVisibilityStored("");
      emitLive({ visibility: "" });
      return;
    }
    const parsed = parseVisibilityCondition(raw);
    if (!parsed.ok) {
      setVisibilityError(t(VISIBILITY_ERROR_KEYS[parsed.error]));
      return;
    }
    setVisibilityError(null);
    const clean = raw.trim();
    setVisibilityStored(clean);
    emitLive({ visibility: clean });
  };

  const updateStyle = (patch: Partial<StyleSpec>): void => {
    const merged = { ...style(), ...patch };
    const next =
      Object.values(merged).every((value) => value === undefined) ? {} : merged;
    setStyle(next);
    emitLive({ style: next });
  };

  const setValue = (name: string, value: string): void => {
    const nextValues = { ...values(), [name]: value };
    setValues(nextValues);
    const param = params().find((entry) => entry.name === name);
    if (param !== undefined) {
      const code = validateParamValues([param], nextValues)[name];
      setErrors((current) => {
        if (code === undefined) {
          if (current[name] === undefined) {
            return current;
          }
          const next = { ...current };
          delete next[name];
          return next;
        }
        return { ...current, [name]: t(PARAM_ERROR_KEYS[code]) };
      });
    }
    emitLive({ values: nextValues });
  };

  /** The instance the modal preview mounts; the live board uses `emitLive`. */
  const previewInstance = (): WidgetInstance =>
    liveInstance() ?? { id: "", widget: "", params: [] };

  return (
    <Sheet
      open={props.open}
      inline={props.inline}
      title={t("views.dashboard.widget_settings")}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_settings")}
      class="w-[min(24rem,100vw)]"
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
        </div>
      }
    >
      <Show when={props.instance}>
        {(instance) => (
          <>
            {/* Live preview: the real widget with the draft's title, parameters
                and style, in the free area to the left of the drawer.
                Decorative — no pointer events, hidden on narrow screens. */}
            <Show when={!props.inline}>
              <div
                class="pointer-events-none fixed inset-y-0 left-64 right-0 z-0 hidden items-center justify-center p-6 lg:flex lg:right-[min(24rem,100vw)]"
                aria-hidden="true"
              >
                <WidgetPreview
                  apps={props.apps}
                  owner={props.owner}
                  stage={props.stage}
                  instance={previewInstance()}
                  span={span()}
                  rows={rows()}
                />
              </div>
            </Show>

            <p class="truncate text-[0.7rem] text-muted-foreground">
              <code>{instance().widget}</code>
            </p>

            <Tabs
              value={topTab()}
              onValueChange={(value) =>
                setTopTab(
                  (value as
                    | "layout"
                    | "parameters"
                    | "customization"
                    | "advanced"
                    | undefined) ?? "layout",
                )
              }
              class="w-full"
            >
              <TabsList
                variant="line"
                class="w-full justify-start overflow-x-auto border-b border-border"
              >
                <TabsTrigger value="layout" class="flex-none px-3 pb-2 text-xs data-[selected]:font-semibold">
                  {t("views.dashboard.tab.layout")}
                </TabsTrigger>
                <Show when={paramTabs().length > 0}>
                  <TabsTrigger value="parameters" class="flex-none px-3 pb-2 text-xs data-[selected]:font-semibold">
                    {t("views.dashboard.tab.parameters")}
                  </TabsTrigger>
                </Show>
                <TabsTrigger value="customization" class="flex-none px-3 pb-2 text-xs data-[selected]:font-semibold">
                  {t("views.dashboard.tab.customization")}
                </TabsTrigger>
                <TabsTrigger value="advanced" class="flex-none px-3 pb-2 text-xs data-[selected]:font-semibold">
                  {t("views.dashboard.tab.advanced")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="layout" class="ferris-inspector-tab">
                <div class="flex flex-col gap-3 py-3">
                  <label class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium">{t("views.dashboard.title_field")}</span>
                    <Input
                      value={label()}
                      placeholder={t("views.dashboard.title_placeholder")}
                      onInput={(event) => {
                        const value = event.currentTarget.value;
                        setLabel(value);
                        emitLive({ label: value });
                      }}
                    />
                  </label>
                  <label class="flex items-center gap-2 text-xs">
                    <Checkbox
                      checked={showTitle()}
                      onCheckedChange={(checked) => {
                        setShowTitle(checked);
                        emitLive({ showTitle: checked });
                      }}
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
                        let show = showSubtitle();
                        if (wasUnset && value.trim() !== "") {
                          setShowSubtitle(true);
                          show = true;
                        }
                        emitLive({ subtitle: value, showSubtitle: show });
                      }}
                    />
                  </label>
                  <label class="flex items-center gap-2 text-xs">
                    <Checkbox
                      checked={showSubtitle()}
                      onCheckedChange={(checked) => {
                        setShowSubtitle(checked);
                        emitLive({ showSubtitle: checked });
                      }}
                    />
                    <span>{t("views.dashboard.show_subtitle")}</span>
                  </label>
                  <p class="text-[0.65rem] text-muted-foreground">
                    {t("views.dashboard.host_paints_note")}
                  </p>
                  <p class="text-[0.65rem] text-muted-foreground">
                    {t("views.dashboard.size_hint")}
                  </p>
                </div>
              </TabsContent>

              <Show when={paramTabs().length > 0}>
                <TabsContent value="parameters" class="ferris-inspector-tab">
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

                    <TabsContent value={tabKey()} class="ferris-inspector-tab">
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
                </TabsContent>
              </Show>

              <TabsContent value="customization" class="ferris-inspector-tab">
                <div class="flex flex-col gap-3 py-3">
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
                </div>
              </TabsContent>

              <TabsContent value="advanced" class="ferris-inspector-tab">
                <div class="flex flex-col gap-3 py-3">
                  <label class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium">
                      {t("views.dashboard.visibility.title")}
                    </span>
                    <Textarea
                      code
                      rows={8}
                      spellcheck={false}
                      value={visibilityText()}
                      aria-invalid={ariaBool(visibilityError() !== null)}
                      onInput={(event) => updateVisibility(event.currentTarget.value)}
                    />
                  </label>
                  <Show when={visibilityError()}>
                    {(message) => (
                      <p class="text-xs text-destructive" role="alert">
                        {message()}
                      </p>
                    )}
                  </Show>
                  <p class="text-[0.65rem] leading-snug text-muted-foreground">
                    {t("views.dashboard.visibility.hint")}
                  </p>
                </div>
              </TabsContent>
            </Tabs>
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

/**
 * The **real widget** (`WidgetHost`) with the draft's title, parameters and
 * style, sized from its footprint on the fixed 64-column grid. It measures its
 * own width so a wide widget fits the free area; the container disables pointer
 * events, so the preview never intercepts the drawer's controls.
 */
function WidgetPreview(props: {
  apps: AppUi[];
  owner: string;
  stage: Stage;
  instance: WidgetInstance;
  span: number;
  rows: number;
}) {
  const [width, setWidth] = createSignal(520);
  let frameRef: HTMLDivElement | undefined;
  onSettled(() => {
    if (frameRef === undefined) {
      return;
    }
    const measure = (): void => {
      if (frameRef !== undefined) {
        setWidth(Math.min(640, Math.max(220, frameRef.clientWidth)));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frameRef);
    return () => observer.disconnect();
  });

  // A mobile widget is physically tall: cap the cell pitch so the preview box
  // stays inside the drawer instead of growing to the stage's full height.
  const MAX_PREVIEW_HEIGHT = 420;
  const gap = props.stage.gapPx;
  const pitch = (): number =>
    Math.min(
      width() / props.stage.columns,
      (MAX_PREVIEW_HEIGHT + gap) / Math.max(props.rows, 1),
    );
  const boxWidth = (): number => Math.max(props.span, 1) * pitch() - gap;
  const boxHeight = (): number => Math.max(props.rows, 1) * pitch() - gap;

  const paint = (): string => {
    const style = props.instance.style ?? {};
    let vars = tileVars(style);
    if (style.background === undefined && style.background_custom === undefined) {
      vars += " --ferris-tile-bg: var(--card);";
    }
    if (style.border_color === undefined) {
      vars += " --ferris-tile-border-color: var(--border);";
    }
    if (style.border_width === undefined) {
      vars += " --ferris-tile-border-width: 1px;";
    }
    if (style.border_radius === undefined) {
      vars += " --ferris-tile-radius: 12px;";
    }
    if (style.shadow === undefined) {
      vars += " --ferris-tile-shadow: var(--shadow-soft);";
    }
    return vars;
  };

  return (
    <div
      ref={(node) => (frameRef = node)}
      class="flex w-full max-w-[42rem] items-center justify-center"
    >
      <div
        class="ferris-dashboard-tile flex flex-col overflow-hidden"
        style={`${paint()} width: ${boxWidth()}px; height: ${boxHeight()}px;`}
      >
        <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
          <WidgetHost
            apps={props.apps}
            defaultOwner={props.owner}
            reference={props.instance.widget}
            instanceId={props.instance.id}
            label={props.instance.label}
            showTitle={props.instance.show_title}
            subtitle={props.instance.subtitle}
            showSubtitle={props.instance.show_subtitle}
            params={props.instance.params}
            refresh={0}
            containerChildren={props.instance.children ?? []}
            containerStage={innerStage(
              props.stage,
              Math.max(props.span, 1),
              Math.max(props.rows, 1),
            )}
          />
        </div>
      </div>
    </div>
  );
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

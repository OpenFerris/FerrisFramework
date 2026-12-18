/**
 * The parameter form of an action, painted by the dashboard's engine.
 *
 * `DocType Action.params` is the same `Widget Param` child table a dashboard
 * widget declares, so the action dialog does not grow a second form engine:
 * `buildParamLayout` decides tabs/sections/columns from the layout markers,
 * `ParamField` picks the control from `value-type`, and `validateParamValues`
 * is the same required/number/JSON check the widget settings drawer applies.
 *
 * This component is the painted body only. `ActionDialog` owns the draft, the
 * validation and the footer, because a dialog has one footer and the Apply
 * button must see the same `paintedParams` projection as the fields.
 */

import { For, Show } from "solid-js";

import { t } from "@/app/text";
import { SectionCard } from "@/components/form/SectionCard";
import { ParamField } from "@/components/dashboard/ParamField";
import type {
  ParamEntry,
  ParamSection,
  ParamTab,
} from "@/components/dashboard/param-layout";
import { paramFieldState } from "@/components/dashboard/param-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { paramCarriesValue } from "@/lib/dashboard";
import { isWideField } from "@/lib/form-layout";
import type { ParamDef } from "@/lib/params";
import type { FormSection } from "@/types/bridge";

export interface ActionParamsProps {
  tabs: readonly ParamTab[];
  /** The active tab key; `ActionDialog` owns the fallback when one is hidden. */
  tabKey: string;
  onTabChange: (key: string) => void;
  values: Readonly<Record<string, string>>;
  errors: Readonly<Record<string, string>>;
  onChange: (name: string, value: string) => void;
}

export function ActionParams(props: ActionParamsProps) {
  const sections = (): ParamSection[] =>
    props.tabs.find((tab) => tab.key === props.tabKey)?.sections ?? [];

  return (
    <Tabs
      value={props.tabKey}
      onValueChange={(value) => props.onTabChange(value ?? "")}
      class="w-full"
    >
      <Show when={props.tabs.length > 1}>
        <TabsList
          variant="line"
          class="w-full justify-start overflow-x-auto border-b border-border"
        >
          <For each={props.tabs} keyed={false}>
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

      <TabsContent value={props.tabKey}>
        <div class="flex flex-col gap-4 py-3">
          <For each={sections()} keyed={false}>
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
                              paramFieldState(param(), props.values[param().name] ?? ""),
                            )
                              ? "min-w-0 [grid-column:1/-1]"
                              : "min-w-0"
                          }
                        >
                          <ParamField
                            param={param()}
                            value={props.values[param().name] ?? ""}
                            error={props.errors[param().name]}
                            onChange={(value) => props.onChange(param().name, value)}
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
  );
}

/**
 * The initial draft: every declaration that can carry a value, seeded with its
 * default. Layout markers and display-only fields are skipped, exactly as the
 * dashboard's `applyParams` skips them.
 */
export function defaultParamValues(
  params: readonly ParamDef[],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const param of params) {
    if (!paramCarriesValue(param)) {
      continue;
    }
    values[param.name] = param.default ?? "";
  }
  return values;
}

/**
 * The `args` an action submission carries: the declared values only, never the
 * layout marker names (the server rejects unknown keys).
 */
export function actionArgs(
  params: readonly ParamDef[],
  values: Readonly<Record<string, string>>,
): Record<string, string> {
  const args: Record<string, string> = {};
  for (const param of params) {
    if (!paramCarriesValue(param)) {
      continue;
    }
    args[param.name] = values[param.name] ?? param.default ?? "";
  }
  return args;
}

/** The published shape `SectionCard` reads; the dialog only fills its heading. */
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

function paramOf(entry: ParamEntry): ParamDef | undefined {
  return entry.kind === "param" ? entry.param : undefined;
}

function headingOf(entry: ParamEntry): string | undefined {
  return entry.kind === "heading" ? entry.label : undefined;
}

/**
 * The painted side of the layout editor: tabs → sections → field rows.
 *
 * Every row is a selectable strip with its drag handle, its metadata badges
 * and the two move buttons. The canvas owns no write: it reports selection,
 * drag and move intents to `LayoutEditor`, which owns the property setters.
 */

import { For, Show } from "solid-js";

import { ariaBool, boolAttr } from "@/lib/aria";
import { fieldLabel, itemIndex } from "@/lib/form-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { t } from "@/app/text";
import type { FieldState, FormView } from "@/types/bridge";

import type { LayoutDrag } from "./layout-drag";
import {
  columnBreaksFor,
  isBreak,
  sectionBreakFor,
  tabBreakFor,
} from "./layout-fields";

export interface LayoutCanvasProps {
  view: FormView;
  fields: readonly FieldState[];
  selected: string | null;
  saving: boolean;
  drag: LayoutDrag;
  onSelect: (fieldname: string) => void;
  onMoveUp: (fieldname: string) => void;
  onMoveDown: (fieldname: string) => void;
}

export function LayoutCanvas(props: LayoutCanvasProps) {
  return (
    <For each={props.view.tabs}>
      {(tab) => {
        const tabValue = () => tab[0];
        const tabLabel = () => tab[1];
        const tabBreak = () => tabBreakFor(props.fields, tabValue());
        return (
          <div class="flex min-w-0 flex-col gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-sm font-semibold text-foreground">
                {tabLabel() === "" ? t("components.form.general") : tabLabel()}
              </h2>
              <Show when={tabBreak()}>
                {(field) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    class="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() => props.onSelect(field().fieldname)}
                  >
                    {t("components.form.layout.tab_properties")}
                  </Button>
                )}
              </Show>
            </div>

            <For
              each={props.view.sections.filter((section) => section.tab === tabValue())}
            >
              {(section) => {
                const breakField = () =>
                  sectionBreakFor(props.view.sections, props.fields, section.tab, section.heading);
                return (
                  <section class="rounded-xl border bg-card p-3">
                    <div class="mb-2 flex flex-wrap items-center gap-2">
                      <h3 class="text-sm font-medium">
                        {section.heading === ""
                          ? t("components.form.layout.general_section")
                          : section.heading}
                      </h3>
                      <Badge variant="secondary" size="sm">
                        {t(
                          section.cols === 1
                            ? "components.form.layout.column"
                            : "components.form.layout.columns",
                          [["count", String(section.cols)]],
                        )}
                      </Badge>
                      <Show when={section.collapsible}>
                        <Badge variant="outline" size="sm">
                          {t("components.form.edit_mode.prop.collapsible")}
                        </Badge>
                      </Show>
                      <Show when={breakField()}>
                        {(field) => (
                          <Button
                            variant="ghost"
                            size="sm"
                            class="h-6 px-2 text-xs text-muted-foreground"
                            onClick={() => props.onSelect(field().fieldname)}
                          >
                            {t("components.form.layout.section_properties")}
                          </Button>
                        )}
                      </Show>
                      <For each={columnBreaksFor(props.view.sections, props.fields, section.tab, section.heading)}>
                        {(field, index) => (
                          <Button
                            variant="ghost"
                            size="sm"
                            class="h-6 px-2 text-xs text-muted-foreground"
                            onClick={() => props.onSelect(field.fieldname)}
                          >
                            {t("components.form.layout.column_properties", [
                              ["index", String(index() + 1)],
                            ])}
                          </Button>
                        )}
                      </For>
                    </div>

                    <ul class="flex flex-col divide-y divide-border">
                      <For each={section.items}>
                        {(item) => {
                          const field = () => props.fields[itemIndex(item)];
                          return (
                            <Show when={field()}>
                              {(current) => (
                                <li
                                  class={`flex min-w-0 items-center gap-2 py-1.5 ${
                                    props.drag.dragging() === current().fieldname
                                      ? "opacity-60"
                                      : ""
                                  }`}
                                  draggable={boolAttr(!props.saving)}
                                  onDragStart={(event) => {
                                    props.drag.start(current().fieldname, event);
                                  }}
                                  onDragEnd={() => props.drag.end()}
                                  onDragOver={(event) => {
                                    props.drag.over(event, current().fieldname);
                                  }}
                                  onDrop={(event) => {
                                    props.drag.drop(event, current().fieldname);
                                  }}
                                >
                                  <button
                                    type="button"
                                    class="shrink-0 cursor-grab text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
                                    aria-label={t("components.form.layout.drag_field", [
                                      ["field", current().fieldname],
                                    ])}
                                    title={t("components.form.edit_mode.drag_hint")}
                                  >
                                    <span aria-hidden="true">⠿</span>
                                  </button>
                                  <button
                                    type="button"
                                    class={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                                      props.selected === current().fieldname
                                        ? "bg-accent text-accent-foreground"
                                        : ""
                                    }`}
                                    aria-pressed={ariaBool(props.selected === current().fieldname)}
                                    onClick={() => props.onSelect(current().fieldname)}
                                  >
                                    <span class="min-w-0 truncate font-medium">
                                      {fieldLabel(current())}
                                    </span>
                                    <span class="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                      {current().fieldname}
                                    </span>
                                    <Badge variant="outline" size="sm">
                                      {current().fieldtype}
                                    </Badge>
                                    <Show when={current().reqd}>
                                      <Badge variant="warning" size="sm">
                                        {t("components.form.edit_mode.required")}
                                      </Badge>
                                    </Show>
                                    <Show when={current().read_only}>
                                      <Badge variant="muted" size="sm">
                                        {t("components.form.edit_mode.read_only")}
                                      </Badge>
                                    </Show>
                                    <Show when={isBreak(current())}>
                                      <Badge variant="secondary" size="sm">
                                        {t("components.form.layout.marker")}
                                      </Badge>
                                    </Show>
                                  </button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("components.form.layout.move_up", [
                                      ["field", current().fieldname],
                                    ])}
                                    disabled={props.saving}
                                    onClick={() => props.onMoveUp(current().fieldname)}
                                  >
                                    <span aria-hidden="true">↑</span>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("components.form.layout.move_down", [
                                      ["field", current().fieldname],
                                    ])}
                                    disabled={props.saving}
                                    onClick={() => props.onMoveDown(current().fieldname)}
                                  >
                                    <span aria-hidden="true">↓</span>
                                  </Button>
                                </li>
                              )}
                            </Show>
                          );
                        }}
                      </For>
                    </ul>
                  </section>
                );
              }}
            </For>
          </div>
        );
      }}
    </For>
  );
}

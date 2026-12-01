/**
 * The document body of the form page: banners, tabs, sections and the 18rem
 * sidebar column.
 *
 * It is a pure renderer over an open `FormView`. The page owns the core handle,
 * the projected sections and every callback; this component only lays them out
 * the way the reference Desk does — a left-aligned tab strip with a hairline,
 * one card per section, a measured grid, comments below the fields and the
 * sidebar as a real column only when it is occupied.
 */

import { createEffect, createSignal, createUniqueId, For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { t } from "@/app/text";
import { DocViewHost } from "@/components/ext/DocViewHost";
import { FormBanners } from "@/components/form/FormBanners";
import { FormEngagement } from "@/components/form/FormEngagement";
import { FormField } from "@/components/form/FormField";
import { FormIcon } from "@/components/form/FormIcon";
import { FormSidebar } from "@/components/form/FormSidebar";
import { sectionGridClass } from "@/components/form/form-helpers";
import { ariaBool } from "@/lib/aria";
import type { FormContext } from "@/components/form/fields/types";
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isWideField, type ProjectedSection } from "@/lib/form-layout";
import type { SlotExtension } from "@/lib/ui-feed";
import type {
  FieldState,
  FormCommand,
  FormSection,
  FormView,
  JsonValue,
} from "@/types/bridge";

export interface FormBodyProps {
  view: FormView;
  module: string;
  /** The `form.view` declaration that owns the body, or `null`. */
  customView: SlotExtension | null;
  /** Whether the 18rem sidebar track is painted at all. */
  columnOccupied: boolean;
  /** The active tab, already resolved against the view's declared tabs. */
  active: string;
  onActiveTab: (value: string | null) => void;
  projected: readonly ProjectedSection[];
  isReadOnly: (field: FieldState) => boolean;
  isRequired: (field: FieldState) => boolean;
  formContext: FormContext;
  childMetaFor: (field: FieldState) => unknown;
  onNeedMeta: (fieldname: string, doctype: string) => void;
  onCommand: (command: FormCommand) => void;
  onText: (fieldname: string, text: string) => void;
  onCheck: (fieldname: string, checked: boolean) => void;
  onSetField: (fieldname: string, text: string) => void;
  /* Sidebar */
  sidebarOpen: boolean;
  doc: JsonValue;
  meta: unknown;
  titleField: string | null;
  tagsValue: string;
  tagsReadOnly: boolean;
  canPrint: boolean;
  likePending: boolean;
  onToggleLike: () => void;
  onCloseSidebar: () => void;
  onPrint: () => void;
  onReload: () => void;
}

/**
 * One section card. A `Section Break` declared `collapsible` gets a real
 * disclosure button (label + `aria-expanded`/`aria-controls`); the initial
 * state is the core's `FormSection.collapsed`, recomputed with
 * `rules::is_collapsed` on every view. A section without the flag renders
 * exactly as before.
 */
function SectionCard(props: {
  section: FormSection;
  entries: number;
  children: JSX.Element;
}) {
  const bodyId = createUniqueId();
  const [expanded, setExpanded] = createSignal(!props.section.collapsed);

  createEffect(
    () => props.section.collapsed,
    (collapsed) => {
      setExpanded(!collapsed);
    },
  );

  const heading = () =>
    props.section.heading === "" ? t("components.form.general") : props.section.heading;

  return (
    <section
      class="min-w-0 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] sm:p-5"
      aria-label={heading()}
    >
      <div class="mb-3 flex min-w-0 items-center gap-2">
        <Show
          when={props.section.collapsible}
          fallback={
            <h3 class="min-w-0 break-words text-sm font-semibold text-foreground">
              {heading()}
            </h3>
          }
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left text-sm font-semibold text-foreground hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
        class={sectionGridClass(props.section.cols, props.entries)}
      >
        {props.children}
      </div>
    </section>
  );
}

export function FormBody(props: FormBodyProps) {
  return (
    // The document surface is the white card the Desk paints; the banner strip
    // is always mounted (height 0 while empty), which is what keeps the same
    // gap above the fields as the tour row in `form_view/mod.rs`.
    <div class="flex min-h-full min-w-0 flex-col gap-4 bg-card px-5 py-4 lg:h-full lg:min-h-0 lg:overflow-hidden">
      <FormBanners view={props.view} />

      <form
        class="flex min-w-0 flex-col lg:min-h-0 lg:flex-1"
        onSubmit={(event) => {
          event.preventDefault();
          // An app-declared view owns its own body; an inner button must
          // never fall through to the metadata form's Save.
          if (props.customView !== null) {
            return;
          }
          if (
            props.view.actions.can_save &&
            (props.view.docstatus === 0 || props.view.dirty)
          ) {
            props.onCommand("Save");
          }
        }}
      >
        {/* `lg:grid-rows-1` is load-bearing in the Desk: with an implicit
            `auto` row the columns grow past the frame instead of scrolling.
            The left wrapper is `display: contents` below `lg`, so a phone reads
            fields → sidebar → comments. */}
        <div
          class={[
            "flex min-h-0 flex-1 flex-col gap-4 lg:grid lg:grid-rows-1 lg:items-stretch",
            props.columnOccupied
              ? "lg:grid-cols-[minmax(0,1fr)_18rem]"
              : "lg:grid-cols-1",
          ]}
        >
          <div class="flex min-w-0 flex-col gap-6 max-lg:contents lg:col-start-1 lg:row-start-1 lg:h-full lg:min-h-0 lg:overflow-y-auto">
            <div class="order-1 flex min-w-0 flex-col gap-6 lg:order-none">
              {/* An app-declared whole view owns a stored document's body; the
                  bar and the leave guard stay on the page. */}
              <Show when={props.customView}>
                {(declared) => (
                  <DocViewHost
                    owner={declared().owner}
                    extension={declared().extension}
                    doctype={props.view.doctype}
                    module={props.module}
                    name={props.view.name}
                  />
                )}
              </Show>

              <Show when={props.customView === null}>
                <Tabs
                  id="form-tabs"
                  value={props.active}
                  onValueChange={props.onActiveTab}
                  class="w-full"
                >
                  <Show when={props.view.tabs.length > 1}>
                    <TabsList
                      variant="line"
                      class="sticky top-0 z-10 w-full justify-start overflow-x-auto border-b border-border bg-background/92 backdrop-blur"
                    >
                      <For each={props.view.tabs} keyed={false}>
                        {(tab) => (
                          <TabsTrigger
                            value={tab()[0]}
                            class="flex-none px-3 pb-2.5 data-[selected]:font-semibold"
                          >
                            {tab()[1] === "" ? t("components.form.general") : tab()[1]}
                          </TabsTrigger>
                        )}
                      </For>
                    </TabsList>
                  </Show>

                  <TabsContent value={props.active}>
                    <div class="flex flex-col gap-4 py-3">
                      <For each={props.projected} keyed={false}>
                        {(entry) => (
                          <SectionCard section={entry().section} entries={entry().entries.length}>
                            <For each={entry().entries} keyed={false}>
                              {(item) => {
                                const field = () => item().field;
                                const wide = () => isWideField(field(), item().kind);
                                return (
                                  <div
                                    class={`relative min-w-0 py-1.5${wide() ? " [grid-column:1/-1]" : ""}`}
                                    data-fieldname={field().fieldname}
                                  >
                                    <FormField
                                      field={field()}
                                      wide={wide()}
                                      readOnly={props.isReadOnly(field())}
                                      required={props.isRequired(field())}
                                      ctx={props.formContext}
                                      childMeta={props.childMetaFor(field())}
                                      onNeedMeta={props.onNeedMeta}
                                      onCommand={props.onCommand}
                                      onText={(text) => props.onText(field().fieldname, text)}
                                      onCheck={(checked) =>
                                        props.onCheck(field().fieldname, checked)
                                      }
                                      onBlur={() =>
                                        props.onCommand({ Blur: { field: field().fieldname } })
                                      }
                                    />
                                  </div>
                                );
                              }}
                            </For>
                          </SectionCard>
                        )}
                      </For>
                    </div>

                    <Show when={props.projected.length === 0}>
                      <Empty role="status">
                        <EmptyTitle>{t("components.form.no_fields.title")}</EmptyTitle>
                        <EmptyDescription>
                          {t("components.form.no_fields.body")}
                        </EmptyDescription>
                      </Empty>
                    </Show>
                  </TabsContent>
                </Tabs>
              </Show>
            </div>

            {/* Comments and activity belong to a stored document and sit below
                the fields, full width — not in the 18rem column
                (`FormEngagement` in the Desk). A custom view owns its own body,
                so the built-in thread steps aside. */}
            <Show when={!props.view.is_new && props.customView === null}>
              <div class="order-3 min-w-0 lg:order-none">
                <FormEngagement view={props.view} />
              </div>
            </Show>
          </div>

          <div
            class={
              props.columnOccupied
                ? "order-2 flex min-h-0 w-full min-w-0 flex-col gap-6 rounded-2xl border border-border/80 bg-card p-4 shadow-[var(--shadow-soft)] lg:col-start-2 lg:row-start-1 lg:h-full lg:overflow-y-auto"
                : "hidden"
            }
          >
            <FormSidebar
              view={props.view}
              open={props.sidebarOpen}
              doc={props.doc}
              meta={props.meta}
              titleField={props.titleField}
              tagsValue={props.tagsValue}
              tagsReadOnly={props.tagsReadOnly}
              canPrint={props.canPrint}
              liked={props.view.liked}
              likeCount={props.view.like_count}
              likePending={props.likePending}
              onToggleLike={props.onToggleLike}
              onClose={props.onCloseSidebar}
              onPrint={props.onPrint}
              onSetField={props.onSetField}
              onReload={props.onReload}
            />
          </div>
        </div>
      </form>
    </div>
  );
}

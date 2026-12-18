
/**
 * The board appearance drawer: the background token, the full-screen expand
 * flag and the full-screen title flag for this board only. The install-wide
 * base lives in Settings → General;
 * the grid itself is fixed (64 square cells) and is not configurable.
 *
 * Colours are semantic tokens by default. The custom field accepts a theme
 * token (`--card`) or a colour the board can validate (`appearance.ts` never
 * escapes the value into a class name), so the contract's
 * `background_custom` is actually reachable from this drawer.
 *
 * Every control is live: board changes write the effective config immediately
 * (the edit snapshot still reverts them with Cancel). The live preview renders
 * the board's **real widgets** on the fixed grid, not a drawing: what the
 * operator sees is what the board will show.
 */

import { createSignal, For, onSettled, Show } from "solid-js";

import { AppSheet as Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/app/text";
import {
  SURFACE_TOKENS,
  boardVars,
  innerStage,
  placementOf,
  sizingFor,
  tileVars,
  widgetStyle,
  type AppUi,
  type DashboardStyle,
  type Stage,
  type WidgetInstance,
} from "@/lib/dashboard";
import { WidgetHost } from "./WidgetHost";

export interface BoardSettingsProps {
  stage: Stage;
  open: boolean;
  /** Dock the panel in the dashboard instead of opening a modal sheet. */
  inline?: boolean;
  /** Which style the drawer edits; the parent owns it so the board previews it. */
  boardStyle: DashboardStyle;
  /** The board's own widgets and catalog, for the live preview. */
  apps: AppUi[];
  owner: string;
  instances: WidgetInstance[];
  onBoardChange: (patch: Partial<DashboardStyle>) => void;
  onRestore: () => void;
  onClose: () => void;
}

export function BoardSettings(props: BoardSettingsProps) {
  const style = (): DashboardStyle => props.boardStyle;
  const change = (patch: Partial<DashboardStyle>): void => {
    props.onBoardChange(patch);
  };

  return (
    <Sheet
      open={props.open}
      inline={props.inline}
      title={t("views.dashboard.configuration")}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_config")}
      class="w-[min(24rem,100vw)]"
      footer={
        <div class="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            class="mr-auto"
            onClick={props.onRestore}
          >
            {t("views.dashboard.restore_global")}
          </Button>
        </div>
      }
    >
      {/* Live preview: the board's real widgets on the fixed grid, shown in the
          free area to the left of the drawer. It is decorative, so it never
          takes pointer events and never covers the drawer on a narrow
          viewport. */}
      <Show when={!props.inline}>
        <div
          class="pointer-events-none fixed inset-y-0 left-64 right-0 z-0 hidden items-center justify-center p-6 lg:flex lg:right-[min(24rem,100vw)]"
          aria-hidden="true"
        >
          <BoardPreview
            style={style()}
            apps={props.apps}
            owner={props.owner}
            stage={props.stage}
            instances={props.instances}
          />
        </div>
      </Show>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_color")}
        </h3>
        <label class="flex flex-col gap-1.5">
          <span class="text-xs font-medium">{t("views.dashboard.style.board_background")}</span>
          <Select
            value={style().background ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              change({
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
              change({ background: undefined, background_custom: value });
            }}
          />
          <span class="text-[0.65rem] text-muted-foreground">
            {t("views.dashboard.style.custom_hint")}
          </span>
        </label>
      </section>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_fullscreen")}
        </h3>
        <label class="flex items-center gap-2 text-xs">
          <Checkbox
            checked={style().expandable ?? true}
            onCheckedChange={(checked) => change({ expandable: checked })}
          />
          <span>{t("views.dashboard.expandable_fullscreen")}</span>
        </label>
        <p class="text-[0.65rem] text-muted-foreground">
          {t("views.dashboard.expandable_note")}
        </p>
        <label class="flex items-center gap-2 text-xs">
          <Checkbox
            checked={style().title_full_screen ?? true}
            onCheckedChange={(checked) => change({ title_full_screen: checked })}
          />
          <span>{t("views.dashboard.show_title_fullscreen")}</span>
        </label>
        <p class="text-[0.65rem] text-muted-foreground">
          {t("views.dashboard.fullscreen_note")}
        </p>
      </section>
    </Sheet>
  );
}

/**
 * A miniature of the board: its **real widgets** (`WidgetHost`) laid out on the
 * fixed 64-column square grid, painted with the current background and title
 * flag. It measures its own width so it never overflows the drawer's free area,
 * and it is decorative (the container disables pointer events).
 */
function BoardPreview(props: {
  style: DashboardStyle;
  apps: AppUi[];
  owner: string;
  stage: Stage;
  instances: WidgetInstance[];
}) {
  const [width, setWidth] = createSignal(560);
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

  // The preview keeps the stage's aspect ratio but never grows past the
  // drawer: on the tall mobile stage a width-sized board would be ~1.8× taller
  // than it is wide.
  const MAX_PREVIEW_HEIGHT = 360;
  const gap = props.stage.gapPx;
  const boardWidth = (): number =>
    Math.min(
      width(),
      (MAX_PREVIEW_HEIGHT * props.stage.columns) / props.stage.rows,
    );
  const pitch = (): number => boardWidth() / props.stage.columns;
  const height = (): number => props.stage.rows * pitch();
  const title = props.style.title_full_screen !== false;
  const visible = () =>
    props.instances.slice(0, 12).filter((instance) => {
      const sizing = sizingFor(props.apps, props.owner, instance.widget, props.stage);
      const box = placementOf(instance, sizing, props.stage);
      return (
        box.col + box.span <= props.stage.columns &&
        box.row + box.rows <= props.stage.rows
      );
    });

  return (
    <div ref={(node) => (frameRef = node)} class="w-full max-w-[42rem]">
      <div class="rounded-xl border border-border/60 bg-popover p-3 shadow-lg">
        <Show when={title}>
          <div class="mb-2 truncate rounded bg-muted/60 px-2 py-1 text-center text-xs text-muted-foreground">
            {t("views.dashboard.style.title_bar")}
          </div>
        </Show>
        <div
          class="ferris-dashboard-board relative mx-auto overflow-hidden"
          style={`${boardVars(props.style)} width: ${boardWidth()}px; height: ${height()}px;`}
        >
          <For each={visible()}>
            {(instance) => {
              const sizing = sizingFor(props.apps, props.owner, instance.widget, props.stage);
              const box = placementOf(instance, sizing, props.stage);
              return (
                <div
                  class="ferris-dashboard-tile absolute flex flex-col overflow-hidden"
                  style={`left: ${box.col * pitch()}px; top: ${box.row * pitch()}px; width: ${box.span * pitch() - gap}px; height: ${box.rows * pitch() - gap}px; ${tileVars(widgetStyle(props.apps, props.owner, instance))}`}
                >
                  <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
                    <WidgetHost
                      apps={props.apps}
                      defaultOwner={props.owner}
                      reference={instance.widget}
                      instanceId={instance.id}
                      label={instance.label}
                      showTitle={instance.show_title}
                      subtitle={instance.subtitle}
                      showSubtitle={instance.show_subtitle}
                      params={instance.params}
                      refresh={0}
                      containerChildren={instance.children ?? []}
                      containerStage={innerStage(
                        props.stage,
                        Math.max(box.span, 1),
                        Math.max(box.rows, 1),
                      )}
                    />
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </div>
    </div>
  );
}

/**
 * The `background_custom` value a typed answer means: `--token` references a
 * theme token and becomes `var(--token)`; a hex, a colour function or a keyword
 * is handed to the board's validator unchanged.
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

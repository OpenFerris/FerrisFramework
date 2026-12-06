
import { ariaBool } from "@/lib/aria";
/**
 * The board appearance drawer: gap, padding, radius, background token and the
 * full-screen title flag — for this board, and (when the server allows it) for
 * the Desk's global base.
 *
 * Colours are semantic tokens by default. The custom field accepts a theme
 * token (`--card`) or a colour the board can validate (`appearance.ts` never
 * escapes the value into a class name), so the contract's
 * `background_custom` is actually reachable from this drawer.
 */

import { For, Show } from "solid-js";

import { AppSheet as Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/app/text";
import {
  MAX_BORDER_WIDTH,
  MAX_GAP,
  MAX_PADDING,
  MAX_RADIUS,
  BORDER_TOKENS,
  SHADOW_TOKENS,
  SURFACE_TOKENS,
  type DashboardStyle,
} from "@/lib/dashboard";

export interface BoardSettingsProps {
  open: boolean;
  /** Which style the drawer edits; the parent owns it so the board previews it. */
  scope: "board" | "global";
  boardDraft: DashboardStyle;
  globalDraft: DashboardStyle;
  globalEditable: boolean;
  onScopeChange: (scope: "board" | "global") => void;
  onBoardChange: (patch: Partial<DashboardStyle>) => void;
  onGlobalChange: (patch: Partial<DashboardStyle>) => void;
  onApply: () => void;
  onSaveGlobal: () => void;
  onRestore: (scope: "board" | "global") => void;
  onClose: () => void;
}

export function BoardSettings(props: BoardSettingsProps) {
  const style = (): DashboardStyle =>
    props.scope === "global" ? props.globalDraft : props.boardDraft;
  const change = (patch: Partial<DashboardStyle>): void => {
    if (props.scope === "global") {
      props.onGlobalChange(patch);
    } else {
      props.onBoardChange(patch);
    }
  };

  return (
    <Sheet
      open={props.open}
      title={props.scope === "global" ? t("views.dashboard.global_config") : t("views.dashboard.configuration")}
      description={props.scope === "global" ? t("views.dashboard.global_note") : undefined}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_config")}
      class="w-[min(24rem,100vw)]"
      footer={
        <div class="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            class="mr-auto"
            onClick={() => props.onRestore(props.scope)}
          >
            {props.scope === "global"
              ? t("views.dashboard.restore_defaults")
              : t("views.dashboard.restore_global")}
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => (props.scope === "global" ? props.onSaveGlobal() : props.onApply())}
          >
            {props.scope === "global" ? t("views.dashboard.save_global") : t("views.common.apply")}
          </Button>
        </div>
      }
    >
      {/* Live preview */}
      <div class="fixed left-[calc(50%-20rem)] top-1/2 z-[9999] -translate-y-1/2 rounded-lg border border-border/60 bg-popover p-4 shadow-lg">
        {style().title_full_screen !== false && (
          <div class="mb-2 rounded bg-muted/60 px-2 py-1 text-center text-xs text-muted-foreground">
            Title bar
          </div>
        )}
        <svg
          viewBox="0 0 800 480"
          class="h-[360px] w-[640px]"
          role="img"
          aria-label={t("views.dashboard.configuration")}
        >
          <rect
            x="0"
            y="0"
            width="800"
            height="480"
            rx={style().border_radius ?? 0}
            fill={style().background_custom ?? (style().background ? `var(--${style().background})` : "var(--background)")}
            stroke="var(--border)"
            stroke-width="1"
          />

          <g stroke="var(--border)" stroke-width="0.5" opacity="0.4">
            {(() => {
              const cols = Math.min(style().columns ?? 12, 12);
              const gap = (style().gap_px ?? 8) / 2;
              const pad = (style().padding_px ?? 8) / 2;
              const cellW = (800 - pad * 2 - gap * (cols - 1)) / cols;
              const lines = [];
              for (let i = 0; i <= cols; i++) {
                const x = pad + i * (cellW + gap);
                lines.push(<line x1={x} y1={pad} x2={x} y2={480 - pad} />);
              }
              const rowH = (style().row_height_px ?? 72) / 2;
              const rows = Math.min(Math.floor((480 - pad * 2) / (rowH + gap)), 8);
              for (let i = 0; i <= rows; i++) {
                const y = pad + i * (rowH + gap);
                lines.push(<line x1={pad} y1={y} x2={800 - pad} y2={y} />);
              }
              return lines;
            })()}
          </g>
          <rect
            x={(style().padding_px ?? 8) / 2}
            y={(style().padding_px ?? 8) / 2}
            width={(800 - (style().padding_px ?? 8)) / 2 - (style().gap_px ?? 8) / 2}
            height={(480 - (style().padding_px ?? 8)) / 3 - (style().gap_px ?? 8) / 2}
            rx={style().border_radius ?? 0}
            fill="var(--card)"
            stroke="var(--border)"
            stroke-width="0.5"
          />
        </svg>
      </div>

      <Show when={props.globalEditable}>
        <div
          role="group"
          aria-label={t("views.dashboard.scope_aria")}
          class="grid grid-cols-2 gap-1 rounded-md bg-muted p-1"
        >
          <ScopeButton
            active={props.scope === "board"}
            label={t("views.dashboard.scope_board")}
            onClick={() => props.onScopeChange("board")}
          />
          <ScopeButton
            active={props.scope === "global"}
            label={t("views.dashboard.scope_global")}
            onClick={() => props.onScopeChange("global")}
          />
        </div>
      </Show>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_layout")}
        </h3>
        <NumberField
          label={t("views.dashboard.style.gap")}
          hint={t("views.dashboard.style.gap_hint")}
          value={style().gap_px}
          max={MAX_GAP}
          placeholder={String(props.scope === "global" ? 12 : (props.globalDraft.gap_px ?? 12))}
          onChange={(value) => change({ gap_px: value })}
        />
        <NumberField
          label={t("views.dashboard.style.padding")}
          hint={t("views.dashboard.style.padding_hint")}
          value={style().padding_px}
          max={MAX_PADDING}
          placeholder={String(props.scope === "global" ? 0 : (props.globalDraft.padding_px ?? 0))}
          onChange={(value) => change({ padding_px: value })}
        />
        <NumberField
          label={t("views.dashboard.style.radius")}
          hint={t("views.dashboard.style.radius_hint")}
          value={style().border_radius}
          max={MAX_RADIUS}
          placeholder={String(props.scope === "global" ? 0 : (props.globalDraft.border_radius ?? 0))}
          onChange={(value) => change({ border_radius: value })}
        />
      </section>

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
          {t("views.dashboard.section_grid")}
        </h3>
        <NumberField
          label={t("views.dashboard.style.columns")}
          hint={t("views.dashboard.style.columns_hint")}
          value={style().columns}
          max={24}
          placeholder={String(props.scope === "global" ? 12 : (props.globalDraft.columns ?? 12))}
          onChange={(value) => change({ columns: value })}
        />
        <NumberField
          label={t("views.dashboard.style.row_height")}
          hint={t("views.dashboard.style.row_height_hint")}
          value={style().row_height_px}
          max={200}
          placeholder={String(props.scope === "global" ? 72 : (props.globalDraft.row_height_px ?? 72))}
          onChange={(value) => change({ row_height_px: value })}
        />
        <NumberField
          label={t("views.dashboard.style.max_rows")}
          hint={t("views.dashboard.style.max_rows_hint")}
          value={style().max_rows}
          max={200}
          placeholder={String(props.scope === "global" ? 64 : (props.globalDraft.max_rows ?? 64))}
          onChange={(value) => change({ max_rows: value })}
        />
      </section>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_border")}
        </h3>
        <label class="flex flex-col gap-1.5">
          <span class="text-xs font-medium">{t("views.dashboard.style.border_color")}</span>
          <Select
            value={style().border_color ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              change({
                border_color: value === "" ? undefined : value,
              });
            }}
          >
            <option value="">{t("views.dashboard.style.default")}</option>
            <For each={BORDER_TOKENS}>
              {([token, key]) => <option value={token}>{t(key)}</option>}
            </For>
          </Select>
        </label>
        <NumberField
          label={t("views.dashboard.style.border_width")}
          hint={t("views.dashboard.style.border_width_hint")}
          value={style().border_width}
          max={MAX_BORDER_WIDTH}
          placeholder={String(props.scope === "global" ? 0 : (props.globalDraft.border_width ?? 0))}
          onChange={(value) => change({ border_width: value })}
        />
        <label class="flex flex-col gap-1.5">
          <span class="text-xs font-medium">{t("views.dashboard.style.shadow")}</span>
          <Select
            value={style().shadow ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              change({
                shadow: value === "" ? undefined : value,
              });
            }}
          >
            <option value="">{t("views.dashboard.style.default")}</option>
            <For each={SHADOW_TOKENS}>
              {([token, key]) => <option value={token}>{t(key)}</option>}
            </For>
          </Select>
        </label>
      </section>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_fullscreen")}
        </h3>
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
 * The `background_custom` value a typed answer means.
 *
 * `--token` references a theme token and becomes `var(--token)`; a hex, a
 * colour function or a keyword is handed to the board's validator unchanged.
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

function ScopeButton(props: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={ariaBool(props.active)}
      class={["h-8 rounded-sm px-3 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", {
        "bg-background text-foreground ": props.active,
        "text-muted-foreground": !props.active,
      }]}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}

function NumberField(props: {
  label: string;
  hint?: string;
  value: number | undefined;
  max: number;
  placeholder?: string;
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
        placeholder={props.placeholder}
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

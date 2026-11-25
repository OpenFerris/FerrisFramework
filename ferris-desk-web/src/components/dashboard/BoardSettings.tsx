/**
 * The board appearance drawer: gap, padding, radius, background token and the
 * full-screen title flag — for this board, and (when the server allows it) for
 * the Desk's global base.
 *
 * Colours are semantic tokens only. The contract can carry a free-form
 * `background_custom`, but this Desk does not offer one: a literal colour would
 * have to reach an inline style, and ADR 0003 §1.3 keeps colours in the
 * `.ferris-*` catalog reading `var(--token)`. A stored custom value is
 * preserved untouched; it simply does not repaint the board.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { Sheet } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { t } from "@/app/text";
import {
  MAX_GAP,
  MAX_PADDING,
  MAX_RADIUS,
  type DashboardStyle,
} from "@/lib/dashboard";

/** Tokens the background picker offers: names, never colours. */
const BACKGROUNDS = [
  "",
  "background",
  "card",
  "muted",
  "accent",
  "primary",
  "secondary",
  "sidebar",
  "transparent",
] as const;

export interface BoardSettingsProps {
  open: boolean;
  boardDraft: DashboardStyle;
  globalDraft: DashboardStyle;
  globalEditable: boolean;
  onBoardChange: (patch: Partial<DashboardStyle>) => void;
  onGlobalChange: (patch: Partial<DashboardStyle>) => void;
  onApply: () => void;
  onSaveGlobal: () => void;
  onRestore: (scope: "board" | "global") => void;
  onClose: () => void;
}

export function BoardSettings(props: BoardSettingsProps) {
  const [scope, setScope] = createSignal<"board" | "global">("board");

  createEffect(() => {
    if (!props.open || !props.globalEditable) {
      setScope("board");
    }
  });

  const style = (): DashboardStyle =>
    scope() === "global" ? props.globalDraft : props.boardDraft;
  const change = (patch: Partial<DashboardStyle>): void => {
    if (scope() === "global") {
      props.onGlobalChange(patch);
    } else {
      props.onBoardChange(patch);
    }
  };

  return (
    <Sheet
      open={props.open}
      title={scope() === "global" ? t("views.dashboard.global_config") : t("views.dashboard.configuration")}
      description={scope() === "global" ? t("views.dashboard.global_note") : undefined}
      onClose={props.onClose}
      closeLabel={t("views.dashboard.close_config")}
      class="w-[min(24rem,100vw)]"
      footer={
        <div class="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            class="mr-auto"
            onClick={() => props.onRestore(scope())}
          >
            {scope() === "global"
              ? t("views.dashboard.restore_defaults")
              : t("views.dashboard.restore_global")}
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => (scope() === "global" ? props.onSaveGlobal() : props.onApply())}
          >
            {scope() === "global" ? t("views.dashboard.save_global") : t("views.common.apply")}
          </Button>
        </div>
      }
    >
      <Show when={props.globalEditable}>
        <div
          role="group"
          aria-label={t("views.dashboard.scope_aria")}
          class="grid grid-cols-2 gap-1 rounded-md bg-muted p-1"
        >
          <ScopeButton
            active={scope() === "board"}
            label={t("views.dashboard.scope_board")}
            onClick={() => setScope("board")}
          />
          <ScopeButton
            active={scope() === "global"}
            label={t("views.dashboard.scope_global")}
            onClick={() => setScope("global")}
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
          onChange={(value) => change({ gap_px: value })}
        />
        <NumberField
          label={t("views.dashboard.style.padding")}
          value={style().padding_px}
          max={MAX_PADDING}
          onChange={(value) => change({ padding_px: value })}
        />
        <NumberField
          label={t("views.dashboard.style.radius")}
          value={style().border_radius}
          max={MAX_RADIUS}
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
              change({ background: value === "" ? undefined : value });
            }}
          >
            {BACKGROUNDS.map((token) => (
              <option value={token}>
                {token === "" ? t("views.dashboard.style.default") : token}
              </option>
            ))}
          </Select>
        </label>
      </section>

      <section class="flex flex-col gap-3">
        <h3 class="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
          {t("views.dashboard.section_fullscreen")}
        </h3>
        <label class="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            class="ferris-checkbox size-4 accent-primary"
            checked={style().title_full_screen ?? true}
            onChange={(event) =>
              change({ title_full_screen: event.currentTarget.checked })
            }
          />
          <span>{t("views.dashboard.show_title_fullscreen")}</span>
        </label>
      </section>
    </Sheet>
  );
}

function ScopeButton(props: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      class="h-8 rounded-sm px-3 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      classList={{
        "bg-card text-foreground shadow-xs": props.active,
        "text-muted-foreground": !props.active,
      }}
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

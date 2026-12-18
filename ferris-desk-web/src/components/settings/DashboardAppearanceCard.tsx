/**
 * Settings → General: the install-wide base style every dashboard inherits.
 *
 * This is the only editor of `/api/dashboard-settings`: the dashboard
 * inspector now edits just its own board override, while this card owns the
 * shared base (background token/custom colour, expand flag and full-screen
 * title). The
 * server answers `editable`; a caller without the Create grant sees the values
 * read-only with an explicit note instead of a control that would fail on
 * save.
 */

import { createSignal, For, onSettled, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import {
  SURFACE_TOKENS,
  type DashboardStyle,
} from "@/lib/dashboard";
import { fetchSettings, saveSettings } from "@/components/dashboard/data";
import { Feedback, LoadingBlock, SettingsPanel } from "./Section";

/** Only the fields this card owns cross the wire. */
function cleanStyle(style: DashboardStyle): DashboardStyle {
  return {
    background: style.background,
    background_custom: style.background_custom,
    title_full_screen: style.title_full_screen,
    expandable: style.expandable,
  };
}

export default function DashboardAppearanceCard() {
  const [style, setStyle] = createSignal<DashboardStyle>({});
  const [editable, setEditable] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const result = await fetchSettings();
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setStyle(result.value.style);
    setEditable(result.value.editable);
  };

  onSettled(() => {
    void load();
  });

  const change = (patch: Partial<DashboardStyle>): void => {
    setStyle((current) => ({ ...current, ...patch }));
    setNotice(null);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    setNotice(null);
    const result = await saveSettings(cleanStyle(style()));
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setStyle(result.value.style);
    setEditable(result.value.editable);
    setNotice(
      tOr(
        "views.settings.dashboard_saved",
        "Dashboard settings saved.",
      ),
    );
  };

  return (
    <SettingsPanel
      title={tOr("views.settings.dashboard_title", "Dashboards")}
      description={tOr(
        "views.settings.dashboard_description",
        "The base appearance every dashboard inherits; each board can override it.",
      )}
    >
      <Show
        when={!loading()}
        fallback={
          <LoadingBlock
            lines={2}
            label={tOr("common.loading", "Loading…")}
          />
        }
      >
        <Show when={!editable()}>
          <Feedback
            kind="info"
            message={tOr(
              "views.settings.dashboard_read_only",
              "Only System Manager or Administrator can change the global dashboard appearance.",
            )}
          />
        </Show>

        <section class="flex flex-col gap-3">
          <h3 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {tOr("views.dashboard.section_color", "Color")}
          </h3>
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">
              {tOr("views.dashboard.style.board_background", "Board background")}
            </span>
            <Select
              value={style().background ?? ""}
              disabled={!editable()}
              onChange={(event) => {
                const value = event.currentTarget.value;
                change({
                  background: value === "" ? undefined : value,
                  background_custom: undefined,
                });
              }}
            >
              <option value="">{tOr("views.dashboard.style.default", "Default")}</option>
              <option value="none">
                {tOr("views.dashboard.style.no_background", "No background")}
              </option>
              <For each={SURFACE_TOKENS}>
                {([token, key]) => <option value={token}>{tOr(key, token)}</option>}
              </For>
            </Select>
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="text-xs font-medium">
              {tOr("views.dashboard.style.custom_color", "Custom color")}
            </span>
            <Input
              value={displayCustom(style().background_custom)}
              placeholder="--token"
              disabled={!editable()}
              onInput={(event) => {
                const value = normaliseCustom(event.currentTarget.value);
                change({ background: undefined, background_custom: value });
              }}
            />
            <span class="text-xs text-muted-foreground">
              {tOr(
                "views.dashboard.style.custom_hint",
                "A theme token such as --card, or a colour such as #0f172a.",
              )}
            </span>
          </label>
        </section>

        <section class="flex flex-col gap-3">
          <h3 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {tOr("views.dashboard.section_fullscreen", "Full screen")}
          </h3>
          <label class="flex items-center gap-2 text-xs">
            <Checkbox
              checked={style().expandable ?? true}
              disabled={!editable()}
              onCheckedChange={(checked) => change({ expandable: checked })}
            />
            <span>
              {tOr("views.dashboard.expandable_fullscreen", "Allow full screen")}
            </span>
          </label>
          <p class="text-xs text-muted-foreground">
            {tOr(
              "views.dashboard.expandable_note",
              "Shows the expand button in the top bar. When off, the board stays in the page.",
            )}
          </p>
          <label class="flex items-center gap-2 text-xs">
            <Checkbox
              checked={style().title_full_screen ?? true}
              disabled={!editable()}
              onCheckedChange={(checked) => change({ title_full_screen: checked })}
            />
            <span>
              {tOr(
                "views.dashboard.show_title_fullscreen",
                "Show the title in full screen",
              )}
            </span>
          </label>
          <p class="text-xs text-muted-foreground">
            {tOr(
              "views.dashboard.fullscreen_note",
              "In full screen only this title and the exit button remain.",
            )}
          </p>
        </section>

        <Show when={editable()}>
          <div class="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              class="mr-auto"
              disabled={saving()}
              onClick={() => {
                setStyle({});
                setNotice(null);
                setError(null);
              }}
            >
              {tOr("views.dashboard.restore_defaults", "Restore defaults")}
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={saving()}
              onClick={() => void save()}
            >
              {tOr("common.save", "Save")}
            </Button>
          </div>
        </Show>
        <Feedback kind="error" message={error()} />
        <Feedback kind="success" message={notice()} />
      </Show>
    </SettingsPanel>
  );
}

function normaliseCustom(value: string): string | undefined {
  const clean = value.trim();
  if (clean === "") {
    return undefined;
  }
  return /^--[A-Za-z0-9-]+$/.test(clean) ? `var(${clean})` : clean;
}

function displayCustom(value: string | undefined): string {
  const match = /^var\((--[A-Za-z0-9-]+)\)$/.exec((value ?? "").trim());
  return match?.[1] ?? value ?? "";
}

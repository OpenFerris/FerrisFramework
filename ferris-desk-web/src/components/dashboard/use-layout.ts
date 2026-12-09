/**
 * The dashboard controller: the board's state (instances, configuration, edit
 * mode, undo history, palette and settings drafts) and every operation that
 * mutates it — load, add/remove/place a widget, save and restore.
 *
 * The view keeps what is pure appearance: the effective style, the top bar and
 * the full-screen mode. This module owns the snapshot, so cancelling restores
 * exactly what was last loaded, and both write paths paint the server's answer
 * instead of the draft: saving is a `PUT` of the complete state, and the
 * server re-runs `contract::layout::normalize`, so what is seen is what the
 * next load reproduces.
 *
 * `loadToken` guards the reads: a slower earlier `load()` must not paint over
 * a newer route, and `disposed` keeps a late answer from touching a board the
 * user already left.
 */

import { on } from "@/lib/solid-compat";

import { createMemo, createSignal, createTrackedEffect, onCleanup } from "solid-js";

import {
  catalogByCategory,
  COLUMN,
  newInstance,
  normalizeForCatalog,
  type AppUi,
  type DashboardConfig,
  type DashboardStyle,
  type Placement,
  type WidgetDef,
  type WidgetInstance,
} from "@/lib/dashboard";
import {
  fetchLayout,
  fetchSettings,
  restoreLayout,
  saveLayout,
  saveSettings,
  type LayoutTarget,
} from "./data";

export interface DashboardLayoutProps {
  apps: AppUi[];
  owner: string;
  dashboardId: string;
  seed: WidgetInstance[];
  /** The dashboard's declared style; kept for the board's appearance fallback. */
  declaredStyle?: DashboardStyle | null;
  /** Set when the document itself is the dashboard (`document` binding). */
  document?: { doctype: string; name: string } | null;
}

interface Snapshot {
  widgets: WidgetInstance[];
  config: DashboardConfig;
}

function cloneWidgets(widgets: WidgetInstance[]): WidgetInstance[] {
  return widgets.map((widget) => ({
    ...widget,
    params: widget.params.map(([name, value]) => [name, value] as [string, string]),
    style: widget.style === undefined ? undefined : { ...widget.style },
  }));
}

function cloneConfig(config: DashboardConfig): DashboardConfig {
  return { dashboard_id: config.dashboard_id, style: { ...config.style } };
}

function emptyConfig(): DashboardConfig {
  return { style: {} };
}

/**
 * The board style keeps only the fields the drawer still edits. The grid is
 * fixed (48 square cells), so a draft carrying the retired `columns`/`gap_px`/
 * `row_height_px`/`max_rows` from an old stored config drops them on save.
 */
function cleanStyle(style: DashboardStyle): DashboardStyle {
  return {
    background: style.background,
    background_custom: style.background_custom,
    title_full_screen: style.title_full_screen,
  };
}

export function useDashboardLayout(props: DashboardLayoutProps) {
  // Solid 2 props are lazy memos: reading a prop inside a tracked effect
  // creates a reactive primitive in a forbidden scope. Every prop the effects
  // below observe is read once here, while the component is still being set
  // up, and exposed as a memo they can safely track.
  const owner = createMemo(() => props.owner);
  const dashboardId = createMemo(() => props.dashboardId);
  const document = createMemo(() => props.document);

  const documentTarget = (): boolean =>
    document() !== undefined && document() !== null;
  const target = (): LayoutTarget => {
    const current = document();
    return current === undefined || current === null
      ? { kind: "app", owner: owner(), id: dashboardId() }
      : { kind: "document", doctype: current.doctype, name: current.name };
  };

  const [instances, setInstances] = createSignal<WidgetInstance[]>(
    normalizeForCatalog(props.apps, props.owner, props.seed, COLUMN),
  );
  const [snapshot, setSnapshot] = createSignal<WidgetInstance[]>(instances());
  const [config, setConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [snapshotConfig, setSnapshotConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [globalStyle, setGlobalStyle] = createSignal<DashboardStyle>({});
  const [globalEditable, setGlobalEditable] = createSignal(false);
  const [editable, setEditable] = createSignal(false);
  const [customized, setCustomized] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [styleDraft, setStyleDraft] = createSignal<DashboardStyle>({});
  const [globalDraft, setGlobalDraft] = createSignal<DashboardStyle>({});
  const [scope, setScope] = createSignal<"board" | "global">("board");
  const [history, setHistory] = createSignal<Snapshot[]>([]);

  let loadToken = 0;
  let disposed = false;

  /**
   * The board's grid is fixed at [`COLUMN`] (48 square cells); the style no
   * longer widens or narrows it. Normalization and clamping always use it, so
   * what the Desk draws is what the server stores.
   */
  const normalize = (widgets: WidgetInstance[]): WidgetInstance[] =>
    normalizeForCatalog(props.apps, props.owner, widgets, COLUMN);

  const selectedInstance = createMemo(() => {
    const id = selected();
    return id === null ? undefined : instances().find((widget) => widget.id === id);
  });

  createTrackedEffect(() => {
    const id = selected();
    if (id !== null && !instances().some((widget) => widget.id === id)) {
      setSelected(null);
    }
  });

  const load = async (): Promise<void> => {
    const token = ++loadToken;
    setLoading(true);
    setFailure(null);
    const [layout, settings] = await Promise.all([fetchLayout(target()), fetchSettings()]);
    if (disposed || token !== loadToken) {
      return;
    }
    // An app-declared dashboard may have no stored layout before `ferris
    // migrate` seeds it, or after the operator restored the defaults. The
    // declaration is the source of truth in that case: an empty, uncustomized
    // board uses `seed` instead of claiming to be empty. A genuine fetch
    // failure on an app dashboard also falls back to the declaration; a host
    // board keeps its error because it has no seed to show.
    const seeded =
      props.seed.length > 0 &&
      (!layout.ok ||
        (layout.value.widgets.length === 0 && !layout.value.customized));
    if (layout.ok) {
      const widgets = normalize(seeded ? props.seed : layout.value.widgets);
      setInstances(widgets);
      setSnapshot(widgets);
      setConfig(layout.value.config);
      setSnapshotConfig(cloneConfig(layout.value.config));
      setEditable(layout.value.editable);
      setCustomized(seeded ? false : layout.value.customized);
    } else if (seeded) {
      const widgets = normalize(props.seed);
      setInstances(widgets);
      setSnapshot(widgets);
      setConfig(emptyConfig());
      setSnapshotConfig(emptyConfig());
      setEditable(false);
      setCustomized(false);
    } else {
      setFailure(layout.message);
    }
    if (settings.ok) {
      setGlobalStyle(settings.value.style);
      setGlobalEditable(settings.value.editable);
      // A drawer opened before the answer arrived seeded its global draft from
      // the previous value; refresh it unless the user is editing that scope.
      if (!settingsOpen() || scope() !== "global") {
        setGlobalDraft(settings.value.style);
      }
    }
    setLoading(false);
  };

  createTrackedEffect(
    on(
      () => [owner(), dashboardId(), document()?.doctype, document()?.name] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
  });

  const pushHistory = (): void => {
    setHistory((current) =>
      [...current, { widgets: cloneWidgets(instances()), config: cloneConfig(config()) }].slice(-25),
    );
  };

  const mutate = (
    widgets: WidgetInstance[],
    nextConfig?: DashboardConfig,
  ): void => {
    pushHistory();
    setInstances(normalize(widgets));
    if (nextConfig !== undefined) {
      setConfig(nextConfig);
    }
  };

  const startEdit = (): void => {
    setInstances((current) => normalize(current));
    setSnapshot(cloneWidgets(instances()));
    setSnapshotConfig(cloneConfig(config()));
    setHistory([]);
    setEditing(true);
    setNotice(null);
  };

  const cancelEdit = (): void => {
    setInstances(cloneWidgets(snapshot()));
    setConfig(cloneConfig(snapshotConfig()));
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const undo = (): void => {
    const current = history();
    const previous = current[current.length - 1];
    if (previous === undefined) {
      return;
    }
    setHistory(current.slice(0, -1));
    setInstances(previous.widgets);
    setConfig(previous.config);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setNotice(null);
    const result = await saveLayout(target(), instances(), config());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    const widgets = normalize(result.value.widgets);
    setInstances(widgets);
    setSnapshot(cloneWidgets(widgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(result.value.customized);
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const restore = async (): Promise<void> => {
    // A document dashboard has no app seed to restore: `restoreLayout` only
    // deletes an app override, so the action is not offered for one below.
    if (documentTarget()) {
      return;
    }
    setSaving(true);
    const result = await restoreLayout(target());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    const widgets = normalize(result.value.widgets);
    setInstances(widgets);
    setSnapshot(cloneWidgets(widgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(false);
    setEditing(false);
    setSelected(null);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const addWidget = (owner: string, def: WidgetDef): void => {
    const instance = newInstance(instances(), owner, def);
    mutate([...instances(), instance]);
    setPaletteOpen(false);
    setSelected(instance.id);
  };

  const removeWidget = (id: string): void => {
    mutate(instances().filter((widget) => widget.id !== id));
    setSelected(null);
    setSettingsOpen(false);
  };

  const applyWidget = (next: WidgetInstance): void => {
    mutate(instances().map((widget) => (widget.id === next.id ? next : widget)));
    setSelected(null);
    setSettingsOpen(false);
  };

  const placeWidget = (id: string, placement: Placement): void => {
    const next = instances().map((widget) =>
      widget.id === id
        ? {
            ...widget,
            col: placement.col,
            row: placement.row,
            span: placement.span,
            rows: placement.rows,
          }
        : widget,
    );
    // The moved widget goes first: `normalize` places in order, so the box the
    // user chose keeps its cell and the ones it overlapped move aside.
    const moved = next.find((widget) => widget.id === id);
    const ordered =
      moved === undefined ? next : [moved, ...next.filter((widget) => widget.id !== id)];
    mutate(ordered);
  };

  const openSettings = (): void => {
    setSelected(null);
    setStyleDraft({ ...config().style });
    setGlobalDraft({ ...globalStyle() });
    setScope("board");
    setSettingsOpen(true);
  };

  const closeSettings = (): void => {
    setSettingsOpen(false);
    setScope("board");
  };

  const applyStyle = (): void => {
    mutate(instances(), { ...config(), style: cleanStyle(styleDraft()) });
    closeSettings();
  };

  const saveGlobal = async (): Promise<void> => {
    setSaving(true);
    const result = await saveSettings(cleanStyle(globalDraft()));
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    setGlobalStyle(result.value.style);
    setGlobalEditable(result.value.editable);
    setGlobalDraft(result.value.style);
    setNotice(null);
    closeSettings();
  };

  const restoreScope = (scope: "board" | "global"): void => {
    if (scope === "global") {
      setGlobalDraft({});
    } else {
      setStyleDraft({});
    }
  };

  const paletteGroups = createMemo(() => catalogByCategory(props.apps));

  return {
    instances,
    config,
    globalStyle,
    editable,
    customized,
    editing,
    loading,
    saving,
    failure,
    notice,
    setNotice,
    selected,
    setSelected,
    paletteOpen,
    setPaletteOpen,
    settingsOpen,
    setSettingsOpen,
    styleDraft,
    setStyleDraft,
    globalDraft,
    setGlobalDraft,
    globalEditable,
    scope,
    setScope,
    selectedInstance,
    paletteGroups,
    documentTarget,
    load,
    save,
    restore,
    startEdit,
    cancelEdit,
    undo,
    addWidget,
    removeWidget,
    applyWidget,
    placeWidget,
    openSettings,
    closeSettings,
    applyStyle,
    saveGlobal,
    restoreScope,
  };
}

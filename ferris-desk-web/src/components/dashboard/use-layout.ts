/**
 * The dashboard controller: the board's state (desktop and mobile instances,
 * configuration, edit mode, undo history, palette and live settings) and
 * every operation that mutates it — load, add/remove/place a widget, save and
 * restore.
 *
 * The view keeps what is pure appearance: the effective style, the top bar and
 * the full-screen mode. This module owns the snapshot, so cancelling restores
 * exactly what was last loaded, and both write paths paint the server's answer
 * instead of the draft: saving is a `PUT` of both complete arrangements, and
 * the server re-runs `contract::layout::normalize`, so what is seen is what the
 * next load reproduces.
 *
 * `loadToken` guards the reads: a slower earlier `load()` must not paint over
 * a newer route, and `disposed` keeps a late answer from touching a board the
 * user already left.
 */

import { on } from "@/lib/solid-compat";

import { createMemo, createSignal, createTrackedEffect, onCleanup, type Accessor } from "solid-js";

import {
  CONTAINER_WIDGET,
  catalogByCategory,
  DESKTOP_STAGE,
  MOBILE_STAGE,
  findWidgetInTree,
  newInstance,
  normalizeForCatalog,
  placeWidgetInTree,
  removeWidgetFromTree,
  scaleColumnsFrom,
  scaleRowsFrom,
  sizingFor,
  updateWidgetInTree,
  type AppUi,
  type DashboardConfig,
  type DashboardStyle,
  type Placement,
  type Stage,
  type WidgetDef,
  type WidgetInstance,
} from "@/lib/dashboard";
import {
  fetchLayout,
  fetchSettings,
  restoreLayout,
  saveLayout,
  type LayoutTarget,
} from "./data";

export interface DashboardLayoutProps {
  apps: AppUi[];
  owner: string;
  dashboardId: string;
  /** Desktop seed in 64 × 36 stage cells. */
  seed: WidgetInstance[];
  /** Independent mobile seed in 36 × 64 stage cells; empty derives proportionally. */
  mobileSeed?: WidgetInstance[];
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
  return widgets.map((widget) => {
    const children =
      widget.children === undefined ? undefined : cloneWidgets(widget.children);
    return {
      ...widget,
      params: widget.params.map(([name, value]) => [name, value] as [string, string]),
      style: widget.style === undefined ? undefined : { ...widget.style },
      ...(children === undefined ? {} : { children }),
    };
  });
}

function cloneConfig(config: DashboardConfig): DashboardConfig {
  return { dashboard_id: config.dashboard_id, style: { ...config.style } };
}

function emptyConfig(): DashboardConfig {
  return { style: {} };
}

/**
 * Normalize a seed authored directly in stage cells. A mobile seed derived from
 * the desktop list (when the dashboard declared none) is mapped proportionally
 * between the two fixed stages; explicit lists keep their exact cells.
 */
function seedInstances(
  apps: AppUi[],
  owner: string,
  seed: WidgetInstance[],
  stage: Stage,
  deriveFromDesktop: boolean,
): WidgetInstance[] {
  const mapSeed = (widgets: WidgetInstance[]): WidgetInstance[] =>
    widgets.map((widget) => ({
      ...widget,
      span:
        widget.span === undefined
          ? undefined
          : scaleColumnsFrom(DESKTOP_STAGE, MOBILE_STAGE, widget.span),
      col:
        widget.col === undefined
          ? undefined
          : scaleColumnsFrom(DESKTOP_STAGE, MOBILE_STAGE, widget.col),
      row:
        widget.row === undefined
          ? undefined
          : scaleRowsFrom(DESKTOP_STAGE, MOBILE_STAGE, widget.row),
      rows:
        widget.rows === undefined
          ? undefined
          : scaleRowsFrom(DESKTOP_STAGE, MOBILE_STAGE, widget.rows),
      ...(widget.children === undefined
        ? {}
        : { children: mapSeed(widget.children) }),
    }));
  const mapped =
    deriveFromDesktop && stage.columns === MOBILE_STAGE.columns
      ? mapSeed(seed)
      : seed;
  return normalizeForCatalog(apps, owner, mapped, stage);
}

/**
 * The board style keeps only the fields the drawer still edits. The stage owns
 * the grid and its gap, so a draft carrying the retired `columns`/`gap_px`/
 * `row_height_px`/`max_rows` from an old stored config drops them on save.
 */
function cleanStyle(style: DashboardStyle): DashboardStyle {
  return {
    background: style.background,
    background_custom: style.background_custom,
    title_full_screen: style.title_full_screen,
    expandable: style.expandable,
  };
}

export function useDashboardLayout(
  props: DashboardLayoutProps,
  stageSource: Accessor<Stage>,
) {
  // Solid 2 props are lazy memos: reading a prop inside a tracked effect
  // creates a reactive primitive in a forbidden scope. Every prop the effects
  // below observe is read once here, while the component is still being set
  // up, and exposed as a memo they can safely track.
  const owner = createMemo(() => props.owner);
  const dashboardId = createMemo(() => props.dashboardId);
  const document = createMemo(() => props.document);
  const stage = createMemo(() => stageSource());

  const documentTarget = (): boolean =>
    document() !== undefined && document() !== null;
  const target = (): LayoutTarget => {
    const current = document();
    return current === undefined || current === null
      ? { kind: "app", owner: owner(), id: dashboardId() }
      : { kind: "document", doctype: current.doctype, name: current.name };
  };

  const hasExplicitMobileSeed = (): boolean =>
    props.mobileSeed !== undefined && props.mobileSeed.length > 0;
  const desktopSeed = (): WidgetInstance[] =>
    seedInstances(props.apps, props.owner, props.seed, DESKTOP_STAGE, false);
  const mobileSeed = (): WidgetInstance[] =>
    hasExplicitMobileSeed()
      ? seedInstances(
          props.apps,
          props.owner,
          props.mobileSeed ?? [],
          MOBILE_STAGE,
          false,
        )
      : seedInstances(props.apps, props.owner, props.seed, MOBILE_STAGE, true);

  const [desktop, setDesktop] = createSignal<WidgetInstance[]>(desktopSeed());
  const [mobile, setMobile] = createSignal<WidgetInstance[]>(mobileSeed());
  const [desktopSnapshot, setDesktopSnapshot] = createSignal<WidgetInstance[]>(desktop());
  const [mobileSnapshot, setMobileSnapshot] = createSignal<WidgetInstance[]>(mobile());
  const [config, setConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [snapshotConfig, setSnapshotConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [globalStyle, setGlobalStyle] = createSignal<DashboardStyle>({});
  const [editable, setEditable] = createSignal(false);
  const [customized, setCustomized] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [desktopHistory, setDesktopHistory] = createSignal<Snapshot[]>([]);
  const [mobileHistory, setMobileHistory] = createSignal<Snapshot[]>([]);

  let loadToken = 0;
  let disposed = false;

  const isMobileStage = (): boolean => stage().columns === MOBILE_STAGE.columns;
  const activeKey = (): "desktop" | "mobile" => (isMobileStage() ? "mobile" : "desktop");
  const instances = (): WidgetInstance[] =>
    activeKey() === "mobile" ? mobile() : desktop();
  const setInstances = (
    next: WidgetInstance[] | ((current: WidgetInstance[]) => WidgetInstance[]),
  ): void => {
    if (activeKey() === "mobile") {
      setMobile((current) => (typeof next === "function" ? next(current) : next));
    } else {
      setDesktop((current) => (typeof next === "function" ? next(current) : next));
    }
  };
  const history = (): Snapshot[] =>
    activeKey() === "mobile" ? mobileHistory() : desktopHistory();
  const setHistory = (
    next: Snapshot[] | ((current: Snapshot[]) => Snapshot[]),
  ): void => {
    const update = (current: Snapshot[]) =>
      typeof next === "function" ? next(current) : next;
    if (activeKey() === "mobile") {
      setMobileHistory(update);
    } else {
      setDesktopHistory(update);
    }
  };

  const normalize = (widgets: WidgetInstance[], targetStage: Stage): WidgetInstance[] =>
    normalizeForCatalog(props.apps, props.owner, widgets, targetStage);

  const selectedInstance = createMemo(() => {
    const id = selected();
    return id === null ? undefined : findWidgetInTree(instances(), id);
  });

  createTrackedEffect(() => {
    const id = selected();
    if (id !== null && findWidgetInTree(instances(), id) === undefined) {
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
      (props.seed.length > 0 || hasExplicitMobileSeed()) &&
      (!layout.ok ||
        (layout.value.widgets.length === 0 && !layout.value.customized));
    if (layout.ok) {
      const desktopWidgets = normalize(
        seeded ? desktopSeed() : layout.value.widgets,
        DESKTOP_STAGE,
      );
      // A saved row carries both arrangements, so an empty mobile list is a
      // deliberate "no widgets on mobile" and must not fall back to the seed.
      const mobileWidgets = normalize(
        seeded
          ? mobileSeed()
          : layout.value.customized
            ? layout.value.mobile_widgets
            : mobileSeed(),
        MOBILE_STAGE,
      );
      setDesktop(desktopWidgets);
      setMobile(mobileWidgets);
      setDesktopSnapshot(cloneWidgets(desktopWidgets));
      setMobileSnapshot(cloneWidgets(mobileWidgets));
      setConfig(layout.value.config);
      setSnapshotConfig(cloneConfig(layout.value.config));
      setEditable(layout.value.editable);
      setCustomized(seeded ? false : layout.value.customized);
    } else if (seeded) {
      const desktopWidgets = desktopSeed();
      const mobileWidgets = mobileSeed();
      setDesktop(desktopWidgets);
      setMobile(mobileWidgets);
      setDesktopSnapshot(cloneWidgets(desktopWidgets));
      setMobileSnapshot(cloneWidgets(mobileWidgets));
      setConfig(emptyConfig());
      setSnapshotConfig(emptyConfig());
      setEditable(false);
      setCustomized(false);
    } else {
      setFailure(layout.message);
    }
    if (settings.ok) {
      setGlobalStyle(settings.value.style);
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
    setInstances(normalize(widgets, stage()));
    if (nextConfig !== undefined) {
      setConfig(nextConfig);
    }
  };

  const startEdit = (): void => {
    setDesktop((current) => normalize(current, DESKTOP_STAGE));
    setMobile((current) => normalize(current, MOBILE_STAGE));
    setDesktopSnapshot(cloneWidgets(desktop()));
    setMobileSnapshot(cloneWidgets(mobile()));
    setSnapshotConfig(cloneConfig(config()));
    setDesktopHistory([]);
    setMobileHistory([]);
    setEditing(true);
    setNotice(null);
  };

  const cancelEdit = (): void => {
    setDesktop(cloneWidgets(desktopSnapshot()));
    setMobile(cloneWidgets(mobileSnapshot()));
    setConfig(cloneConfig(snapshotConfig()));
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
    setDesktopHistory([]);
    setMobileHistory([]);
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
    const result = await saveLayout(target(), desktop(), mobile(), config());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    const desktopWidgets = normalize(result.value.widgets, DESKTOP_STAGE);
    const mobileWidgets = normalize(
      result.value.mobile_widgets.length > 0 ? result.value.mobile_widgets : mobile(),
      MOBILE_STAGE,
    );
    setDesktop(desktopWidgets);
    setMobile(mobileWidgets);
    setDesktopSnapshot(cloneWidgets(desktopWidgets));
    setMobileSnapshot(cloneWidgets(mobileWidgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(result.value.customized);
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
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
    const desktopWidgets = normalize(result.value.widgets, DESKTOP_STAGE);
    const mobileWidgets = normalize(
      result.value.mobile_widgets.length > 0 ? result.value.mobile_widgets : mobileSeed(),
      MOBILE_STAGE,
    );
    setDesktop(desktopWidgets);
    setMobile(mobileWidgets);
    setDesktopSnapshot(cloneWidgets(desktopWidgets));
    setMobileSnapshot(cloneWidgets(mobileWidgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(false);
    setEditing(false);
    setSelected(null);
    setHistory([]);
    setNotice(null);
  };

  const addWidget = (owner: string, def: WidgetDef): void => {
    const current = instances();
    const selectedId = selected();
    const target =
      selectedId === null ? undefined : findWidgetInTree(current, selectedId);
    const instance = newInstance(current, owner, def);
    // A selected container is the insertion target: the new widget joins its
    // inner grid; otherwise it joins the outer board.
    if (target !== undefined && target.widget === CONTAINER_WIDGET) {
      mutate(
        updateWidgetInTree(current, target.id, (container) => ({
          ...container,
          children: [...(container.children ?? []), instance],
        })),
      );
    } else {
      mutate([...current, instance]);
    }
    setPaletteOpen(false);
    setSelected(instance.id);
  };

  const removeWidget = (id: string): void => {
    mutate(removeWidgetFromTree(instances(), id));
    setSelected(null);
  };

  /** Apply an inspector edit to the active stage immediately, keeping the
   * widget selected so the live change and the panel stay in sync. */
  const updateWidget = (next: WidgetInstance): void => {
    mutate(updateWidgetInTree(instances(), next.id, () => next));
  };

  const placeWidget = (id: string, placement: Placement): void => {
    const current = instances();
    // An out-of-grid, overlapping or below-minimum drop is invalid: leave the
    // arrangement (including its order) exactly as it was and snap back.
    const next = placeWidgetInTree(
      current,
      id,
      placement,
      (reference, targetStage) =>
        sizingFor(props.apps, props.owner, reference, targetStage),
      stage(),
    );
    if (next !== null) {
      mutate(next);
    }
  };

  const openSettings = (): void => {
    setSelected(null);
  };

  /** Board appearance edits are live: they update the effective config at once
   * (the edit snapshot still reverts them with Cancel). */
  const updateBoardStyle = (patch: Partial<DashboardStyle>): void => {
    setConfig((current) => ({
      ...current,
      style: cleanStyle({ ...current.style, ...patch }),
    }));
  };

  const restoreBoardStyle = (): void => {
    setConfig((current) => ({ ...current, style: {} }));
  };

  const paletteGroups = createMemo(() => catalogByCategory(props.apps));

  return {
    instances,
    mobile,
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
    updateWidget,
    updateBoardStyle,
    placeWidget,
    openSettings,
    restoreBoardStyle,
  };
}

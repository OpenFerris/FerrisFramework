/**
 * The shared collection bar's rules.
 *
 * Pins the mirror of `use_collection_actions`
 * (`ferris-web/src/views/views_components/collection.rs`): one reload, "New"
 * only when the DocType grants creation, and a switcher only when there is more
 * than one mode — with the rendered mode named as the current one.
 */

import { describe, expect, it, vi } from "vitest";

import { collectionBarState, resolveCollectionTarget } from "./collection-actions";
import { readListMeta } from "./list-meta";

function target(name = "Task", module = "Projects") {
  return resolveCollectionTarget(readListMeta({ name, module }), "", "");
}

describe("resolveCollectionTarget", () => {
  it("reads the module and DocType from the metadata first", () => {
    const resolved = resolveCollectionTarget(
      readListMeta({ name: "Task", module: "Projects" }),
      "route-module",
      "route-doctype",
    );
    expect(resolved).toEqual({
      module: "Projects",
      doctype: "Task",
      newHref: "/desk/Projects/Task/new",
    });
  });

  it("falls back to the route for a legacy URL with no module", () => {
    const resolved = resolveCollectionTarget(readListMeta({ name: "Task" }), "", "Task");
    expect(resolved.module).toBe("Task");
    expect(resolved.doctype).toBe("Task");
  });

  it("path-encodes both segments of the create URL", () => {
    expect(target("Sales Invoice", "Selling").newHref).toBe(
      "/desk/Selling/Sales%20Invoice/new",
    );
  });
});

describe("collectionBarState", () => {
  const meta = readListMeta({
    name: "Task",
    module: "Projects",
    in_list_view: true,
    in_kanban: true,
    permissions: [{ role: "Task User", create: true }],
  });

  it("publishes reload, the switcher and New", () => {
    const reload = vi.fn();
    const create = vi.fn();
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: true,
      onReload: reload,
      onNew: create,
      actions: [],
      onAction: () => undefined,
    });

    expect(state.doctype).toBe("Task");
    expect(state.status).toBeNull();
    expect(state.saving).toBe(false);
    expect(state.groups).toEqual([]);
    expect(state.actions).toHaveLength(1);
    expect(state.actions?.[0]?.icon).toBe("refresh");
    expect(state.actions?.[0]?.label).toBe("Reload");
    state.actions?.[0]?.run?.();
    expect(reload).toHaveBeenCalledTimes(1);

    expect(state.primary?.label).toBe("New");
    expect(state.primary?.icon).toBe("plus");
    expect(state.primary?.disabled).toBe(false);
    state.primary?.run?.();
    expect(create).toHaveBeenCalledTimes(1);

    expect(state.switcher?.current.href).toBe("/desk/Projects/Task/kanban");
    expect(state.switcher?.options.map((option) => option.href)).toEqual([
      "/desk/Projects/Task",
      "/desk/Projects/Task/kanban",
    ]);
  });

  it("offers no New when the DocType does not grant creation", () => {
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      onAction: () => undefined,
    });
    expect(state.primary).toBeNull();
    expect(state.actions).toHaveLength(1);
  });

  it("draws no switcher when the DocType has a single reachable mode", () => {
    const hidden = readListMeta({ name: "Task", hidden: true, in_kanban: true });
    const state = collectionBarState({
      meta: hidden,
      view: "kanban",
      target: resolveCollectionTarget(hidden, "", ""),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      onAction: () => undefined,
    });
    expect(state.switcher).toBeNull();
  });

  it("publishes the DocType's declared actions as the one extra menu", () => {
    const run = vi.fn();
    const action = {
      name: "close-task",
      label: "Close task",
      actionType: "Server Action",
      action: "myapp.tasks.close",
      group: null,
      hidden: false,
    };
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [action],
      onAction: run,
    });

    expect(state.groups).toHaveLength(1);
    const item = state.groups[0]?.items[0];
    expect(item?.label).toBe("Close task");
    expect(item?.disabled).toBe(false);
    item?.run?.();
    expect(run).toHaveBeenCalledWith(action);
  });

  it("publishes no menu when the DocType declares no actions", () => {
    const state = collectionBarState({
      meta,
      view: "kanban",
      target: target(),
      canCreate: false,
      onReload: () => undefined,
      onNew: () => undefined,
      actions: [],
      onAction: () => undefined,
    });
    expect(state.groups).toEqual([]);
  });
});

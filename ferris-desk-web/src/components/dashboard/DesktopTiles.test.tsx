// @vitest-environment jsdom
/**
 * The desk grid's interaction contract: a resting tile opens on one click, and
 * a folder caption is its name, never an internal member count.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DeskIcon } from "@/app/types";

import { DesktopIconGrid } from "./DesktopTiles";

const workspace: DeskIcon = {
  id: "sales",
  kind: "workspace",
  label: "Sales",
  icon: "grid",
};

const folder: DeskIcon = {
  id: "folder-sales",
  kind: "folder",
  label: "Sales folder",
  icon: "Folder",
  items: [workspace, { ...workspace, id: "sales-2", label: "Sales 2" }],
};

function renderGrid(onOpen: (name: string) => void): void {
  render(() => (
    <DesktopIconGrid
      icons={[workspace, folder]}
      editing={() => false}
      over={() => null}
      selectedId={() => null}
      folders={[folder]}
      onOpen={onOpen}
      onFile={() => undefined}
      onAction={() => undefined}
    />
  ));
}

afterEach(cleanup);

describe("DesktopIconGrid", () => {
  it("opens a workspace with one click", () => {
    const onOpen = vi.fn();
    renderGrid(onOpen);

    fireEvent.click(screen.getByRole("button", { name: "Sales" }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("sales");
  });

  it("keeps only the folder name in the caption", () => {
    renderGrid(() => undefined);

    expect(screen.getByText("Sales folder")).toBeTruthy();
    expect(screen.queryByText("Sales folder (2)")).toBeNull();
  });
});

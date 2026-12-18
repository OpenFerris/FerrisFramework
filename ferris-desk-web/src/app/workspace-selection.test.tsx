// @vitest-environment jsdom
/**
 * The pinned workspace is an instant-paint hint: it lives in `sessionStorage`
 * so a reload of a shared route keeps the same rail, and it can be forgotten
 * when the user returns to the desk grid.
 *
 * The probe is a component because Solid 2 only permits a signal write from an
 * event handler or an effect phase, which is exactly where the shell and the
 * pages call `pinWorkspace`.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createEffect, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import {
  PICKED_WORKSPACE_STORAGE_KEY,
  pickedWorkspace,
  pinWorkspace,
} from "./workspace-selection";

function Probe() {
  return (
    <>
      <button type="button" onClick={() => pinWorkspace("ops")}>
        {pickedWorkspace() ?? "none"}
      </button>
      <button type="button" onClick={() => pinWorkspace(null)}>
        clear
      </button>
      <button type="button" onClick={() => pinWorkspace("  ")}>
        blank
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("workspace selection", () => {
  it("remembers the open workspace in this tab", () => {
    render(() => <Probe />);
    fireEvent.click(screen.getAllByRole("button")[0]!);
    flush();

    expect(screen.getByText("ops")).toBeTruthy();
    expect(sessionStorage.getItem(PICKED_WORKSPACE_STORAGE_KEY)).toBe("ops");
  });

  it("forgets the pin when the desk grid is opened", () => {
    render(() => <Probe />);
    fireEvent.click(screen.getAllByRole("button")[0]!);
    flush();
    fireEvent.click(screen.getByText("clear"));
    flush();

    expect(screen.getByText("none")).toBeTruthy();
    expect(sessionStorage.getItem(PICKED_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it("treats a blank name as no choice", () => {
    render(() => <Probe />);
    fireEvent.click(screen.getAllByRole("button")[0]!);
    flush();
    fireEvent.click(screen.getByText("blank"));
    flush();

    expect(screen.getByText("none")).toBeTruthy();
    expect(sessionStorage.getItem(PICKED_WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it("pins from an effect, the phase /desk/workspace/:workspace uses on mount", () => {
    function EffectProbe() {
      createEffect(
        () => undefined,
        () => pinWorkspace("ops"),
      );
      return <span>{pickedWorkspace() ?? "none"}</span>;
    }

    render(() => <EffectProbe />);
    flush();

    expect(screen.getByText("ops")).toBeTruthy();
  });
});

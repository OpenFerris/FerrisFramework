// @vitest-environment jsdom
/**
 * The widget settings drawer is the whole parameter pipeline: marker layout,
 * sections, the form controls and the Apply validation. This test renders it,
 * not the pure helpers, so a regression in the wiring is visible.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";
import type { AppUi, WidgetDef, WidgetInstance, WidgetParam } from "@/lib/dashboard";

import { WidgetSettings } from "./WidgetSettings";

// The live preview mounts the real `WidgetHost`, which reads the UI feed from
// context; this wiring test has no provider, and it tests the settings panel,
// not the widget body.
vi.mock("./WidgetHost", () => ({ WidgetHost: () => null }));

// jsdom ships no Web Animations API; the SDK's tab presence helper asks for it
// when a panel leaves. An empty list means "no transition to wait for".
if (typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}

// jsdom ships no ResizeObserver; the live preview measures its frame with one.
if (typeof globalThis.ResizeObserver !== "function") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  installCatalogue({}, "en");
});

function param(
  name: string,
  valueType: string,
  extra: Partial<WidgetParam> = {},
): WidgetParam {
  return {
    name,
    "value-type": valueType,
    options: [],
    required: false,
    read_only: false,
    hidden: false,
    ...extra,
  };
}

const definition: WidgetDef = {
  name: "chart",
  label: "Chart",
  component: "acme-chart",
  type: "chart",
  events: [],
  params: [
    param("tab-data", "Tab Break", { label: "Datos" }),
    param("mode", "Data", { label: "Modo" }),
    param("column", "Column Break"),
    param("size", "number", { label: "Tamaño", required: true }),
    param("tab-more", "Tab Break", { label: "Avanzado" }),
    param("note", "Data", { label: "Nota" }),
  ],
};

const apps: AppUi[] = [{ owner: "acme", dashboards: [], widgets: [definition] }];
const instance: WidgetInstance = { id: "w1", widget: "acme.chart", params: [] };

function renderSettings(onApply: (next: WidgetInstance) => void) {
  return render(() => (
    <WidgetSettings
      open
      instance={instance}
      apps={apps}
      owner="acme"
      onClose={() => {}}
      onApply={onApply}
      onRemove={() => {}}
    />
  ));
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("WidgetSettings parameter layout", () => {
  it("paints the tabs and switches the active section", async () => {
    installCatalogue(
      { "views.common.apply": "Apply", "views.dashboard.tab.parameters": "Parameters" },
      "en",
    );
    const { unmount } = renderSettings(() => {});
    await tick();

    fireEvent.click(screen.getByText("Parameters"));
    await tick();

    // `@ui-sdk/solid` portals the dialog under a wrapper jsdom keeps
    // `display:none`; the text/label queries still reach the real markup, which
    // is what this wiring test needs (the browser paints it normally).
    expect(screen.getByText("Datos")).toBeTruthy();
    expect(screen.getByText("Avanzado")).toBeTruthy();
    expect(screen.getByLabelText("Modo")).toBeTruthy();
    expect(screen.queryByLabelText("Nota")).toBeNull();

    fireEvent.click(screen.getByText("Avanzado"));
    await tick();
    expect(screen.getByLabelText("Nota")).toBeTruthy();

    unmount();
  });

  it("blocks Apply on a visible required parameter and writes the draft", async () => {
    installCatalogue(
      {
        "views.common.apply": "Apply",
        "views.dashboard.tab.parameters": "Parameters",
        "components.form.validation.required": "Required",
      },
      "en",
    );
    let applied: WidgetInstance | undefined;
    renderSettings((next) => {
      applied = next;
    });
    await tick();

    fireEvent.click(screen.getByText("Parameters"));
    await tick();

    fireEvent.click(screen.getByText("Apply"));
    await tick();
    expect(screen.getByText("Required")).toBeTruthy();
    expect(applied).toBeUndefined();

    const size = screen.getByLabelText(/Tamaño/) as HTMLInputElement;
    fireEvent.input(size, { target: { value: "10" } });
    // Solid 2 schedules the re-render; Apply reads the settled draft.
    await tick();
    fireEvent.click(screen.getByText("Apply"));
    await tick();
    expect(applied?.params).toContainEqual(["size", "10"]);
  });
});

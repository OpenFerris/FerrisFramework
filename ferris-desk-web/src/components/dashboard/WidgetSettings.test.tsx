// @vitest-environment jsdom
/**
 * The widget settings drawer is the whole parameter pipeline: marker layout,
 * sections, the form controls and live validation. This test renders it, not
 * the pure helpers, so a regression in the wiring is visible.
 */

import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";
import { DESKTOP_STAGE, type AppUi, type WidgetDef, type WidgetInstance, type WidgetParam } from "@/lib/dashboard";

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

function renderSettings(onChange: (next: WidgetInstance) => void) {
  return render(() => (
    <WidgetSettings
      stage={DESKTOP_STAGE}
      open
      inline
      instance={instance}
      apps={apps}
      owner="acme"
      onClose={() => {}}
      onChange={onChange}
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
      { "views.dashboard.tab.parameters": "Parameters" },
      "en",
    );
    const { unmount } = renderSettings(() => {});
    await tick();

    fireEvent.click(screen.getByText("Parameters"));
    await tick();

    expect(screen.getByText("Datos")).toBeTruthy();
    expect(screen.getByText("Avanzado")).toBeTruthy();
    expect(screen.getByLabelText("Modo")).toBeTruthy();
    expect(screen.queryByLabelText("Nota")).toBeNull();

    fireEvent.click(screen.getByText("Avanzado"));
    await tick();
    expect(screen.getByLabelText("Nota")).toBeTruthy();

    unmount();
  });

  it("emits live title and parameter edits without an Apply button", async () => {
    installCatalogue(
      {
        "views.dashboard.tab.parameters": "Parameters",
        "components.form.validation.required": "Required",
      },
      "en",
    );
    let latest: WidgetInstance | undefined;
    const [current, setCurrent] = createSignal<WidgetInstance>(instance);
    render(() => (
      <WidgetSettings
        stage={DESKTOP_STAGE}
        open
        inline
        instance={current()}
        apps={apps}
        owner="acme"
        onClose={() => {}}
        onChange={(next) => {
          latest = next;
          setCurrent(next);
        }}
        onRemove={() => {}}
      />
    ));
    await tick();
    expect(screen.queryByText("Apply")).toBeNull();

    fireEvent.click(screen.getByText("Parameters"));
    await tick();

    const size = screen.getByLabelText(/Tamaño/) as HTMLInputElement;
    fireEvent.input(size, { target: { value: "" } });
    await tick();
    expect(screen.getByText("Required")).toBeTruthy();
    expect(latest?.params ?? []).not.toContainEqual(["size", ""]);

    fireEvent.input(size, { target: { value: "10" } });
    await tick();
    await tick();
    expect(screen.queryByText("Required")).toBeNull();
    expect(latest?.params).toContainEqual(["size", "10"]);
    // The live parent update keeps the same instance and active tab.
    expect(screen.getByText("Datos")).toBeTruthy();
  });
});


describe("WidgetSettings advanced visibility", () => {
  it("edits the base visible_when condition live and keeps the last valid value on error", async () => {
    installCatalogue(
      {
        "views.dashboard.tab.advanced": "Advanced",
        "views.dashboard.visibility.title": "Visibility condition",
        "views.dashboard.visibility.hint": "Visibility hint",
        "views.dashboard.visibility.invalid_json": "Invalid visibility JSON",
      },
      "en",
    );
    const stored: WidgetInstance = {
      id: "w1",
      widget: "acme.chart",
      params: [["visible_when", '{"doc":"status","op":"equals","value":"Open"}']],
    };
    let latest: WidgetInstance | undefined = stored;
    const [current, setCurrent] = createSignal<WidgetInstance>(stored);
    render(() => (
      <WidgetSettings
        stage={DESKTOP_STAGE}
        open
        inline
        instance={current()}
        apps={apps}
        owner="acme"
        onClose={() => {}}
        onChange={(next) => {
          latest = next;
          setCurrent(next);
        }}
        onRemove={() => {}}
      />
    ));
    await tick();

    fireEvent.click(screen.getByText("Advanced"));
    await tick();
    const input = screen.getByLabelText("Visibility condition") as HTMLTextAreaElement;
    expect(input.value).toBe('{"doc":"status","op":"equals","value":"Open"}');

    fireEvent.input(input, { target: { value: "" } });
    await tick();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(latest?.params.some(([name]) => name === "visible_when")).toBe(false);

    const valid = '{"method":"myapp.can_see","args":{"team":"ops"}}';
    fireEvent.input(input, { target: { value: valid } });
    await tick();
    expect(latest?.params).toContainEqual(["visible_when", valid]);

    fireEvent.input(input, { target: { value: "not-json" } });
    await tick();
    expect(screen.getByText("Invalid visibility JSON")).toBeTruthy();
    expect(latest?.params).toContainEqual(["visible_when", valid]);
  });
});

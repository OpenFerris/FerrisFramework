// @vitest-environment jsdom
/**
 * A `Button` field names a `DocType Action` row, never a bare method.
 *
 * The control only paints when the form says the row is declared and runnable;
 * clicking it calls `runAction(name)` and nothing else. The runner (confirm,
 * params, refresh, result) belongs to the form, not to this widget.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FieldState } from "@/types/bridge";
import type { FormContext } from "./types";

import { ButtonControl } from "./static";

afterEach(cleanup);

function field(overrides: Partial<FieldState> = {}): FieldState {
  return {
    fieldname: "archive_button",
    label: "Archive",
    fieldtype: "Button",
    options: "archive",
    link_filters: null,
    reqd: false,
    read_only: false,
    placeholder: null,
    description: null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    value: { text: "", checked: false },
    error: null,
    defaulted: false,
    ...overrides,
  };
}

function context(overrides: Partial<FormContext> = {}): FormContext {
  return {
    doctype: "Task",
    name: "TASK-1",
    isNew: false,
    doc: { status: "active" },
    fieldText: () => "",
    reload: () => undefined,
    notify: () => undefined,
    runAction: vi.fn(),
    canRunAction: () => true,
    ...overrides,
  };
}

function control(ctx: FormContext, current: FieldState = field()) {
  return render(() => (
    <ButtonControl
      field={current}
      id="field-archive"
      readOnly={false}
      required={false}
      ctx={ctx}
      onText={() => undefined}
      onCheck={() => undefined}
      onBlur={() => undefined}
    />
  ));
}

describe("ButtonControl", () => {
  it("runs the declared action named in options", () => {
    const ctx = context();
    control(ctx);

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));

    expect(ctx.runAction).toHaveBeenCalledTimes(1);
    expect(ctx.runAction).toHaveBeenCalledWith("archive");
  });

  it("paints nothing when the action is unavailable or undeclared", () => {
    const ctx = context({ canRunAction: () => false });
    control(ctx);

    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(ctx.runAction).not.toHaveBeenCalled();
  });

  it("treats the option text as the row name and trims it", () => {
    const ctx = context();
    control(ctx, field({ options: " archive " }));

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));

    expect(ctx.runAction).toHaveBeenCalledWith("archive");
  });
});

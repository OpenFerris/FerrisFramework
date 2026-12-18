// @vitest-environment jsdom
/**
 * The read-only banner must not name Amend when the document cannot be
 * amended. A workflow state can carry `read` and no `amend` (the Work Part
 * Submitted state does), and the old copy sent the user to an action that was
 * not in the bar.
 */

import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FormView } from "@/types/bridge";

vi.mock("@/app/text", () => ({
  t: (key: string) =>
    ({
      "components.form.status.submitted_readonly_plain":
        "This document is submitted: its fields are read-only.",
      "components.form.status.cancelled_readonly_plain":
        "This document is cancelled: its fields are read-only.",
      "components.form.status.cancelled_readonly":
        "This document is cancelled: its fields are read-only. Use Amend to create a draft.",
    })[key] ?? key,
  translate: (message: unknown) => String(message),
}));

import { FormBanners } from "./FormBanners";

afterEach(cleanup);

function view(overrides: Partial<FormView> = {}): FormView {
  return {
    mode: "edit",
    doctype: "Task",
    title: "Task",
    name: "TASK-1",
    docstatus: 1,
    is_new: false,
    is_single: false,
    submittable: true,
    workflow_state: null,
    workflow: null,
    neighbors: null,
    liked: false,
    like_count: 0,
    child_metas: {},
    fields: [],
    tabs: [],
    default_tab: "",
    sections: [],
    dirty: false,
    loading: false,
    saving: false,
    error: null,
    error_detail: null,
    notice: null,
    allow_print: true,
    actions: {
      can_save: false,
      can_submit: false,
      can_cancel: false,
      can_amend: false,
      can_delete: false,
      can_duplicate: false,
      can_rename: false,
    },
    ...overrides,
  };
}

describe("FormBanners", () => {
  it("does not offer Amend on a submitted document", () => {
    render(() => <FormBanners view={view()} />);
    expect(screen.getByText(/submitted/i).textContent).toMatch(/read-only/i);
    expect(screen.queryByText(/Use Amend/i)).toBeNull();
  });

  it("offers Amend only when the cancelled document can be amended", () => {
    render(() => <FormBanners view={view({ docstatus: 2 })} />);
    expect(screen.getByText(/cancelled/i).textContent).not.toMatch(/Use Amend/i);
    cleanup();

    render(() => (
      <FormBanners
        view={view({
          docstatus: 2,
          actions: {
            can_save: false,
            can_submit: false,
            can_cancel: false,
            can_amend: true,
            can_delete: false,
            can_duplicate: false,
            can_rename: false,
          },
        })}
      />
    ));
    expect(screen.getByText(/cancelled/i).textContent).toMatch(/Use Amend/i);
  });
});

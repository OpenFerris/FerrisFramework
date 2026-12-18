// @vitest-environment jsdom
/**
 * The form page's wiring around a custom `form.view`.
 *
 * The body belongs to the app, so "Jump to field" and "Shortcuts" have no
 * target. The bar must be told (the menu omits both) and the two dialogs must
 * not be mounted at all. Save/Submit stay with `useFormShortcuts`.
 */

import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  customView: null as null | { owner: string; extension: string },
}));

vi.mock("@solidjs/router", () => ({
  useParams: () => ({ module: "Projects", doctype: "Task", name: "TASK-1" }),
  useLocation: () => ({ pathname: "/desk/Projects/Task/TASK-1" }),
  useNavigate: () => vi.fn(),
  useSearchParams: () => [{}],
}));

vi.mock("@/pages/form/use-form-loader", () => ({
  useFormLoader: () => ({
    missing: () => null,
    failure: () => null,
    view: () => ({
      mode: "edit",
      doctype: "Task",
      title: "Task",
      name: "TASK-1",
      docstatus: 0,
      is_new: false,
      is_single: false,
      submittable: true,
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
        can_save: true,
        can_submit: false,
        can_cancel: false,
        can_amend: false,
        can_delete: false,
        can_duplicate: false,
        can_rename: false,
      },
    }),
    titleField: () => null,
    activeTab: () => null,
    setActiveTab: () => undefined,
    metaState: () => ({}),
    metaValue: () => ({}),
    doc: () => ({}),
    reload: () => undefined,
    refreshDoc: () => undefined,
    refreshMeta: () => undefined,
    load: () => undefined,
    dispose: () => undefined,
    isDisposed: () => false,
    artifact: () => null,
    lease: {},
    hooks: {},
    runClientScriptEvent: async () => ({ ok: true }),
  }),
}));

vi.mock("@/pages/form/use-form-actions", () => ({
  useFormActions: () => ({
    send: () => undefined,
    sendText: () => undefined,
    sendCheck: () => undefined,
    setFieldProperty: () => undefined,
    ensureChildMeta: () => undefined,
    childMeta: () => ({}),
    fieldProperties: () => ({}),
    isVisible: () => true,
    isReadOnly: () => false,
    isRequired: () => false,
    evalRuleChecked: () => true,
    runner: {
      run: async () => undefined,
      submit: async () => undefined,
      isBusy: () => false,
      dialog: () => null,
      closeDialog: () => undefined,
      available: () => true,
    },
    surface: () => ({
      kind: "form",
      doctype: "Task",
      name: "TASK-1",
      doc: {},
      selection: [],
      facts: {},
      evaluate: () => true,
      navigate: () => undefined,
    }),
    runAction: () => undefined,
    canRunAction: () => true,
    runDeclaredAction: () => undefined,
    doExport: () => undefined,
    doCopy: () => undefined,
    goToNeighbor: () => undefined,
    resetForLoad: () => undefined,
    dispose: () => undefined,
  }),
}));

vi.mock("@/pages/form/use-form-projection", () => ({
  useFormProjection: () => ({
    canPrint: () => true,
    neighbors: () => null,
    docActions: () => [],
    customView: () => state.customView,
    hasStoredDocument: () => true,
    linkedDocuments: () => [],
    columnOccupied: () => false,
    tabs: () => [],
    active: () => "",
    projected: () => [],
    formContext: () => ({}),
    childMetaFor: () => null,
    tagsValue: () => "",
    tagsReadOnly: () => true,
    likePending: () => false,
    toggleLike: () => undefined,
    listHref: () => "/desk/Projects/Task",
    reset: () => undefined,
  }),
}));

vi.mock("@/pages/form/use-form-shortcuts", () => ({
  useFormShortcuts: () => ({
    bypassGuard: () => undefined,
    leaveOpen: () => false,
    stay: () => undefined,
    confirmLeave: () => undefined,
  }),
}));

vi.mock("@/pages/form/use-form-tours", () => ({
  useFormTours: () => ({
    tours: () => [],
    activeTour: () => null,
    startTour: () => undefined,
    closeTour: () => undefined,
    finishTour: () => undefined,
  }),
}));

vi.mock("@/components/ext/DocViewHost", () => ({
  useFormViewExtension: () => () => null,
}));

vi.mock("@/components/form/FormTopBar", () => ({
  FormTopBar: (props: { customView?: boolean }) => (
    <div
      data-testid="form-topbar"
      data-custom-view={String(props.customView)}
    />
  ),
}));

vi.mock("@/components/form/FormBody", () => ({
  FormBody: () => <div data-testid="form-body" />,
}));

vi.mock("@/components/form/FormTour", () => ({
  FormTour: () => null,
}));

vi.mock("@/components/form/FormDialogs", () => ({
  RenameDialog: () => null,
  DeleteDialog: () => null,
  LeaveDialog: () => null,
  LinkedDocumentsDialog: () => null,
  // Mount markers: the point is whether the page mounts the component, not
  // whether its `open` prop happens to be true.
  JumpToFieldDialog: () => <div data-testid="jump-dialog" />,
  ShortcutsDialog: () => <div data-testid="shortcuts-dialog" />,
}));

import FormPage from "./FormPage";

beforeEach(() => {
  state.customView = null;
});

afterEach(() => {
  cleanup();
  state.customView = null;
});

describe("FormPage custom form.view", () => {
  it("mounts the field dialogs and tells the bar there is no custom view", () => {
    render(() => <FormPage />);

    expect(screen.getByTestId("jump-dialog")).toBeTruthy();
    expect(screen.getByTestId("shortcuts-dialog")).toBeTruthy();
    expect(
      screen.getByTestId("form-topbar").getAttribute("data-custom-view"),
    ).toBe("false");
  });

  it("does not mount the field dialogs when the app owns the body", () => {
    state.customView = { owner: "crm", extension: "task-view" };
    render(() => <FormPage />);

    expect(screen.queryByTestId("jump-dialog")).toBeNull();
    expect(screen.queryByTestId("shortcuts-dialog")).toBeNull();
    expect(
      screen.getByTestId("form-topbar").getAttribute("data-custom-view"),
    ).toBe("true");
  });
});

// @vitest-environment jsdom
/**
 * The list's collection surface.
 *
 * The page owns the bridge between the list state machine and the shared
 * action runner: the facts it publishes, the selection/filters the surface
 * carries, and the row menu it hands the table. The table and the state machine
 * are mocked so this file pins the wiring, not their own behaviour (covered by
 * `ListTable.test.tsx` and the core's tests).
 */

import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ActionRunner, ActionSurface } from "@/lib/action-model";
import type { DeclaredAction } from "@/lib/form-doctype";
import type { ListTableProps } from "@/components/list/ListTable";
import type { FormBarState } from "@/components/form/form-bar";
import type { ListView } from "@/types/bridge";

import ListPage from "./ListPage";

const state = vi.hoisted(() => ({
  selectionCount: 0,
  selected: [] as string[],
  published: null as FormBarState | null,
  table: null as ListTableProps | null,
  runner: null as ActionRunner | null,
  advanced: [] as Array<Record<string, unknown>>,
  quick: [] as Array<Record<string, unknown>>,
  actions: null as Array<Record<string, unknown>> | null,
}));

vi.mock("@solidjs/router", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ module: "Projects", doctype: "Task" }),
  useLocation: () => ({ pathname: "/desk/Projects/Task", search: "" }),
}));

vi.mock("@/app/session", () => ({
  useSession: () => ({
    user: () => ({
      id: "ana",
      email: "ana@example.test",
      full_name: "Ana",
      username: "ana",
      roles: ["Task User"],
      user_type: "system",
    }),
  }),
}));

vi.mock("@/lib/action-runner", () => ({
  useActionRunner: () => state.runner,
}));

vi.mock("@/components/form/form-bar", () => ({
  useFormBar: () => ({
    state: () => state.published,
    publish: (next: FormBarState | null) => {
      state.published = next;
    },
  }),
}));

vi.mock("@/components/list/use-engagement", () => ({
  createListEngagement: () => ({
    engagement: () => ({}),
    likePending: () => false,
    toggleLike: () => undefined,
  }),
}));

vi.mock("@/components/list/ListTable", () => ({
  ListSkeleton: () => null,
  ListTable: (props: ListTableProps) => {
    state.table = props;
    return null;
  },
}));

vi.mock("@/components/list/ListToolbar", () => ({
  ListToolbar: () => null,
}));

vi.mock("@/components/list/ListBanners", () => ({
  BulkFailureBanner: () => null,
  BulkRunningBanner: () => null,
  ErrorBanner: () => null,
}));

vi.mock("@/components/MissingArtifact", () => ({
  MissingArtifact: () => null,
}));

/** The DocType's declared rows, as `DynMeta.actions` carries them. */
const DECLARED = [
  {
    name: "acknowledge",
    document_type: "Task",
    label: "Acknowledge",
    action_type: "Server Action",
    action: "myapp.tasks.acknowledge",
    context: "Collection",
    target: "Selection",
    placement: "Menu",
  },
  {
    name: "rerun",
    document_type: "Task",
    label: "Rerun",
    action_type: "Server Action",
    action: "myapp.tasks.rerun",
    context: "Collection",
    target: "Query",
    placement: "Menu",
  },
  {
    name: "open-doc",
    document_type: "Task",
    label: "Document only",
    action_type: "Server Action",
    action: "myapp.tasks.open",
    context: "Document",
    target: "Document",
    placement: "Menu",
  },
  {
    name: "close-row",
    document_type: "Task",
    label: "Close",
    action_type: "Server Action",
    action: "myapp.tasks.close",
    context: "Document",
    target: "Document",
    placement: "Menu",
    row_action: true,
  },
];

function view(): ListView {
  return {
    doctype: "Task",
    columns: [
      {
        fieldname: "subject",
        label: "Subject",
        width: null,
        sortable: true,
        fieldtype: "Data",
        options: null,
      },
    ],
    rows: [
      {
        name: "TASK-1",
        subject: "Fix the printer",
        status: "Open",
        docstatus: 0,
        modified: "2026-01-02T03:04:05Z",
      },
    ],
    total: 1,
    loading: false,
    loading_more: false,
    error: null,
    selection_count: state.selectionCount,
    selected: state.selected,
    all_page_checked: false,
    has_more: false,
    page_size: 20,
    page: 0,
    page_count: 1,
    only_liked: false,
    order: "modified desc",
    sort: ["modified", true],
    bulk_confirm: false,
    bulk_running: false,
    bulk_failure: null,
    bulk_progress: {
      total: 0,
      done: 0,
      failed: [],
      running: false,
      fatal: null,
      batch: [],
    },
  };
}

vi.mock("@/pages/list/use-list-view", () => ({
  useListView: () => ({
    moduleName: () => "Projects",
    doctype: () => "Task",
    meta: () => ({
      name: "Task",
      module: "Projects",
      titleField: "subject",
      isSubmittable: true,
      allowImport: false,
      allowExport: false,
    }),
    metaRaw: () => ({
      name: "Task",
      module: "Projects",
      permissions: [{ role: "Task User", write: true, create: true, delete: true }],
      actions: state.actions ?? DECLARED,
    }),
    artifact: () => null,
    view,
    projection: () => ({
      pageSize: 20,
      selected: state.selected,
      onlyLiked: false,
      bulkFailure: null,
      bulkProgress: null,
    }),
    selection: () => new Set(state.selected),
    onlyLiked: () => false,
    allColumns: () => [],
    quickFields: () => [],
    filterFields: () => [],
    canCreate: () => true,
    canDelete: () => true,
    canWrite: () => true,
    failure: () => null,
    missing: () => null,
    advanced: () => state.advanced,
    quick: () => state.quick,
    fixedFilters: () => [],
    search: () => "",
    scrollRevision: () => 0,
    resetScroll: () => undefined,
    bulkBatch: () => 0,
    setBulkBatch: () => undefined,
    importOpen: () => false,
    setImportOpen: () => undefined,
    bulkUpdateOpen: () => false,
    setBulkUpdateOpen: () => undefined,
    single: () => false,
    load: () => undefined,
    send: () => undefined,
    applyFilters: () => undefined,
    applyQuickFilters: () => undefined,
    applySearch: () => undefined,
    clearFilters: () => undefined,
    toggleOnlyLiked: () => undefined,
    loadMore: () => undefined,
    toggleRow: () => undefined,
    selectedRows: () => [],
    exportRows: () => undefined,
    exportFiltered: () => undefined,
    filtered: () => false,
  }),
}));

afterEach(() => {
  cleanup();
  state.selectionCount = 0;
  state.selected = [];
  state.published = null;
  state.table = null;
  state.advanced = [];
  state.quick = [];
  state.actions = null;
});

function runner(overrides: Partial<ActionRunner> = {}): ActionRunner {
  return {
    run: vi.fn(),
    submit: vi.fn(),
    isBusy: () => false,
    dialog: () => null,
    closeDialog: () => undefined,
    available: () => true,
    ...overrides,
  };
}

function labels(): string[] {
  return (state.published?.groups ?? []).flatMap((group) =>
    group.items.map((item) => item.label),
  );
}

function mount() {
  render(() => <ListPage />);
}

describe("ListPage collection surface", () => {
  it("hides selection actions with nothing checked and keeps query actions", () => {
    state.runner = runner();
    mount();

    expect(labels()).toEqual(["Rerun"]);
    // The document-only action never reaches a collection bar…
    expect(labels()).not.toContain("Document only");
    // …while the row action is handed to the table.
    expect(state.table?.rowActions?.map((action: DeclaredAction) => action.name)).toEqual([
      "close-row",
    ]);
    expect(state.table?.submittable).toBe(true);
  });

  it("shows selection actions with the checked count in the label", () => {
    state.selectionCount = 3;
    state.selected = ["A", "B", "C"];
    state.runner = runner();
    mount();

    expect(labels()).toEqual(["Acknowledge (3)", "Rerun"]);
  });

  it("sends the checked names and the applied filters with a collection action", () => {
    state.selectionCount = 2;
    state.selected = ["A", "B"];
    state.advanced = [{ field: "status", op: "=", value: "open", or: false }];
    state.quick = [{ field: "priority", op: "=", value: "high", or: true }];
    const run = vi.fn();
    state.runner = runner({ run });
    mount();

    const item = state.published?.groups
      .flatMap((group) => group.items)
      .find((candidate) => candidate.label.startsWith("Rerun"));
    item?.run?.();

    expect(run).toHaveBeenCalledTimes(1);
    const [, surface] = run.mock.calls[0] as [DeclaredAction, ActionSurface];
    expect(surface.kind).toBe("collection");
    expect(surface.selection).toEqual(["A", "B"]);
    expect(surface.filters).toEqual([...state.advanced, ...state.quick]);
    expect(surface.facts.selectionCount).toBe(2);
    expect(surface.facts.isNew).toBe(false);
    expect(surface.facts.isDirty).toBe(false);
    expect(surface.facts.page).toBe("list");
    expect(surface.facts.roles).toBe("Task User");
    expect(surface.facts.canWrite).toBe(true);
  });

  it("runs a row action with the row's name and a zero selection", () => {
    state.selectionCount = 2;
    state.selected = ["A", "B"];
    const run = vi.fn();
    state.runner = runner({ run });
    mount();

    const action = state.table?.rowActions?.[0];
    expect(action).toBeDefined();
    const row = { name: "TASK-1", subject: "Fix the printer" };
    state.table?.onRowAction?.(action as DeclaredAction, row);

    expect(run).toHaveBeenCalledTimes(1);
    const [, surface] = run.mock.calls[0] as [DeclaredAction, ActionSurface];
    expect(surface.kind).toBe("row");
    expect(surface.name).toBe("TASK-1");
    expect(surface.doc).toEqual(row);
    expect(surface.facts.selectionCount).toBe(0);
    expect(surface.facts.page).toBe("list");
  });

  it("paints no row column when no action opted into row_action", () => {
    state.actions = [
      {
        name: "open-doc",
        document_type: "Task",
        label: "Document only",
        action_type: "Server Action",
        action: "myapp.tasks.open",
        context: "Document",
        target: "Document",
        placement: "Menu",
        row_action: false,
      },
    ];
    state.runner = runner();
    mount();

    expect(state.table?.rowActions).toEqual([]);
  });

  it("asks the runner before painting a row action", () => {
    const available = vi.fn(() => false);
    state.runner = runner({ available });
    mount();

    const action = state.table?.rowActions?.[0] as DeclaredAction;
    // The bar also consults the runner for its query action; what matters
    // here is that the row menu never paints an action the rules refuse.
    expect(state.table?.rowActionEnabled?.(action, { name: "TASK-1" })).toBe(false);
    expect(available).toHaveBeenCalled();
  });
});

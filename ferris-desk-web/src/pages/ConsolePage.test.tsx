// @vitest-environment jsdom
/**
 * `/desk/console` has two doors: a lesser role is told why the console is
 * administration-only and the endpoints are never called; an administrator gets
 * the editor, the method list and a dynamic result table. The wire parsing is
 * covered by `lib/console.test.ts`; this file pins the page's own behaviour.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionState = vi.hoisted(() => ({ roles: ["System Manager"] }));

vi.mock("@/app/session", () => ({
  useSession: () => ({
    user: () => ({
      id: "console@local",
      email: "console@local",
      full_name: "Console User",
      username: "Console",
      roles: sessionState.roles,
      user_type: "system_user",
    }),
  }),
}));

vi.mock("@/lib/console", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/console")>();
  return {
    ...actual,
    fetchConsoleMethods: vi.fn(),
    runConsoleQuery: vi.fn(),
  };
});

import { installCatalogue } from "@/lib/translate";
import { fetchConsoleMethods, runConsoleQuery } from "@/lib/console";

import ConsolePage from "./ConsolePage";

const fetchMethods = vi.mocked(fetchConsoleMethods);
const runQuery = vi.mocked(runConsoleQuery);

const CATALOGUE = {
  "views.console.title": "System Console",
  "views.console.description":
    "Run read-only SQL and inspect the registered server methods. System Manager or Administrator only.",
  "views.console.read_only": "Read-only",
  "views.console.restricted": "Restricted",
  "views.console.run": "Run",
  "views.console.running": "Running…",
  "views.console.reload_methods": "Reload methods",
  "views.console.forbidden_title": "Administrators only",
  "views.console.forbidden_body":
    "The System Console runs read-only SQL for System Manager and Administrator. Your account does not have either role.",
  "views.console.back_to_desk": "Go to the desk",
  "views.console.editor_title": "Query",
  "views.console.sql_label": "SQL",
  "views.console.sql_placeholder": "SELECT name FROM tabTask LIMIT 20",
  "views.console.shortcut_hint": "Press Ctrl or Cmd + Enter to run.",
  "views.console.schema_hint":
    "One read-only SELECT or WITH statement. The server rejects changes, extra statements and queries over the row cap.",
  "views.console.limit_label": "Row limit",
  "views.console.limit_hint": "Optional. The server caps the result at 10,000 rows.",
  "views.console.limit_invalid": "Use a whole number between 1 and 10,000.",
  "views.console.results_title": "Results",
  "views.console.results_idle": "Run a query to see its rows here.",
  "views.console.results_caption": "Query results",
  "views.console.results_total": "{count} rows returned",
  "views.console.truncated": "The result was cut at the row cap.",
  "views.console.empty": "The query returned no rows.",
  "views.console.null": "NULL",
  "views.console.error_title": "The query failed",
  "views.console.methods_title": "Registered methods",
  "views.console.methods_description":
    "Rust handlers under /api/method. Copy a name or insert it into the editor.",
  "views.console.methods_loading": "Loading methods…",
  "views.console.methods_empty": "This server registered no methods.",
  "views.console.methods_count": "{count} methods",
  "views.console.methods_error_title": "Could not load the methods",
  "views.console.insert": "Insert",
  "views.console.copy": "Copy",
  "views.console.copied": "Copied {method}.",
  "views.console.copy_failed": "Could not copy the method name.",
};

function renderPage(): void {
  const Router = createRouter({
    routes: [{ path: "/desk/console", component: ConsolePage }],
    history: memoryHistory("/desk/console"),
  });
  render(() => <Router>{(props) => props.children}</Router>);
}

beforeEach(() => {
  sessionState.roles = ["System Manager"];
  installCatalogue(CATALOGUE, "en");
  fetchMethods.mockReset();
  runQuery.mockReset();
  fetchMethods.mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  installCatalogue({}, "en");
});

describe("ConsolePage", () => {
  it("explains the role gate and never calls the admin endpoints", async () => {
    sessionState.roles = ["Reader"];
    renderPage();

    expect(await screen.findByText("Administrators only")).toBeTruthy();
    expect(
      screen.getByText(
        "The System Console runs read-only SQL for System Manager and Administrator. Your account does not have either role.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("SQL")).toBeNull();
    expect(fetchMethods).not.toHaveBeenCalled();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("renders dynamic results and runs the SQL from the keyboard", async () => {
    sessionState.roles = ["Administrator"];
    fetchMethods.mockResolvedValue({ ok: true, value: ["admin.rebuild"] });
    runQuery.mockResolvedValue({
      ok: true,
      value: {
        columns: [
          { fieldname: "name", label: "Name", fieldtype: "Data" },
          { fieldname: "note", label: "Note", fieldtype: "Data" },
        ],
        rows: [
          ["a", null],
          ["b", "ok"],
        ],
        total: 2,
        truncated: false,
      },
    });

    renderPage();

    expect(await screen.findByText("admin.rebuild")).toBeTruthy();
    const editor = screen.getByLabelText("SQL");
    fireEvent.input(editor, { target: { value: "SELECT name, note FROM tabTask" } });
    await Promise.resolve();
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });

    expect(await screen.findByText("Name")).toBeTruthy();
    expect(await screen.findByText("Note")).toBeTruthy();
    expect(await screen.findByText("2 rows returned")).toBeTruthy();
    expect(await screen.findByText("NULL")).toBeTruthy();
    expect(runQuery).toHaveBeenCalledWith(
      "SELECT name, note FROM tabTask",
      1000,
    );
  });

  it("inserts a registered method into the editor", async () => {
    fetchMethods.mockResolvedValue({ ok: true, value: ["admin.rebuild"] });
    renderPage();

    const insert = await screen.findByRole("button", { name: "Insert" });
    fireEvent.click(insert);
    await Promise.resolve();

    const editor = screen.getByLabelText("SQL") as HTMLTextAreaElement;
    expect(editor.value.endsWith("admin.rebuild")).toBe(true);
  });

  it("paints the server's query error instead of an empty table", async () => {
    runQuery.mockResolvedValue({
      ok: false,
      status: 429,
      message: "console query limit reached; try again in a minute",
    });

    renderPage();

    const editor = screen.getByLabelText("SQL");
    fireEvent.input(editor, { target: { value: "SELECT 1" } });
    await Promise.resolve();
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });

    expect(await screen.findByText("The query failed")).toBeTruthy();
    expect(
      await screen.findByText("console query limit reached; try again in a minute"),
    ).toBeTruthy();
  });
});

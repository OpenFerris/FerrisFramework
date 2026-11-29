// @vitest-environment jsdom
/**
 * `/desk/portal/:form` is three real screens: the labelled first read, the
 * form that does not publish its list, and the empty submission table. The
 * parser rules and the call shapes are pinned in `lib/website.test.ts`; this
 * file pins what the page says in each state.
 */

import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installCatalogue } from "@/lib/translate";
import {
  fetchWebsiteForm,
  listSubmissions,
  submissionRoute,
  type WebsiteFormConfig,
  type WebsiteSubmission,
} from "@/lib/website";

import PortalPage from "./PortalPage";

vi.mock("@/app/session", () => ({
  useSession: () => ({
    user: () => ({ id: "alice@local", roles: ["Desk User"], user_type: "system_user" }),
  }),
}));

vi.mock("@/lib/effects", () => ({ pushToast: vi.fn() }));

vi.mock("@/lib/modules", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/modules")>();
  return {
    ...actual,
    fetchNavigation: vi.fn(async () => ({ workspaces: [], icons: [] })),
  };
});

vi.mock("@/lib/website", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/website")>();
  return {
    ...actual,
    fetchWebsiteForm: vi.fn(),
    listSubmissions: vi.fn(),
  };
});

const fetchForm = vi.mocked(fetchWebsiteForm);
const fetchList = vi.mocked(listSubmissions);

const CATALOGUE = {
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.error": "Something went wrong",
  "components.list.status.cancelled": "Cancelled",
  "components.list.status.draft": "Draft",
  "components.list.status.submitted": "Submitted",
  "views.common.go_to_desk": "Go to the desk",
  "views.common.loading": "Loading…",
  "views.common.retry": "Retry",
  "views.common.delete": "Delete",
  "views.portal.subtitle": "Submissions you sent through {doctype}.",
  "views.portal.missing_name": "The address does not name a form.",
  "views.portal.not_found_title": "This form does not exist",
  "views.portal.not_found_body": "It may have been deleted, or the address is stale.",
  "views.portal.list_off_title": "This form does not publish a list",
  "views.portal.list_off_body": "Your submissions are stored, but the form does not show them here.",
  "views.portal.read_only": "This form lets you read your submissions but not edit them.",
  "views.portal.loading_list": "Loading your submissions…",
  "views.portal.empty_title": "No submissions yet",
  "views.portal.empty_body": "Documents you send through this form will appear here.",
  "views.portal.column_name": "Name",
  "views.portal.column_modified": "Modified",
  "views.portal.column_status": "Status",
  "views.portal.column_actions": "Actions",
  "views.portal.published": "Published",
  "views.portal.draft": "Draft",
  "views.portal.open_form": "Open form",
  "views.portal.delete_title": "Delete this submission?",
  "views.portal.delete_body": "The document {name} is deleted.",
  "views.portal.delete_confirm": "Delete submission",
  "views.portal.deleted": "The submission was deleted.",
  "views.portal.delete_failed": "Could not delete the submission: {message}",
};

function config(overrides: Partial<WebsiteFormConfig> = {}): WebsiteFormConfig {
  return {
    name: "Contact",
    route: "/contact",
    doctype: "Contact",
    published: true,
    fieldsSource: "metadata",
    fields: [
      {
        fieldname: "full_name",
        label: "Full name",
        fieldtype: "Data",
        reqd: true,
        options: [],
        supported: true,
      },
    ],
    unsupported: [],
    requireLogin: true,
    allowGuest: false,
    allowMultiple: true,
    allowEdit: true,
    showList: true,
    successUrl: "",
    ...overrides,
  };
}

function renderPage(): void {
  const Router = createRouter({
    routes: [{ path: "/desk/portal/:form", component: PortalPage }],
    history: memoryHistory("/desk/portal/Contact"),
  });
  render(() => <Router>{(props) => props.children}</Router>);
}

function submission(overrides: Partial<WebsiteSubmission> = {}): WebsiteSubmission {
  return {
    name: "CONTACT-0001",
    owner: "alice@local",
    modified: "2026-11-29T09:00:00Z",
    docstatus: 1,
    workflowState: null,
    values: { full_name: "Alice" },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  installCatalogue({}, "en");
});

describe("PortalPage", () => {
  it("labels the first read instead of leaving the screen blank", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockReturnValue(new Promise(() => undefined));
    renderPage();

    expect(await screen.findByText("Loading…")).toBeTruthy();
    expect(fetchForm).toHaveBeenCalledWith("Contact");
  });

  it("explains a form that does not publish its list", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockResolvedValue({ ok: true, value: config({ showList: false }) });
    renderPage();

    expect(await screen.findByText("This form does not publish a list")).toBeTruthy();
    expect(fetchList).not.toHaveBeenCalled();
  });

  it("paints the empty submission list", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockResolvedValue({ ok: true, value: config() });
    fetchList.mockResolvedValue({ ok: true, value: [] });
    renderPage();

    expect(await screen.findByText("No submissions yet")).toBeTruthy();
    expect(fetchList).toHaveBeenCalledWith("Contact");
  });

  it("carries the document link and the delete action into the mobile card", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockResolvedValue({ ok: true, value: config() });
    fetchList.mockResolvedValue({ ok: true, value: [submission()] });
    renderPage();

    // One copy in the `md+` table, one in the `<md` card.
    const links = await screen.findAllByRole("link", { name: "Alice" });
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      submissionRoute([], "Contact", "CONTACT-0001"),
      submissionRoute([], "Contact", "CONTACT-0001"),
    ]);

    const deletes = screen.getAllByRole("button", { name: "Delete: Alice" });
    expect(deletes).toHaveLength(2);
    expect(deletes.every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  });

  it("hides the document link and the delete action when the form is read only", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockResolvedValue({ ok: true, value: config({ allowEdit: false }) });
    fetchList.mockResolvedValue({ ok: true, value: [submission()] });
    renderPage();

    expect(await screen.findAllByText("Alice")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: "Alice" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete: Alice" })).toBeNull();
  });

  it("paints the server's 404 as a not-found page with a way out", async () => {
    installCatalogue(CATALOGUE, "en");
    fetchForm.mockResolvedValue({ ok: false, status: 404, message: "Form not found" });
    renderPage();

    expect(await screen.findByText("This form does not exist")).toBeTruthy();
    const back = screen.getByRole("link", { name: "Go to the desk" });
    expect(back.getAttribute("href")).toBe("/desk");
  });
});

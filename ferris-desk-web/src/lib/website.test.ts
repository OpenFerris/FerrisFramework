/**
 * The Web Form portal contract: defensive parsers, local-route rules and the
 * failed answers the page must translate into a message instead of a crash.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FieldState } from "@/types/bridge";
import type { Workspace } from "@/lib/modules";

vi.mock("./effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./effects")>();
  return { ...actual, apiGet: vi.fn(), apiRequest: vi.fn() };
});

import { apiGet, apiRequest } from "./effects";
import {
  canPreviewWebsite,
  deleteSubmission,
  fetchWebsiteForm,
  parseWebsiteForm,
  parseWebsiteRoutes,
  parseWebsiteSubmission,
  parseWebsiteSubmissions,
  previewWebsiteForm,
  siteRoute,
  submissionRoute,
  viewFieldChecked,
  viewFieldText,
  websiteTitleField,
  websiteTitleLabel,
} from "./website";

const get = vi.mocked(apiGet);
const request = vi.mocked(apiRequest);

function field(fieldname: string, text = "", checked = false): FieldState {
  return {
    fieldname,
    label: fieldname,
    fieldtype: "Data",
    options: null,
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
    value: { text, checked },
    error: null,
  } as FieldState;
}

function workspaces(): Workspace[] {
  return [
    {
      name: "website",
      label: "Website",
      module: "Website",
      icon: null,
      items: [
        {
          name: "Contact",
          label: "Contact",
          kind: "doctype",
          doctype: "Contact",
          icon: null,
          route: "/desk/Website/Contact",
          href: null,
          open_in_new_tab: false,
          children: [],
        },
      ],
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("parseWebsiteForm", () => {
  it("projects the resolved configuration and its flags", () => {
    const form = parseWebsiteForm({
      name: "Contact",
      route: "/contact",
      doctype: "Contact",
      published: true,
      fields_source: "declared",
      fields: [
        {
          fieldname: "full_name",
          label: "Full name",
          fieldtype: "Data",
          reqd: true,
          options: [],
          supported: true,
        },
        {
          fieldname: "attachment",
          label: "Attachment",
          fieldtype: "Attach",
          supported: false,
        },
      ],
      unsupported: ["attachment"],
      require_login: true,
      allow_guest: false,
      allow_multiple: true,
      allow_edit: true,
      show_list: true,
      success_url: "/thanks",
    });
    expect(form).not.toBeNull();
    expect(form?.doctype).toBe("Contact");
    expect(form?.fieldsSource).toBe("declared");
    expect(form?.fields[0]?.reqd).toBe(true);
    expect(form?.fields[1]?.supported).toBe(false);
    expect(form?.unsupported).toEqual(["attachment"]);
    expect(form?.showList).toBe(true);
    expect(form?.allowEdit).toBe(true);
    expect(form?.requireLogin).toBe(true);
  });

  it("defaults a field to supported and a missing form to null", () => {
    const form = parseWebsiteForm({
      name: "Contact",
      route: "/contact",
      doctype: "Contact",
      fields: [{ fieldname: "email", fieldtype: "Data" }],
    });
    expect(form?.fields[0]?.supported).toBe(true);
    expect(form?.fields[0]?.label).toBe("email");
    expect(form?.fieldsSource).toBe("metadata");
    expect(parseWebsiteForm(null)).toBeNull();
    expect(parseWebsiteForm({ name: "No target" })).toBeNull();
    expect(parseWebsiteForm([])).toBeNull();
  });

  it("names the title column from the first supported field", () => {
    const form = parseWebsiteForm({
      name: "Contact",
      doctype: "Contact",
      fields: [
        { fieldname: "attach", label: "Attach", fieldtype: "Attach", supported: false },
        { fieldname: "full_name", label: "Full name", fieldtype: "Data" },
      ],
    });
    expect(websiteTitleField(form)).toBe("full_name");
    expect(websiteTitleLabel(form)).toBe("Full name");
    expect(websiteTitleField(null)).toBe("name");
  });
});

describe("submissions", () => {
  it("drops nameless rows and normalises the stamped docstatus", () => {
    const rows = parseWebsiteSubmissions([
      { name: "A", owner: "alice", modified: "2026-01-01", docstatus: "1", workflow_state: "Approved" },
      { name: "B", docstatus: 2 },
      { name: "C", docstatus: 0 },
      { owner: "nobody" },
      null,
    ]);
    expect(rows.map((row) => row.name)).toEqual(["A", "B", "C"]);
    expect(rows[0]?.docstatus).toBe(1);
    expect(rows[0]?.workflowState).toBe("Approved");
    expect(rows[1]?.docstatus).toBe(2);
    expect(rows[2]?.docstatus).toBe(0);
    expect(parseWebsiteSubmissions({ name: "A" })).toEqual([]);
  });

  it("returns null for a body that is not a document", () => {
    expect(parseWebsiteSubmission("nope")).toBeNull();
    expect(parseWebsiteSubmission({ owner: "alice" })).toBeNull();
    expect(parseWebsiteSubmission({ name: "A", values: [] })?.name).toBe("A");
  });
});

describe("route inventory", () => {
  it("keeps the usable entries and the collisions", () => {
    const inventory = parseWebsiteRoutes({
      routes: [
        { route: "/about", source: "Web Page", title: "About", published: true },
        { route: "", source: "Web Page" },
        { route: "/contact", source: "Web Form", doctype: "Contact" },
      ],
      collisions: [{ route: "/about", sources: ["Web Form", "Web Page"] }],
      reserved: [{ route: "/desk", reason: "reserved" }],
    });
    expect(inventory?.routes.map((entry) => entry.route)).toEqual(["/about", "/contact"]);
    expect(inventory?.collisions[0]?.sources).toEqual(["Web Form", "Web Page"]);
    expect(inventory?.reserved[0]?.reason).toBe("reserved");
    expect(parseWebsiteRoutes(null)).toBeNull();
    expect(parseWebsiteRoutes("nope")).toBeNull();
  });
});

describe("local routes and permissions", () => {
  it("keeps only same-origin rooted paths in an href", () => {
    expect(siteRoute("/contact")).toBe("/contact");
    expect(siteRoute(" /contact ")).toBe("/contact");
    expect(siteRoute("contact")).toBeNull();
    expect(siteRoute("//evil.example")).toBeNull();
    expect(siteRoute("https://evil.example")).toBeNull();
    expect(siteRoute("/\\evil")).toBeNull();
    expect(siteRoute("")).toBeNull();
    expect(siteRoute(null)).toBeNull();
  });

  it("resolves the document route through the navigation, with a convention fallback", () => {
    expect(submissionRoute(workspaces(), "Contact", "A B")).toBe(
      "/desk/Website/Contact/A%20B",
    );
    expect(submissionRoute([], "Todo", "x")).toBe("/desk/Todo/Todo/x");
  });

  it("gates the preview on the administrator roles", () => {
    expect(canPreviewWebsite(["System Manager"])).toBe(true);
    expect(canPreviewWebsite(["Administrator"])).toBe(true);
    expect(canPreviewWebsite(["Desk User"])).toBe(false);
    expect(canPreviewWebsite([])).toBe(false);
  });

  it("reads field values from the form view", () => {
    const fields = [field("route", "/contact"), field("published", "", true)];
    expect(viewFieldText(fields, "route")).toBe("/contact");
    expect(viewFieldChecked(fields, "published")).toBe(true);
    expect(viewFieldText(fields, "missing")).toBe("");
    expect(viewFieldChecked(fields, "missing")).toBe(false);
  });
});

describe("calls", () => {
  it("encodes the form name and maps the server's error", async () => {
    get.mockResolvedValue({ ok: true, status: 404, body: { message: "Form not found" } });
    const result = await fetchWebsiteForm("A B");
    expect(get).toHaveBeenCalledWith("/api/website/forms/A%20B");
    expect(result).toEqual({ ok: false, message: "Form not found", status: 404 });
  });

  it("rejects an answer that is not a form", async () => {
    get.mockResolvedValue({ ok: true, status: 200, body: [] });
    const result = await fetchWebsiteForm("contact");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("The form answer is not a form.");
    }
  });

  it("keeps the preview behind the server's gate", async () => {
    get.mockResolvedValue({ ok: true, status: 403, body: { message: "Permission denied" } });
    const result = await previewWebsiteForm("contact");
    expect(get).toHaveBeenCalledWith("/api/website/forms/contact/preview");
    expect(result).toEqual({ ok: false, message: "Permission denied", status: 403 });
  });

  it("deletes through the encoded submission route", async () => {
    request.mockResolvedValue({ ok: true, status: 204, body: null });
    const result = await deleteSubmission("Contact form", "A B");
    expect(request).toHaveBeenCalledWith({
      method: "DELETE",
      path: "/api/website/forms/Contact%20form/submissions/A%20B",
      body: null,
    });
    expect(result).toEqual({ ok: true, value: null });
  });
});

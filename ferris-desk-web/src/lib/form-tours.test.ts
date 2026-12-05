import { describe, expect, it } from "vitest";

import type { FormView } from "@/types/bridge";

import {
  parseFormTours,
  routeMatches,
  tourApplies,
  tourTab,
  tourTarget,
  type FormTour,
} from "./form-tours";

function tour(overrides: Partial<FormTour> = {}): FormTour {
  return {
    name: "T-1",
    title: "Tour",
    referenceDoctype: "Task",
    enabled: true,
    route: "",
    referenceName: "",
    isStandard: false,
    saveOnCompletion: false,
    showFirstDocumentTour: false,
    includeNameField: false,
    steps: [],
    ...overrides,
  };
}

describe("form tour parsing", () => {
  it("keeps the step's next_condition so the tour can evaluate it", () => {
    const [parsed] = parseFormTours({
      tours: [
        {
          name: "T-1",
          title: "Check the status",
          reference_doctype: "Task",
          steps: [
            {
              fieldname: "status",
              title: "Status",
              next_condition: "doc.status == 'Open'",
            },
            { fieldname: "notes", title: "Notes" },
          ],
        },
      ],
    });
    expect(parsed?.steps[0]?.nextCondition).toBe("doc.status == 'Open'");
    expect(parsed?.steps[1]?.nextCondition).toBe("");
  });

  it("defaults a tour to enabled and parses the flags", () => {
    const [missing, explicit] = parseFormTours({
      tours: [
        {
          name: "T-1",
          title: "No flag",
          reference_doctype: "Task",
          steps: [],
        },
        {
          name: "T-2",
          title: "Explicit",
          reference_doctype: "Task",
          enabled: 0,
          route: "  /desk/Projects/Task/*  ",
          reference_name: "  TASK-1  ",
          is_standard: 1,
          show_first_document_tour: 1,
          steps: [
            {
              fieldname: "status",
              title: "Status",
              hide_buttons: 1,
            },
          ],
        },
      ],
    });
    expect(missing?.enabled).toBe(true);
    expect(missing?.route).toBe("");
    expect(missing?.referenceName).toBe("");
    expect(missing?.isStandard).toBe(false);
    expect(missing?.showFirstDocumentTour).toBe(false);
    expect(explicit?.enabled).toBe(false);
    expect(explicit?.route).toBe("/desk/Projects/Task/*");
    expect(explicit?.referenceName).toBe("TASK-1");
    expect(explicit?.isStandard).toBe(true);
    expect(explicit?.showFirstDocumentTour).toBe(true);
    expect(explicit?.steps[0]?.hideButtons).toBe(true);
  });

  it("drops a malformed step instead of failing the whole tour", () => {
    const tours = parseFormTours({
      tours: [
        {
          name: "T-1",
          title: "Tour",
          steps: [{ fieldname: "", title: "no target" }, { title: "no fieldname" }],
        },
      ],
    });
    expect(tours).toHaveLength(1);
    expect(tours[0]?.steps).toEqual([]);
  });
});

describe("form tour applicability", () => {
  it("treats an empty route as global and a trailing star as a prefix", () => {
    expect(routeMatches("", "/desk/Projects/Task/TASK-1")).toBe(true);
    expect(routeMatches("  ", "/desk/Projects/Task/TASK-1")).toBe(true);
    expect(routeMatches("/desk/Projects/Task/*", "/desk/Projects/Task/TASK-1")).toBe(true);
    expect(routeMatches("/desk/Projects/Task/*", "/desk/Projects/Task")).toBe(false);
    expect(routeMatches("/desk/Projects/Task/TASK-1", "/desk/Projects/Task/TASK-1")).toBe(true);
    expect(routeMatches("/desk/Projects/Task/TASK-1", "/desk/Projects/Task/TASK-2")).toBe(false);
  });

  it("honours enabled, route and the reference document", () => {
    const path = "/desk/Projects/Task/TASK-1";
    const view = { name: "TASK-1", isNew: false };

    expect(tourApplies(tour(), path, view)).toBe(true);
    expect(tourApplies(tour({ enabled: false }), path, view)).toBe(false);
    expect(tourApplies(tour({ route: "/desk/Projects/Task/*" }), path, view)).toBe(true);
    expect(tourApplies(tour({ route: "/desk/Projects/Note/*" }), path, view)).toBe(false);
    expect(tourApplies(tour({ referenceName: "TASK-1" }), path, view)).toBe(true);
    expect(tourApplies(tour({ referenceName: "TASK-2" }), path, view)).toBe(false);
    expect(
      tourApplies(tour({ referenceName: "TASK-1" }), path, { name: "TASK-1", isNew: true }),
    ).toBe(false);
  });
});

describe("form tour targets", () => {
  it("finds the tab that owns a field or a table", () => {
    const view = {
      fields: [{ fieldname: "status" }, { fieldname: "items" }],
      sections: [
        { tab: "details", items: [{ Field: 0 }] },
        { tab: "items", items: [{ Table: 1 }] },
      ],
    } as unknown as FormView;
    expect(tourTab(view, "status")).toBe("details");
    expect(tourTab(view, "items")).toBe("items");
    expect(tourTab(view, "missing")).toBeNull();
  });

  it("resolves no DOM target on the server", () => {
    expect(
      tourTarget({
        fieldname: "status",
        title: "Status",
        description: "",
        position: "bottom",
        nextCondition: "",
        isTableField: false,
        parentField: "",
        hideButtons: false,
      }),
    ).toBeNull();
  });
});

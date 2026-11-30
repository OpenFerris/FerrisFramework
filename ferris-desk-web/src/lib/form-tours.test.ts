import { describe, expect, it } from "vitest";

import { parseFormTours, tourTarget } from "./form-tours";

describe("form tour parsing", () => {
  it("keeps the step's next_condition so the tour can evaluate it", () => {
    const [tour] = parseFormTours({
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
    expect(tour?.steps[0]?.nextCondition).toBe("doc.status == 'Open'");
    expect(tour?.steps[1]?.nextCondition).toBe("");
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
      }),
    ).toBeNull();
  });
});

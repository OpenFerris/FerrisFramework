import { describe, expect, it } from "vitest";

import { pendingDocSettings, readDocSettings } from "./form-settings";

const EVERYTHING_EMPTY = {
  title_field: "",
  naming_series: "",
  description: "",
  sort_field: "",
  sort_order: "",
  search_fields: "",
  date_field: "",
  default_view: "list",
  kanban_group_field: "",
  kanban_card_fields: "",
  calendar_end_field: "",
  calendar_title_field: "",
  tree_parent_field: "",
  tree_label_field: "",
  tree_expanded_levels: "",
  gantt_start_field: "",
  gantt_end_field: "",
  gantt_dependency_field: "",
  gantt_progress_field: "",
};

describe("readDocSettings", () => {
  it("seeds from the effective metadata", () => {
    const settings = readDocSettings({
      title_field: "subject",
      naming_series: "TASK-.####",
      description: "Trabajo",
      sort_field: "modified",
      sort_order: "desc",
      search_fields: ["subject", "description"],
      date_field: "due_date",
      default_view: "kanban",
      kanban_group_field: "status",
      kanban_card_fields: ["subject", "owner"],
      tree_parent_field: "parent_task",
      tree_expanded_levels: 2,
    });
    expect(settings.title_field).toBe("subject");
    expect(settings.search_fields).toBe("subject, description");
    expect(settings.kanban_card_fields).toBe("subject, owner");
    expect(settings.default_view).toBe("kanban");
    expect(readDocSettings({ name: "Task" }).default_view).toBe("list");
    expect(settings.tree_expanded_levels).toBe("2");
    expect(settings.gantt_start_field).toBe("");
  });

  it("never throws on an absent or malformed payload", () => {
    expect(readDocSettings(null)).toEqual(EVERYTHING_EMPTY);
    expect(readDocSettings({ title_field: 42 })).toEqual({
      ...EVERYTHING_EMPTY,
      title_field: "42",
    });
    expect(readDocSettings({ search_fields: "subject" }).search_fields).toBe("");
  });
});

describe("pendingDocSettings", () => {
  it("writes nothing when the form is untouched", () => {
    const before = { ...EVERYTHING_EMPTY, title_field: "subject" };
    expect(pendingDocSettings(before, before)).toEqual([]);
  });

  it("writes a changed value and clears an emptied one", () => {
    const before = { ...EVERYTHING_EMPTY, title_field: "subject", date_field: "due" };
    const after = { ...before, title_field: "title", date_field: "" };
    expect(pendingDocSettings(before, after)).toEqual([
      { property: "title_field", value: "title", clear: false },
      { property: "date_field", value: "", clear: true },
    ]);
  });
});

import { describe, expect, it } from "vitest";

import { encodeNameList, parseNameList } from "./form-layout";
import { isOpaqueName, pickerLabel, readPickerHits } from "./form-picker";

describe("document picker decoding", () => {
  it("reads the legacy list envelope's data rows", () => {
    const hits = readPickerHits(
      {
        data: [
          { name: "U-1", full_name: "Ada Lovelace" },
          { name: "U-2", full_name: "Grace Hopper" },
        ],
        total: 2,
      },
      "full_name",
    );
    expect(hits).toEqual([
      { name: "U-1", label: "Ada Lovelace", suffix: true },
      { name: "U-2", label: "Grace Hopper", suffix: true },
    ]);
  });

  it("falls back to the shared label heuristic, full_name first", () => {
    expect(pickerLabel({ name: "U-1", full_name: "Ada", email: "a@b" })).toBe("Ada");
    expect(pickerLabel({ name: "T-1", subject: "Fix it" })).toBe("Fix it");
    expect(pickerLabel({ name: "T-1" })).toBe("T-1");
  });

  it("drops a row with no wire name", () => {
    expect(readPickerHits({ data: [{ full_name: "Ada" }] })).toEqual([]);
  });

  it("does not suffix an opaque id", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(isOpaqueName(id)).toBe(true);
    expect(isOpaqueName("TASK-1")).toBe(false);
    expect(readPickerHits({ data: [{ name: id, title: "Named" }] }, "title")).toEqual([
      { name: id, label: "Named", suffix: false },
    ]);
  });

  it("tolerates the configured display field being absent", () => {
    expect(
      readPickerHits({ data: [{ name: "T-1", title: "Fix it" }] }, "full_name"),
    ).toEqual([{ name: "T-1", label: "Fix it", suffix: true }]);
  });

  it("round-trips the wire names of a multi selection", () => {
    const hits = readPickerHits({
      data: [
        { name: "T-1", title: "Fix it" },
        { name: "T-2", title: "Ship it" },
      ],
    });
    const stored = encodeNameList(hits.map((hit) => hit.name));
    expect(stored).toBe('["T-1","T-2"]');
    expect(parseNameList(stored)).toEqual(["T-1", "T-2"]);
  });
});

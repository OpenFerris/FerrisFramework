import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./effects")>();
  return { ...actual, apiGet: vi.fn() };
});

import { apiGet } from "./effects";
import { encodeNameList, parseNameList } from "./form-layout";
import {
  isOpaqueName,
  pickerLabel,
  readPickerHits,
  searchDocuments,
} from "./form-picker";

const get = vi.mocked(apiGet);

beforeEach(() => {
  vi.clearAllMocks();
});

/** The query parameters of the one request `apiGet` received. */
function requested(path: string): URLSearchParams {
  return new URL(path, "http://desk.local").searchParams;
}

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

describe("document picker search", () => {
  it("sends the field's link_filters together with the search term", async () => {
    get.mockResolvedValue({
      ok: true,
      status: 200,
      body: { data: [{ name: "T-1", title: "Fix it" }] },
    });

    const result = await searchDocuments(
      "Task",
      "fix it",
      5,
      "title",
      '[["status","equals","Open"]]',
    );

    expect(result).toEqual({
      hits: [{ name: "T-1", label: "Fix it", suffix: true }],
      error: null,
    });
    expect(get).toHaveBeenCalledTimes(1);
    const query = requested(get.mock.calls[0]?.[0] ?? "");
    expect(query.get("search")).toBe("fix it");
    expect(query.get("link_filters")).toBe('[["status","equals","Open"]]');
    expect(query.get("limit")).toBe("5");
  });

  it("omits link_filters when the field declares none", async () => {
    get.mockResolvedValue({ ok: true, status: 200, body: { data: [] } });

    await searchDocuments("Task", "", 3, "title", null);

    const query = requested(get.mock.calls[0]?.[0] ?? "");
    expect(query.has("link_filters")).toBe(false);
    expect(query.has("search")).toBe(false);
    expect(query.get("limit")).toBe("3");
  });

  it("reports the server's message instead of pretending the DocType is empty", async () => {
    get.mockResolvedValue({
      ok: true,
      status: 400,
      body: {
        error: "validation",
        message: "link_filters field `missing` is not a stored field of `Task`",
      },
    });

    const result = await searchDocuments("Task", "", 5, "title", '[["missing","equals","x"]]');

    expect(result.hits).toEqual([]);
    expect(result.error).toContain("not a stored field");
  });

  it("surfaces a transport failure as an error, not an empty list", async () => {
    get.mockResolvedValue({ ok: false, code: "network", message: "offline" });

    const result = await searchDocuments("Task", "fix", 5, "title", null);

    expect(result.hits).toEqual([]);
    expect(result.error).toBe("offline");
  });
});

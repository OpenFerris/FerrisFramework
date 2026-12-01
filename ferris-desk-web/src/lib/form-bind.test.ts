import { splitProps } from "@/lib/solid-compat";
import { describe, expect, it } from "vitest";

describe("splitProps compatibility", () => {
  it("keeps a source getter live instead of snapshotting it", () => {
    let value = "a";
    const props = {
      get field() {
        return { value: { text: value } };
      },
      id: "x",
    };
    const [local, rest] = splitProps(props, ["field", "id"]);
    expect(local.field.value.text).toBe("a");
    expect(rest).toEqual({});
    value = "b";
    expect(local.field.value.text).toBe("b");
    expect(local.id).toBe("x");
  });

  it("returns the untouched rest bag", () => {
    const [local, rest] = splitProps({ a: 1, b: 2, c: 3 }, ["b"]);
    expect(local.b).toBe(2);
    expect(rest).toEqual({ a: 1, c: 3 });
  });
});

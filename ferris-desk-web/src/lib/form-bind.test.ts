import { createEffect, createRoot, createSignal, mergeProps } from "solid-js";
import { describe, expect, it } from "vitest";

describe("mergeProps getters", () => {
  it("keeps a spread getter live", async () => {
    const [field, setField] = createSignal({ value: { text: "a" } });
    const seen: string[] = [];
    let dispose = () => {};
    createRoot((root) => {
      dispose = root;
      const source = {
        get field() {
          return field();
        },
      };
      const props = mergeProps(source, { id: "x" });
      createEffect(() => {
        seen.push(props.field.value.text);
      });
    });
    await Promise.resolve();
    await Promise.resolve();
    setField({ value: { text: "b" } });
    await Promise.resolve();
    await Promise.resolve();
    dispose();
    expect(seen).toEqual(["a", "b"]);
  });
});

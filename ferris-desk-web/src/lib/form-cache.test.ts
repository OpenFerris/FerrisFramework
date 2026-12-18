import { beforeEach, describe, expect, it } from "vitest";

import type { FormView } from "@/types/bridge";
import {
  forgetForm,
  formCacheKey,
  invalidateFormCache,
  peekForm,
  rememberForm,
} from "./form-cache";

const view = { fields: [] } as unknown as FormView;

describe("form cache", () => {
  beforeEach(() => {
    invalidateFormCache();
  });

  it("separates a stored document from a new one", () => {
    expect(formCacheKey("Equipo", "EQ-1", false)).toBe("Equipo::EQ-1");
    expect(formCacheKey("Equipo", "", true)).toBe("Equipo::new");
  });

  it("paints the remembered form and forgets it by key", () => {
    const key = formCacheKey("Equipo", "EQ-1", false);
    rememberForm(key, {
      view,
      doc: { name: "EQ-1" },
      metaState: { name: "Equipo" },
      titleField: "name",
      activeTab: null,
    });
    expect(peekForm(key)?.doc).toEqual({ name: "EQ-1" });

    forgetForm(key);
    expect(peekForm(key)).toBeNull();
  });

  it("drops every document of a doctype, including its new form", () => {
    const stored = formCacheKey("Equipo", "EQ-1", false);
    const fresh = formCacheKey("Equipo", "", true);
    const other = formCacheKey("Equipos", "EQS-1", false);
    for (const key of [stored, fresh, other]) {
      rememberForm(key, {
        view,
        doc: null,
        metaState: null,
        titleField: null,
        activeTab: null,
      });
    }

    invalidateFormCache("Equipo");
    expect(peekForm(stored)).toBeNull();
    expect(peekForm(fresh)).toBeNull();
    expect(peekForm(other)).not.toBeNull();
  });
});

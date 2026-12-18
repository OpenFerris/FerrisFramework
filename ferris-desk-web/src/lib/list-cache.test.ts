import { beforeEach, describe, expect, it } from "vitest";

import type { ListView } from "@/types/bridge";
import { invalidateListCache, listCacheKey, peekList, rememberList } from "./list-cache";

const view = { rows: [], columns: [] } as unknown as ListView;

describe("list cache", () => {
  beforeEach(() => {
    invalidateListCache();
  });

  it("keys a route by its module, doctype and fixed filters", () => {
    expect(listCacheKey("solmec-app", "Equipo", [])).toBe("solmec-app::Equipo::");
    expect(
      listCacheKey("solmec-app", "Equipo", [
        { field: "team", op: "equals", value: "A" },
      ]),
    ).toBe("solmec-app::Equipo::team:equals:A");
  });

  it("paints the remembered projection and drops it by doctype", () => {
    const key = listCacheKey("solmec-app", "Equipo", []);
    rememberList(key, { view, metaRaw: { name: "Equipo" }, single: false });
    expect(peekList(key)?.view).toBe(view);
    expect(peekList(key)?.metaRaw).toEqual({ name: "Equipo" });

    invalidateListCache("Equipo");
    expect(peekList(key)).toBeNull();
  });

  it("never matches a doctype that is only a prefix of another", () => {
    const equipo = listCacheKey("m", "Equipo", []);
    const equipos = listCacheKey("m", "Equipos", []);
    rememberList(equipo, { view, metaRaw: null, single: false });
    rememberList(equipos, { view, metaRaw: null, single: false });

    invalidateListCache("Equipo");
    expect(peekList(equipo)).toBeNull();
    expect(peekList(equipos)).not.toBeNull();
  });
});

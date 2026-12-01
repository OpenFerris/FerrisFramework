import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invalidateLocalePolicy, loadLocalePolicy, parseLocalePolicy } from "./locale";

function stubPolicy(body: unknown, status = 200): { calls: string[] } {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify(body), { status });
  });
  return { calls };
}

beforeEach(() => {
  invalidateLocalePolicy();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invalidateLocalePolicy();
});

describe("loadLocalePolicy", () => {
  it("coalesces the session and catalogue readers into one request", async () => {
    const stub = stubPolicy({ default: "en", supported: ["en", "es"] });
    const [first, second] = await Promise.all([loadLocalePolicy(), loadLocalePolicy()]);

    expect(stub.calls).toEqual(["/api/i18n"]);
    expect(first).toEqual({ default: "en", supported: ["en", "es"] });
    expect(second).toEqual(first);
  });

  it("reuses the answer within the TTL and re-reads after it", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const stub = stubPolicy({ default: "en", supported: ["en"] });

    await loadLocalePolicy();
    expect(stub.calls).toHaveLength(1);

    now.mockReturnValue(1_000 + 1_000);
    await loadLocalePolicy();
    expect(stub.calls).toHaveLength(1);

    now.mockReturnValue(1_000 + 31_000);
    await loadLocalePolicy();
    expect(stub.calls).toHaveLength(2);
  });

  it("drops a failed read so a retry reaches the server", async () => {
    const stub = stubPolicy({ error: "boom" }, 500);

    expect(await loadLocalePolicy()).toBeNull();
    expect(await loadLocalePolicy()).toBeNull();
    expect(stub.calls).toHaveLength(2);
  });

  it("re-reads on explicit invalidation", async () => {
    const stub = stubPolicy({ default: "en", supported: ["en"] });

    await loadLocalePolicy();
    invalidateLocalePolicy();
    await loadLocalePolicy();
    expect(stub.calls).toHaveLength(2);
  });
});

describe("parseLocalePolicy", () => {
  it("keeps non-empty supported tags", () => {
    expect(
      parseLocalePolicy({ default: "en", supported: ["en", "", "es", 4] }),
    ).toEqual({ default: "en", supported: ["en", "es"] });
  });

  it("rejects another shape", () => {
    expect(parseLocalePolicy(null)).toBeNull();
    expect(parseLocalePolicy({ default: 1, supported: [] })).toBeNull();
    expect(parseLocalePolicy({ default: "en", supported: "en" })).toBeNull();
  });
});

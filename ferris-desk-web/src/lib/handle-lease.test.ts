import { describe, expect, it } from "vitest";

import { createHandleLease } from "./handle-lease";

/** Records every close so the tests can assert exactly-once release. */
function recordingLease() {
  const closed: Array<[string, number]> = [];
  const lease = createHandleLease<string>((module, handle) => {
    closed.push([module, handle]);
  });
  return { lease, closed };
}

describe("handle lease", () => {
  it("adopts a fresh handle and exposes it as the current one", () => {
    const { lease } = recordingLease();

    expect(lease.current()).toBeNull();
    expect(lease.adopt("form", 1, false)).toBe(true);
    expect(lease.current()).toBe(1);
  });

  it("closes a stale generation's own handle without adopting it", () => {
    const { lease, closed } = recordingLease();

    expect(lease.adopt("form", 1, true)).toBe(false);
    expect(lease.current()).toBeNull();
    expect(closed).toEqual([["form", 1]]);
  });

  it("never closes the newer generation's slot from a stale load", () => {
    const { lease, closed } = recordingLease();

    lease.adopt("list", 2, false);
    // Generation A (handle 1) lost the race after B (handle 2) was adopted.
    lease.adopt("list", 1, true);

    expect(closed).toEqual([["list", 1]]);
    expect(lease.current()).toBe(2);
  });

  it("releases a handle exactly once, even from cleanup after close", () => {
    const { lease, closed } = recordingLease();

    lease.adopt("form", 7, false);
    lease.release("form", 7);
    lease.release("form", 7);
    lease.releaseCurrent();
    lease.releaseCurrent();

    expect(closed).toEqual([["form", 7]]);
    expect(lease.current()).toBeNull();
  });

  it("does not confuse distinct handles when releasing an older one", () => {
    const { lease, closed } = recordingLease();

    lease.adopt("form", 3, false);
    lease.release("form", 3);
    lease.adopt("form", 4, false);
    lease.release("form", 3);

    expect(closed).toEqual([["form", 3]]);
    expect(lease.current()).toBe(4);
  });

  it("closes the stored module when the slot is released", () => {
    const { lease, closed } = recordingLease();

    lease.adopt("form", 11, false);
    lease.adopt("list", 12, false);
    lease.releaseCurrent();

    expect(closed).toEqual([
      ["form", 11],
      ["list", 12],
    ]);
    expect(lease.current()).toBeNull();
  });
});

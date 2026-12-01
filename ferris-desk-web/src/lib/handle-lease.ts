/**
 * The one wasm handle a page owns at a time.
 *
 * `form_open`/`list_open` create a `u32` handle and `form_close`/`list_close`
 * release it. A route change can start a new `load()` while the previous one is
 * still awaiting effects, so the page needs two guarantees that a bare
 * `let handle: number | null` does not give:
 *
 * - a handle is released exactly once (`wasm-bindgen` never reuses a number:
 *   the Rust side hands them out from a monotonic counter);
 * - a stale generation releases *its own* freshly opened handle and never the
 *   slot a newer generation already adopted, which would otherwise leak the
 *   newer form and cut the page off from its live state.
 *
 * The module is DOM-free so the two rules are testable without mounting the
 * component, and it returns `null` instead of closing on a stale generation so
 * the caller can stop before dispatching anything else.
 */

/** Closes one handle in the wasm module; the Rust side is idempotent. */
export type HandleRelease<M> = (module: M, handle: number) => void;

export interface HandleLease<M> {
  /** The handle the page owns right now, or `null` between loads. */
  current(): number | null;
  /**
   * Take ownership of a freshly opened handle.
   *
   * `stale` is the load generation's own check: when it is true the handle is
   * released and `false` is returned, so the caller returns without painting or
   * dispatching. The slot (a newer generation's handle) is never touched.
   */
  adopt(module: M, opened: number, stale: boolean): boolean;
  /** Release one handle, at most once. */
  release(module: M, target: number): void;
  /** Release whatever the slot holds (`onCleanup`, the start of a new load). */
  releaseCurrent(): void;
}

export function createHandleLease<M>(close: HandleRelease<M>): HandleLease<M> {
  let owned: { module: M; handle: number } | null = null;
  /** Handles already closed; wasm handles are monotonic, so a number is unique. */
  const released = new Set<number>();

  const release = (module: M, target: number): void => {
    if (!released.has(target)) {
      released.add(target);
      close(module, target);
    }
    if (owned !== null && owned.handle === target) {
      owned = null;
    }
  };

  return {
    current: () => (owned === null ? null : owned.handle),
    adopt(module, opened, stale) {
      if (stale) {
        // This generation lost the race: close the state it created, but leave
        // the slot alone — it already belongs to the newer load.
        release(module, opened);
        return false;
      }
      if (owned !== null && owned.handle !== opened) {
        // Every load releases before opening, so a different live handle here is
        // a bug. Close it instead of leaking it and adopt the new one.
        release(owned.module, owned.handle);
      }
      owned = { module, handle: opened };
      return true;
    },
    release,
    releaseCurrent() {
      if (owned === null) {
        return;
      }
      release(owned.module, owned.handle);
    },
  };
}

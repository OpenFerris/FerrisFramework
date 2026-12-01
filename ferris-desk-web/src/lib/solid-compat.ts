/**
 * The two Solid 1.x prop helpers that Solid 2 renamed.
 *
 * `splitProps` was removed in favour of `omit`, which only returns the rest.
 * The Desk's components need both halves (a typed `local` with live getters
 * and the `rest` bag handed to a primitive), so this keeps the 1.x shape: both
 * bags are built with getters over the original props, so they stay reactive
 * and none of the call sites loses tracking.
 *
 * `mergeProps` became `merge`; the alias exists only so the migration did not
 * rewrite every call site, and both carry the Solid 2 behaviour where
 * `undefined` is a real value.
 */
import { merge, untrack } from "solid-js";

export function splitProps<
  T extends object,
  K extends readonly (keyof T)[],
>(props: T, keys: K): [Pick<T, K[number]>, Omit<T, K[number]>] {
  const local = {} as Pick<T, K[number]>;
  const rest = {} as Omit<T, K[number]>;
  for (const key of Object.keys(props) as Array<keyof T>) {
    const target = keys.includes(key as K[number]) ? local : rest;
    Object.defineProperty(target, key, {
      get: () => props[key],
      enumerable: true,
      configurable: true,
    });
  }
  return [local, rest];
}

export const mergeProps = merge;

/**
 * The 1.x `on()` dependency helper, kept for the effect call sites.
 *
 * Solid 2 removed `on` because split effects make the compute phase explicit.
 * The Desk still uses it in a handful of "run this when these values change"
 * effects; this wrapper tracks `dep` and runs `handler` untracked, preserving
 * the old `{ defer: true }` option. New code should prefer the split
 * `createEffect(compute, apply)` form.
 */
export function on<T>(
  dep: () => T,
  handler: (value: T, prev: T | undefined) => void,
  options?: { defer?: boolean },
): () => void {
  let prev: T | undefined;
  let first = true;
  return () => {
    const value = dep();
    const skip = first && options?.defer === true;
    first = false;
    if (!skip) {
      untrack(() => handler(value, prev));
    }
    prev = value;
  };
}

/**
 * The result phase of an action dialog.
 *
 * `ActionOutcome.message` is the normalized sentence the server or the runner
 * produced; `data` is whatever the method returned. A flat object is painted as
 * a key/value table so a small report stays readable, while an array, a scalar
 * or a nested document falls back to formatted JSON. The dialog never
 * interprets the payload: it is data, not a second schema.
 */

import { For, Show } from "solid-js";

export interface ActionResultProps {
  /** The action's label, used as the accessible name of the data region. */
  label: string;
  /** The normalized outcome message. */
  message: string;
  /** The method's return value, when it has one. */
  data: unknown;
}

export function ActionResult(props: ActionResultProps) {
  const entries = (): Array<[string, string]> => resultEntries(props.data);

  return (
    <div class="flex min-w-0 flex-col gap-3">
      <p class="min-w-0 break-words text-sm">{props.message}</p>

      <Show when={hasResultData(props.data)}>
        <Show
          when={entries().length > 0}
          fallback={
            <pre
              tabindex="0"
              aria-label={props.label}
              class="max-h-64 overflow-auto rounded-lg border border-border bg-muted/30 p-3 text-xs whitespace-pre-wrap"
            >
              {resultJson(props.data)}
            </pre>
          }
        >
          <div
            tabindex="0"
            class="max-h-64 overflow-auto rounded-lg border border-border"
          >
            <table class="w-full text-left text-xs" aria-label={props.label}>
              <tbody>
                <For each={entries()}>
                  {([key, value]) => (
                    <tr class="border-b border-border last:border-0">
                      <th
                        scope="row"
                        class="w-1/3 px-3 py-2 align-top font-medium text-muted-foreground"
                      >
                        {key}
                      </th>
                      <td class="px-3 py-2 align-top break-words whitespace-pre-wrap">
                        {value}
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/** `null` and `undefined` mean "no data", not a row to paint. */
export function hasResultData(data: unknown): boolean {
  return data !== undefined && data !== null;
}

/**
 * A flat object becomes key/value rows. Every other payload (an array, a
 * scalar or a deep document) keeps its JSON form, which is the readable shape
 * for something the dialog has no columns for.
 */
export function resultEntries(data: unknown): Array<[string, string]> {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return [];
  }
  return Object.entries(data).map(([key, value]) => [key, resultValue(value)]);
}

/** One cell: scalars as text, anything else as compact JSON. */
function resultValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

/** Pretty JSON for the fallback block. */
export function resultJson(data: unknown): string {
  const text = JSON.stringify(data, null, 2);
  return text === undefined ? String(data) : text;
}

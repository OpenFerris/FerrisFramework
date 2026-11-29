/**
 * The list executor.
 *
 * Dispatch one list command and run its effects with the envelope's
 * generation; every nested dispatch goes through here too, so a reload keeps
 * claiming fresh generations.
 *
 *   request  (intent = list_page)         -> Loaded / Failed with `generation`
 *   request  (intent = write, in a list)  -> BulkProgressed … BulkFinished
 *   persist / forget                      -> localStorage
 *   navigate                              -> the router
 *   notify                                -> toast, translated by the caller
 *   report                                -> the client log
 *   reload                                -> hooks.reload()
 *
 * The generation is echoed from the envelope that produced the effects, not
 * re-read from the view: that is the token the reducer claimed when it issued
 * the request, and a slow page must be dropped rather than overwrite a newer
 * one.
 */

import type { ApiRequest } from "@bindings/ApiRequest";
import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { dispatchList } from "../wasm";
import type { ListArtifact } from "../wasm";
import type { ListCommand, ListEnvelope } from "../../types/bridge";
import type { ListHooks } from "./hooks";
import { report, safeDispatch } from "./hooks";
import { removePersisted, writePersisted } from "./persist";
import { apiRequest, errorText, isSuccess } from "./transport";

/**
 * Dispatch one list command and run its effects with the envelope's
 * generation. Every nested dispatch goes through here too, so a reload keeps
 * claiming fresh generations.
 */
export async function listCommand(
  module: ListArtifact,
  handle: number,
  command: ListCommand,
  hooks: ListHooks,
): Promise<void> {
  const envelope = safeDispatch(() => dispatchList(module, handle, command), hooks);
  if (envelope === null) {
    return;
  }
  if (!envelope.ok) {
    hooks.notify("error", `Desk command failed (${envelope.error.code}): ${envelope.error.message}`);
    return;
  }
  hooks.onEnvelope(envelope.value);
  await runListEffects(module, handle, envelope.value.effects, envelope.value.generation, hooks);
}

export async function runListEffects(
  module: ListArtifact,
  handle: number,
  effects: ListEnvelope["effects"],
  generation: number,
  hooks: ListHooks,
): Promise<void> {
  let index = 0;
  while (index < effects.length) {
    const effect = effects[index];
    index += 1;
    if (effect === undefined) {
      break;
    }

    switch (effect.type) {
      case "request": {
        if (effect.intent.kind === "list_page") {
          await answerListPage(module, handle, effect.request, effect.intent.reset, generation, hooks);
          continue;
        }
        if (effect.intent.kind === "write") {
          // `ConfirmBulk` answers with one `DELETE` per selected document, in
          // sorted order. They are consecutive by construction; gather them so
          // the loop can report progress once per document and close the batch
          // with `BulkFinished`.
          const batch: ApiRequest[] = [effect.request];
          while (index < effects.length) {
            const next = effects[index];
            if (next?.type === "request" && next.intent.kind === "write") {
              batch.push(next.request);
              index += 1;
            } else {
              break;
            }
          }
          await runBulkDelete(module, handle, batch, hooks);
          continue;
        }
        report("warning", `Unhandled list request intent: ${effect.intent.kind}`);
        break;
      }
      case "persist":
        writePersisted(effect.key, effect.value);
        break;
      case "forget":
        removePersisted(effect.key);
        break;
      case "navigate":
        hooks.navigate(effect.to, effect.replace);
        break;
      case "notify":
        hooks.notify(effect.level, hooks.translate(effect.message));
        break;
      case "report":
        report(effect.level, effect.message);
        break;
      case "reload":
        await hooks.reload();
        break;
    }
  }
}

async function answerListPage(
  module: ListArtifact,
  handle: number,
  request: ApiRequest,
  reset: boolean,
  generation: number,
  hooks: ListHooks,
): Promise<void> {
  const outcome = await apiRequest(request);
  if (isSuccess(outcome) && isListBody(outcome.body)) {
    await listCommand(
      module,
      handle,
      { Loaded: { rows: outcome.body.data, total: outcome.body.total, reset, generation } },
      hooks,
    );
    return;
  }
  await listCommand(
    module,
    handle,
    { Failed: { message: errorText(outcome, "Could not load the list"), generation } },
    hooks,
  );
}

interface ListBody {
  data: JsonValue[];
  total: number;
}

function isListBody(body: unknown): body is ListBody {
  if (body === null || typeof body !== "object") {
    return false;
  }
  const candidate = body as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

/**
 * Run one bulk-delete batch.
 *
 * The core's contract: report each answer with `BulkProgressed { done }`, then
 * close the loop with `BulkFinished { failed }`. `BulkFailed` is reserved for
 * "there was no runtime to delete against", which cannot happen in a browser
 * where this code is running at all.
 */
async function runBulkDelete(
  module: ListArtifact,
  handle: number,
  requests: ApiRequest[],
  hooks: ListHooks,
): Promise<void> {
  const failed: [string, string][] = [];
  let done = 0;
  for (const request of requests) {
    const outcome = await apiRequest(request);
    done += 1;
    if (!isSuccess(outcome)) {
      failed.push([documentName(request.path), errorText(outcome, "Could not delete")]);
    }
    await listCommand(module, handle, { BulkProgressed: { done } }, hooks);
  }
  await listCommand(module, handle, { BulkFinished: { failed } }, hooks);
}

function documentName(path: string): string {
  const clean = path.split("?")[0] ?? "";
  const segments = clean.split("/");
  const last = segments[segments.length - 1] ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

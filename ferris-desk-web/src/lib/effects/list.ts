/**
 * The list executor.
 *
 * Dispatch one list command and run its effects with the envelope's
 * generation; every nested dispatch goes through here too, so a reload keeps
 * claiming fresh generations.
 *
 *   request  (intent = list_page)         -> Loaded / Failed with `generation`
 *   request  (intent = bulk_delete)       -> BulkProgressed … BulkFinished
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
          // No list command writes directly any more: the bulk delete is one
          // `bulk_delete` request. Keep the log honest if an older core sends
          // one, instead of silently dropping it.
          report("warning", "A direct list write has no executor; use bulk_delete");
          break;
        }
        if (effect.intent.kind === "bulk_delete") {
          await answerBulkDelete(
            module,
            handle,
            effect.request,
            effect.intent.names,
            hooks,
          );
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
 * Run the one bulk-delete request and feed its per-document result back.
 *
 * The server answers `{ deleted: [...], errors: [{ name, error }] }` or a
 * non-2xx body. Either way the batch closes: every name the server did not
 * delete stays selected through `BulkFinished`, so a retry targets exactly the
 * documents that remain.
 */
async function answerBulkDelete(
  module: ListArtifact,
  handle: number,
  request: ApiRequest,
  names: string[],
  hooks: ListHooks,
): Promise<void> {
  const total = names.length;
  const outcome = await apiRequest(request);
  if (!isSuccess(outcome)) {
    const reason = errorText(outcome, "Could not delete");
    await listCommand(module, handle, { BulkProgressed: { done: total } }, hooks);
    await listCommand(
      module,
      handle,
      { BulkFinished: { failed: names.map((name) => [name, reason]) } },
      hooks,
    );
    return;
  }
  const failed: [string, string][] = [];
  const body = outcome.body;
  if (body !== null && typeof body === "object" && Array.isArray((body as { errors?: unknown }).errors)) {
    for (const entry of (body as { errors: unknown[] }).errors) {
      if (entry === null || typeof entry !== "object") {
        continue;
      }
      const name = (entry as { name?: unknown }).name;
      const reason = (entry as { error?: unknown }).error;
      if (typeof name === "string" && name !== "") {
        failed.push([name, typeof reason === "string" ? reason : "Could not delete"]);
      }
    }
  } else {
    // A 2xx without the documented report is a contract failure: keeping every
    // name selected is safer than claiming a deletion the server did not show.
    const reason = "The server returned an unexpected delete report";
    for (const name of names) {
      failed.push([name, reason]);
    }
  }
  await listCommand(module, handle, { BulkProgressed: { done: total } }, hooks);
  await listCommand(module, handle, { BulkFinished: { failed } }, hooks);
}

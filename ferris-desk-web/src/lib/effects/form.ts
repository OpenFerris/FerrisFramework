/**
 * The form executor.
 *
 * Dispatch one command, project the new view, then perform its effects one by
 * one, feeding each result back as the command the reducer expects:
 *
 *   request  (intent = write)             -> WriteSucceeded / WriteFailed
 *   request  (intent = load_document)     -> Loaded
 *   request  (intent = load_single)       -> Loaded
 *   request  (intent = load_meta)         -> MetaLoaded / LoadFailed
 *   persist / forget                      -> localStorage
 *   navigate                              -> the router
 *   notify                                -> toast, translated by the caller
 *   report                                -> the client log
 *   reload                                -> hooks.reload()
 *   neighbours / engagement               -> GET /neighbors and POST /engagement
 *                                           -> NeighboursLoaded / EngagementLoaded
 *
 * The form reducer never asks for a load: `form_open` receives the metadata
 * and document already fetched by the page. A `Loaded` branch still exists
 * because `Effect::Reload` (a restore) needs it, and the core is free to add
 * load intents later.
 */

import type { ApiRequest } from "@bindings/ApiRequest";
import type { Intent } from "@bindings/Intent";
import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { parseNeighbors, readEngagementPage } from "../form-projection";
import { dispatchForm } from "../wasm";
import type { FormArtifact } from "../wasm";
import type { FormCommand, FormEnvelope } from "../../types/bridge";
import type { FormHooks } from "./hooks";
import { report, safeDispatch } from "./hooks";
import { removePersisted, writePersisted } from "./persist";
import { apiGet, apiRequest, errorText, isSuccess } from "./transport";

/** Dispatch one command, project the new view, then perform its effects. */
export async function formCommand(
  module: FormArtifact,
  handle: number,
  command: FormCommand,
  hooks: FormHooks,
): Promise<void> {
  const envelope = safeDispatch(() => dispatchForm(module, handle, command), hooks);
  if (envelope === null) {
    return;
  }
  if (!envelope.ok) {
    hooks.notify("error", `Desk command failed (${envelope.error.code}): ${envelope.error.message}`);
    return;
  }
  hooks.onEnvelope(envelope.value);
  // The view is already applied: a listener sees the committed form. Dispatch
  // before the effects so a handler's own `set_value` is the next command, not
  // a write inside this one (the registry skips a handler that is still
  // running, which is what breaks a feedback loop).
  const events = envelope.value.events ?? [];
  if (events.length > 0) {
    await hooks.onEvents?.(events, envelope.value.view);
  }
  await runFormEffects(module, handle, envelope.value.effects, hooks);
}

export async function runFormEffects(
  module: FormArtifact,
  handle: number,
  effects: FormEnvelope["effects"],
  hooks: FormHooks,
): Promise<void> {
  for (const effect of effects) {
    switch (effect.type) {
      case "request":
        await answerFormRequest(module, handle, effect.request, effect.intent, hooks);
        break;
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
      case "neighbours":
        await answerNeighbours(module, handle, effect.doctype, effect.name, hooks);
        break;
      case "engagement":
        await answerEngagement(module, handle, effect.doctype, effect.name, hooks);
        break;
    }
  }
}

/**
 * `Effect::Neighbours`: one read for a stored, non-Single document, fed back as
 * `NeighboursLoaded`. The core asks for both facets right after a load and
 * again after a save that changed the document's name.
 */
async function answerNeighbours(
  module: FormArtifact,
  handle: number,
  doctype: string,
  name: string,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiGet(
    `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}/neighbors`,
  );
  if (!isSuccess(outcome)) {
    // Navigation is a convenience: a failed read leaves the arrows out and
    // must not turn a successful load into an error banner.
    report("warning", `Could not load the neighbours: ${errorText(outcome)}`);
    return;
  }
  const pair = parseNeighbors(outcome.body);
  await formCommand(
    module,
    handle,
    { NeighboursLoaded: { prev: pair.prev, next: pair.next } },
    hooks,
  );
}

/** `Effect::Engagement`: the open document's like state and count. */
async function answerEngagement(
  module: FormArtifact,
  handle: number,
  doctype: string,
  name: string,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/engagement/${encodeURIComponent(doctype)}`,
    body: { names: [name] },
  });
  if (!isSuccess(outcome)) {
    report("warning", `Could not load the engagement: ${errorText(outcome)}`);
    return;
  }
  const state = readEngagementPage(outcome.body, name);
  await formCommand(
    module,
    handle,
    { EngagementLoaded: { liked: state.liked, like_count: state.likeCount } },
    hooks,
  );
}

async function answerFormRequest(
  module: FormArtifact,
  handle: number,
  request: ApiRequest,
  intent: Intent,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiRequest(request);

  if (intent.kind === "write") {
    const ok = isSuccess(outcome);
    const message = ok ? undefined : errorText(outcome);
    // A successful create moves the route; run the observer before the
    // command's effects, so `after_save` still sees the opening that saved and
    // its handlers are not disposed by the next form's load.
    await hooks.onWrite?.({
      verb: intent.verb,
      ok,
      doc: ok ? (outcome.body as JsonValue) : null,
      message,
    });
    // A 409 on a request that carried `expected_version` means the document
    // moved under the form. The reducer turns that into the conflict message
    // plus a reload, so the next save cannot overwrite the newer edit.
    const conflict =
      outcome.ok &&
      outcome.status === 409 &&
      request.path.includes("expected_version=");
    const command: FormCommand = ok
      ? { WriteSucceeded: { verb: intent.verb, doc: outcome.body as JsonValue } }
      : { WriteFailed: { verb: intent.verb, message: message ?? "", conflict } };
    await formCommand(module, handle, command, hooks);
    return;
  }

  if (intent.kind === "load_meta") {
    const command: FormCommand = isSuccess(outcome)
      ? { MetaLoaded: { meta: outcome.body } }
      : { LoadFailed: { message: errorText(outcome, `Could not load ${intent.doctype}`) } };
    await formCommand(module, handle, command, hooks);
    return;
  }

  if (intent.kind === "load_document" || intent.kind === "load_single") {
    if (!isSuccess(outcome)) {
      await formCommand(
        module,
        handle,
        { LoadFailed: { message: errorText(outcome, "Could not load the document") } },
        hooks,
      );
      return;
    }
    const meta = hooks.meta?.();
    if (meta === undefined || meta === null) {
      hooks.notify(
        "error",
        "The form asked for a reload before its metadata was available.",
      );
      return;
    }
    await formCommand(
      module,
      handle,
      { Loaded: { meta, doc: outcome.body as JsonValue, is_new: hooks.isNew?.() ?? false } },
      hooks,
    );
    return;
  }

  // The two read-only facets are dedicated effects (`neighbours` and
  // `engagement`), handled above, because their answers are not documents.
  // `method` has no form command; logging keeps the gap visible.
  report("warning", `Unhandled form request intent: ${intent.kind}`);
}

/**
 * The effect executor: the only entry point that performs network I/O.
 *
 * The core decides; this adapter stores. Every reducer returns an ordered list
 * of `Effect`s, and the executor performs them one by one, feeding each result
 * back as the command the reducer expects. The implementation lives in
 * `./effects/`, split by concern; this module is the facade every consumer
 * imports, so the public surface stays exactly one path:
 *
 *   ./effects/transport  fetch, timeouts, CSRF, 401 and `FetchOutcome`
 *   ./effects/persist    `persist`/`forget` and the view-state keys
 *   ./effects/toast      `Effect::Notify` -> the Solid UI toaster
 *   ./effects/hooks      the hooks and guards both executors share
 *   ./effects/form       the form reducer's effects (`form.ts`)
 *   ./effects/list       the list reducer's effects, with its `generation`
 *
 * Two rules keep it honest:
 *
 * 1. The form reducer never asks for a load: `form_open` receives the metadata
 *    and document already fetched by the page. A `Loaded` branch still exists
 *    because `Effect::Reload` (a restore) needs it, and the core is free to add
 *    load intents later.
 * 2. The list's generation is echoed from the envelope that produced the
 *    effects, not re-read from the view: that is the token the reducer claimed
 *    when it issued the request, and a slow page must be dropped rather than
 *    overwrite a newer one.
 */

export {
  apiGet,
  apiRequest,
  bootstrapSession,
  errorText,
  isSuccess,
  rawRequest,
  setUnauthorizedHandler,
} from "./effects/transport";
export type {
  FetchOutcome,
  FetchSuccess,
  UnauthorizedHandler,
} from "./effects/transport";

export {
  readPersisted,
  removePersisted,
  setPersistObserver,
  viewKey,
  writePersisted,
} from "./effects/persist";
export type { PersistObserver } from "./effects/persist";

export { pushToast } from "./effects/toast";

export type { DeskHooks, FormHooks, ListHooks } from "./effects/hooks";

export { formCommand, runFormEffects } from "./effects/form";

export { listCommand, runListEffects } from "./effects/list";

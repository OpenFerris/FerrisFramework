/**
 * The hooks a reducer effect runs against, plus the two guards shared by the
 * form and list executors.
 *
 * The core never performs I/O; it hands back effects and this layer answers
 * them. Everything the effect cannot own — translation, navigation, the
 * view's reload and the metadata it already fetched — arrives through here.
 */

import type { FormEvent } from "@bindings/FormEvent";
import type { Level } from "@bindings/Level";
import type { MessageKey } from "@bindings/MessageKey";
import type { WriteVerb } from "@bindings/WriteVerb";
import type { JsonValue } from "@bindings/serde_json/JsonValue";

import type {
  Envelope,
  FormEnvelope,
  FormView,
  ListEnvelope,
} from "../../types/bridge";

export interface DeskHooks {
  /** MessageKey -> prose. The core never returns translated text. */
  translate: (message: MessageKey) => string;
  navigate: (to: string, replace: boolean) => void;
  notify: (level: Level, text: string) => void;
  /** Re-read whatever the open view shows; `Effect::Reload` calls it. */
  reload: () => void | Promise<void>;
  /** Metadata already fetched by the page, for `Loaded` after a reload. */
  meta?: () => unknown;
  isNew?: () => boolean;
}

/** The answer to one write the form started, after the reducer folded it in. */
export interface FormWriteResult {
  verb: WriteVerb;
  ok: boolean;
  /** The stored document the server answered, or `null` on failure. */
  doc: JsonValue | null;
  /** The server error, when `ok` is false. */
  message?: string;
}

export interface FormHooks extends DeskHooks {
  onEnvelope: (envelope: FormEnvelope) => void;
  /** Observe every write answer (the Client Script `after_save` hook). */
  onWrite?: (result: FormWriteResult) => void | Promise<void>;
  /**
   * Deliver the facts the reducer observed in one pass (Client Script field and
   * row events). Called after `onEnvelope` applied the view and before the
   * effects run, so a listener sees the committed form and any write it makes
   * is a new command.
   */
  onEvents?: (events: FormEvent[], view: FormView) => void | Promise<void>;
}

export interface ListHooks extends DeskHooks {
  onEnvelope: (envelope: ListEnvelope) => void;
}

/** A dispatch that throws must not escape the effect loop unannounced. */
export function safeDispatch<T>(
  run: () => Envelope<T>,
  hooks: DeskHooks,
): Envelope<T> | null {
  try {
    return run();
  } catch (failure) {
    hooks.notify("error", failure instanceof Error ? failure.message : String(failure));
    return null;
  }
}

/** The client log: a `report` effect, never a user-facing message. */
export function report(level: Level, message: string): void {
  if (level === "error") {
    console.error("[desk]", message);
  } else if (level === "warning") {
    console.warn("[desk]", message);
  } else {
    console.info("[desk]", message);
  }
}

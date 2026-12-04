/**
 * The props every field control shares.
 *
 * The controls are deliberately value-in / event-out: the page owns the core
 * handle, the `FormView` and the command dispatch, and a widget never keeps a
 * second copy of the document. A widget that needs local state (the signature
 * canvas, the datetime input's native spelling, the attachment uploader) keeps
 * only a *view* of the value and mirrors it back through `onText`/`onCheck`.
 */

import type { FieldState, JsonValue, Level } from "@/types/bridge";

/** What an action-bearing widget needs to act on the whole document. */
export interface FormContext {
  doctype: string;
  name: string;
  isNew: boolean;
  doc: JsonValue;
  /** Live text of another field (a `Dynamic Link`'s target). */
  fieldText: (fieldname: string) => string;
  reload: () => void;
  notify: (level: Level, text: string) => void;
  /**
   * Run the `DocType Action` a `Button` field names in `field.options`.
   *
   * The form resolves the row against its metadata and checks that the current
   * document may run it; the shared runner owns confirm, params, refresh and
   * the result. A bare method is never called.
   */
  runAction: (name: string) => void;
  /** Whether the named action is declared and runnable for this document. */
  canRunAction: (name: string) => boolean;
}

export interface ControlProps {
  field: FieldState;
  id: string;
  readOnly: boolean;
  required: boolean;
  describedBy?: string;
  ctx: FormContext;
  onText: (text: string) => void;
  onCheck: (checked: boolean) => void;
  onBlur: () => void;
}

/** The action-bearing types get their own label/aria treatment in the shell. */
export const NO_FOR_LABEL: ReadonlySet<string> = new Set([
  "Rating",
  "Signature",
  "Attachment Gallery",
  "Read Only",
  "HTML",
  "Text Editor",
  "Button",
  "Widget",
  "Heading",
  "Table",
]);

export const NO_CAPTION: ReadonlySet<string> = new Set([
  "Button",
  "Widget",
  "Heading",
  "HTML",
  "Table",
]);

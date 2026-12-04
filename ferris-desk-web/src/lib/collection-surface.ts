/**
 * The `ActionSurface` a collection route hands the shared runner.
 *
 * `action-model.ts` defines the surface; this module fills it for a collection:
 * the checked names, the applied filters, the synthetic rule facts
 * (`actionFactsFields`) and the `list` artifact whose `eval_rule` answers
 * `requires`/`visible_if`/`enabled_if`. It also builds the one-row surface the
 * list's per-row "⋯" menu runs against.
 *
 * Kept apart from `collection-actions.ts` (the bar and the hook) so the list
 * page and the board pages can build a surface without importing the router,
 * the session or the bar registry. The evaluator is fail-open: a missing
 * artifact or a malformed expression must never hide a control the operator
 * needs, and the server re-evaluates every rule fail-closed on the request.
 */

import {
  actionFactsFields,
  documentVersion,
  type ActionFacts,
  type ActionSurface,
} from "@/lib/action-model";
import { evaluateRule, type RulesArtifact } from "@/lib/wasm";
import type { ListColumn } from "@/types/bridge";

/** What a collection page knows when it mounts the shared actions. */
export interface CollectionActionInput {
  doctype: string;
  facts: ActionFacts;
  /** The `list` artifact, the one that carries `eval_rule`. May be absent. */
  artifact: RulesArtifact | null;
  /** The checked names; empty for a view that does not select rows. */
  selection?: readonly string[];
  /** The applied advanced + quick filters, as the runner forwards them. */
  filters?: readonly unknown[];
  /** The row being acted on, for the per-row surface. */
  doc?: Record<string, unknown>;
  /** The row's columns, so `doc.*` facts keep the declared `Check`/`Int` type. */
  columns?: readonly ListColumn[];
  navigate: (href: string) => void;
  onRefreshList: () => void | Promise<void>;
}

/** What `collectionFacts` needs; the rest of the facts are collection-fixed. */
export interface CollectionFactsInput {
  roles: readonly string[];
  /**
   * The install's custom permissions.
   *
   * The session payload does not carry them yet, and they are not per-DocType
   * either (`DynMeta.custom_permissions` only declares the names). A surface
   * that leaves this unset evaluates `custom_permissions` against the empty
   * string, exactly like a user without one; the server still re-evaluates the
   * rule fail-closed on the request.
   */
  customPermissions?: string;
  canWrite: boolean;
  canCreate: boolean;
  canDelete: boolean;
  /** `ListView.selection_count`, or the length of the checked set. */
  selectionCount: number;
  doc?: Record<string, unknown>;
}

/**
 * The synthetic facts of a collection surface.
 *
 * A collection has no document lifecycle: `is_new`/`is_dirty` are false and
 * the submit/cancel/amend capabilities are false, so a `requires` that names
 * them behaves the way the server answers for a list request.
 */
export function collectionFacts(input: CollectionFactsInput): ActionFacts {
  return {
    roles: input.roles.join(","),
    customPermissions: input.customPermissions ?? "",
    canWrite: input.canWrite,
    canCreate: input.canCreate,
    canDelete: input.canDelete,
    canSubmit: false,
    canCancel: false,
    canAmend: false,
    isNew: false,
    isDirty: false,
    selectionCount: input.selectionCount,
    page: "list",
    doc: input.doc ?? {},
  };
}

/**
 * One document value as the minimal `FieldState` row `eval_rule` reads.
 *
 * The rule grammar only reads `fieldname`, `fieldtype` and `value`; every other
 * `FieldState` property has a serde default in Core, so the JSON stays a
 * projection of what the grammar actually resolves rather than a second DTO.
 * A `Check` row keeps its boolean; a list/child table is left out — the listed
 * row does not carry enough metadata to resolve its child fields, and the
 * server evaluates the expression against the real document anyway.
 */
interface RuleField {
  fieldname: string;
  fieldtype: string;
  value: { text: string; checked: boolean };
}

function ruleFields(
  doc: Record<string, unknown>,
  columns: readonly ListColumn[],
): RuleField[] {
  const types = new Map(columns.map((column) => [column.fieldname, column.fieldtype]));
  const fields: RuleField[] = [];
  for (const [fieldname, value] of Object.entries(doc)) {
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === "object") {
      continue;
    }
    const declared = types.get(fieldname);
    if (declared === "Check" || typeof value === "boolean") {
      fields.push({
        fieldname,
        fieldtype: "Check",
        value: { text: "", checked: value === true },
      });
      continue;
    }
    fields.push({
      fieldname,
      fieldtype: declared === "Int" || declared === "Float" ? declared : "Data",
      value: { text: String(value), checked: false },
    });
  }
  return fields;
}

/**
 * The surface's rule evaluator.
 *
 * `actionFactsFields` supplies the synthetic identifiers; the row's own values
 * are appended so `doc.status == 'active'` resolves. A missing artifact (the
 * wasm bundle has not loaded, or failed) fails open: a metadata typo or a slow
 * module must never hide a control the operator needs.
 */
export function collectionEvaluator(
  artifact: RulesArtifact | null,
  facts: ActionFacts,
  doc: Record<string, unknown> = {},
  columns: readonly ListColumn[] = [],
): (expression: string) => boolean {
  const fieldsJson = JSON.stringify([
    ...actionFactsFields(facts),
    ...ruleFields(doc, columns),
  ]);
  return (expression) => evaluateRule(artifact, expression, fieldsJson);
}

/** The surface a collection's bar and its selection actions run against. */
export function collectionSurface(input: CollectionActionInput): ActionSurface {
  return {
    kind: "collection",
    doctype: input.doctype,
    selection: [...(input.selection ?? [])],
    filters: [...(input.filters ?? [])],
    facts: input.facts,
    evaluate: collectionEvaluator(
      input.artifact,
      input.facts,
      input.doc ?? {},
      input.columns ?? [],
    ),
    onRefreshList: input.onRefreshList,
    navigate: input.navigate,
  };
}

/** The surface one row's "⋯" menu runs against. */
export function rowActionSurface(input: CollectionActionInput): ActionSurface {
  const name = typeof input.doc?.["name"] === "string" ? input.doc["name"] : "";
  const doc = input.doc ?? {};
  return {
    kind: "row",
    doctype: input.doctype,
    name,
    doc,
    expectedVersion: documentVersion(doc),
    // A row targets exactly one document: the collection selection is not part
    // of the request, so `selection_count` is zero for the rule engine too.
    facts: { ...input.facts, selectionCount: 0, doc },
    evaluate: collectionEvaluator(
      input.artifact,
      { ...input.facts, selectionCount: 0 },
      doc,
      input.columns ?? [],
    ),
    onRefreshList: input.onRefreshList,
    navigate: input.navigate,
  };
}

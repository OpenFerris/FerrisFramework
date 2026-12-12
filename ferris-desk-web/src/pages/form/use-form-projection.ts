/**
 * The form's derived view model: what the top bar, the body, the sidebar and
 * the dialogs read, computed once from `FormView` + raw metadata.
 *
 * The core owns the shape; this module only projects it (`readFormProjection`,
 * `projectSections`, `visibleActions`) and adds the page-level state that is
 * presentation, not document: the selected tab, the like gate and the
 * "linked documents" list. No selector here performs a write except
 * `toggleLike`, which posts the engagement endpoint and feeds the answer back
 * through `EngagementLoaded`.
 */

import { createMemo, createSignal, type Accessor } from "solid-js";

import { t } from "@/app/text";
import { apiRequest, errorText, pushToast } from "@/lib/effects";
import {
  visibleActions,
  type DeclaredAction,
} from "@/lib/form-doctype";
import { applyFieldLabels } from "@/lib/field-properties";
import {
  isRecord,
  projectSections,
  visibleTabs,
  type ProjectedSection,
} from "@/lib/form-layout";
import type { FieldProperties } from "@/lib/client-scripts";
import {
  readAllowPrint,
  readFormProjection,
  type FormNeighbors,
} from "@/lib/form-projection";
import type { SlotExtension } from "@/lib/ui-feed";
import type { FormContext } from "@/components/form/fields/types";
import type {
  FieldState,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";

export interface FormProjectionDeps {
  view: Accessor<FormView | null>;
  /** `DynMeta` as the page holds it (for actions and `allow_print`). */
  metaState: Accessor<unknown>;
  /** `DynMeta` raw value, read synchronously by `allow_print`. */
  metaValue: () => unknown;
  sidebarOpen: Accessor<boolean>;
  isLayout: Accessor<boolean>;
  isNew: Accessor<boolean>;
  viewExtension: Accessor<SlotExtension | null>;
  moduleName: Accessor<string>;
  doctype: Accessor<string>;
  doc: Accessor<JsonValue>;
  activeTab: Accessor<string | null>;
  /** The child-metadata fallback cache filled by `ensureChildMeta`. */
  childMeta: Accessor<Record<string, unknown | null>>;
  /** Client Script view-only overrides (labels are applied here). */
  fieldProperties: Accessor<Record<string, FieldProperties>>;
  reload: () => void | Promise<void>;
  /** Run one declared action from a `Button` field. */
  runAction: (name: string) => void;
  /** Whether a `Button` field's action is declared and runnable now. */
  canRunAction: (name: string) => boolean;
  send: (command: FormCommand) => void;
  isVisible: (field: FieldState) => boolean;
  isReadOnly: (field: FieldState) => boolean;
}

export function useFormProjection(deps: FormProjectionDeps) {
  // The like write's one in-flight gate; the values themselves live in the
  // core (`FormView.liked`/`like_count`), fed by `EngagementLoaded`.
  const [likePending, setLikePending] = createSignal(false);

  const projection = createMemo(() => readFormProjection(deps.view()));

  /** `FormView.neighbors`, the core projection (null until the adapter answers). */
  const neighbors = (): FormNeighbors | null => projection().neighbors;

  /** Print: the core's `allow_print`, else the DocType's own metadata. */
  const canPrint = (): boolean =>
    projection().allowPrint ?? readAllowPrint(deps.metaValue()) ?? true;

  /** The DocType's declared actions, hidden rows excluded. */
  const docActions = createMemo<DeclaredAction[]>(() => {
    void deps.view();
    return visibleActions(deps.metaState());
  });

  /** Every `Link` field with a value, for the "Linked documents" dialog. */
  const linkedDocuments = createMemo(() => {
    const current = deps.view();
    if (current === null) {
      return [];
    }
    return current.fields.flatMap((field) => {
      if (field.fieldtype !== "Link") {
        return [];
      }
      const target = (field.options ?? "").trim();
      const value = field.value.text.trim();
      if (target === "" || value === "") {
        return [];
      }
      return [{ label: field.label || field.fieldname, target, value }];
    });
  });

  /** A stored document: never a `new` form (a Single does have a name). */
  const hasStoredDocument = (): boolean => {
    const current = deps.view();
    return current !== null && !current.is_new && current.name !== "";
  };

  /**
   * The `form.view` declaration this document defers to, or `null`.
   *
   * Only a stored document may mount it: a `new` form has nothing to hand the
   * app (`data-doc` would be `null`) and the layout route edits metadata, not
   * a document. The declaration still needs a named doctype, which
   * `useFormViewExtension` already enforces.
   */
  const customView = (): SlotExtension | null =>
    hasStoredDocument() && !deps.isLayout() ? deps.viewExtension() : null;

  /**
   * Whether the 18rem column exists at all.
   *
   * A closed sidebar must not leave an empty track, and an unsaved document
   * has no static card to show.
   */
  const columnOccupied = (): boolean => {
    const current = deps.view();
    if (current === null || deps.isLayout()) {
      return false;
    }
    return deps.sidebarOpen() && !current.is_new;
  };

  // Neighbours and engagement are requested by the core (`Effect::Neighbours`
  // and `Effect::Engagement`) and performed by `runFormEffects`, so this page
  // holds no direct read for either. `FormView` remains the only source of
  // truth and the top bar re-derives from it.

  const toggleLike = async () => {
    const current = deps.view();
    if (current === null || !hasStoredDocument() || likePending()) {
      return;
    }
    setLikePending(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/engagement/${encodeURIComponent(current.doctype)}/${encodeURIComponent(current.name)}/like`,
      body: {},
    });
    setLikePending(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      pushToast("error", errorText(outcome, t("components.form.write.error.like")));
      return;
    }
    const body =
      isRecord(outcome.body)
        ? (outcome.body as { liked?: unknown; count?: unknown })
        : {};
    deps.send({
      EngagementLoaded: {
        liked: body.liked === true,
        like_count:
          typeof body.count === "number" && Number.isFinite(body.count)
            ? body.count
            : projection().likeCount ?? 0,
      },
    });
  };

  /* ------------------------------------------------------------------- view */

  /**
   * The tabs that have something to paint. A `Tab Break` hidden by its own
   * condition (or a tab left empty by field conditions) disappears from the
   * strip; the desk core's layout does not evaluate visibility.
   */
  const tabs = createMemo(() =>
    visibleTabs(
      deps.view()?.tabs ?? [],
      deps.view()?.sections ?? [],
      // Visibility only needs the core's field list; label overrides do not
      // change whether a tab has content, and this memo is created before the
      // label projection.
      deps.view()?.fields ?? [],
      deps.isVisible,
    ),
  );

  const active = () => {
    const current = deps.view();
    if (current === null) {
      return "";
    }
    const wanted = deps.activeTab() ?? current.default_tab;
    const available = tabs();
    return available.some(([value]) => value === wanted)
      ? wanted
      : (available[0]?.[0] ?? current.default_tab);
  };

  const sections = createMemo(() =>
    (deps.view()?.sections ?? []).filter((section) => section.tab === active()),
  );

  /**
   * The view's fields with the Client Script label overrides applied.
   *
   * `read_only` and `hidden` are decided by the callbacks (`isReadOnly`,
   * `isVisible`), which read the same map; `label` has to reach the rendered
   * field, so it is merged into this projection. The core's `FormView` is never
   * mutated.
   */
  const effectiveFields = createMemo(() =>
    applyFieldLabels(deps.view()?.fields ?? [], deps.fieldProperties()),
  );

  const projected = createMemo<ProjectedSection[]>(() =>
    projectSections(
      sections(),
      effectiveFields(),
      // Tags live in the sidebar panel, which owns the same field. Rendering a
      // second editor in the body duplicated the control and split attention.
      (field) => deps.isVisible(field) && field.fieldname !== "tags",
    ),
  );

  const tagsValue = () =>
    deps.view()?.fields.find((field) => field.fieldname === "tags")?.value.text ?? "";

  const tagsReadOnly = createMemo(() => {
    const field = deps.view()?.fields.find((candidate) => candidate.fieldname === "tags");
    return field === undefined ? true : deps.isReadOnly(field);
  });

  const formContext = (): FormContext => ({
    doctype: deps.view()?.doctype ?? deps.doctype(),
    name: deps.view()?.name ?? "",
    isNew: deps.view()?.is_new ?? deps.isNew(),
    doc: deps.doc(),
    fieldText: (fieldname: string) => {
      const field = deps.view()?.fields.find((candidate) => candidate.fieldname === fieldname);
      return field === undefined ? "" : field.value.text;
    },
    reload: () => void deps.reload(),
    notify: pushToast,
    runAction: (name: string) => deps.runAction(name),
    canRunAction: (name: string) => deps.canRunAction(name),
  });

  const listHref = () =>
    `/desk/${encodeURIComponent(deps.moduleName())}/${encodeURIComponent(deps.doctype())}`;

  const childMetaFor = (field: FieldState): unknown => {
    const current = deps.view();
    const fromCore = current?.child_metas[field.fieldname];
    if (fromCore !== undefined) {
      return fromCore;
    }
    const type = (field.options ?? "").trim();
    return type === "" ? null : (deps.childMeta()[type] ?? null);
  };

  /** The like gate is per opening; a new load starts with no POST in flight. */
  const reset = (): void => {
    setLikePending(false);
  };

  return {
    projection,
    neighbors,
    canPrint,
    docActions,
    linkedDocuments,
    hasStoredDocument,
    customView,
    columnOccupied,
    likePending,
    toggleLike,
    tabs,
    active,
    sections,
    projected,
    tagsValue,
    tagsReadOnly,
    formContext,
    listHref,
    childMetaFor,
    reset,
  };
}

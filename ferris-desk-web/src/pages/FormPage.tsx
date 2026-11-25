/**
 * The form page: metadata + document -> `form_open` -> `FormView` -> fields.
 *
 * The view is the whole contract: labels, required flags, read-only flags,
 * layout (tabs -> sections), per-field errors and the action affordances all
 * arrive in `FormView`. This page does not validate and does not decide
 * `depends_on`; when the view has no "hidden" flag, the page asks the core's
 * own rule engine (`eval_rule`) with the expression the metadata carries. That
 * keeps one implementation of the expression language and fails open on a
 * malformed expression, exactly like the Rust side.
 *
 * The same treatment applies to `read_only_depends_on` and
 * `mandatory_depends_on`: they are UI hints for the input's `readonly`/`aria-required`
 * attributes, never a second validation. The core still rejects a bad payload.
 *
 * Child tables are shown as their JSON source. Editing rows needs the child
 * DocType's metadata, which `FormView` does not carry yet; `SetChildField` and
 * friends are wired in the bridge for when it does. See the README.
 */

import { A, useNavigate, useParams } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  Index,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import { FormField } from "@/components/FormField";
import { FormToolbar } from "@/components/FormToolbar";
import { MissingArtifact } from "@/components/MissingArtifact";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  apiGet,
  errorText,
  formCommand,
  pushToast,
  runFormEffects,
  type FetchOutcome,
  type FormHooks,
} from "@/lib/effects";
import { isSingle } from "@/lib/meta";
import { translate } from "@/lib/translate";
import {
  loadDesk,
  openForm,
  type FormArtifact,
  type WasmFailure,
} from "@/lib/wasm";
import type {
  FieldState,
  FormCommand,
  FormView,
  JsonValue,
} from "@/types/bridge";

export default function FormPage() {
  const params = useParams();
  const navigate = useNavigate();

  const moduleName = () => params.module ?? "";
  const doctype = () => params.doctype ?? "";
  const documentName = () => params.name ?? "";
  const isNew = () => documentName() === "";

  const [artifact, setArtifact] = createSignal<FormArtifact | null>(null);
  const [view, setView] = createSignal<FormView | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [activeTab, setActiveTab] = createSignal<string | null>(null);
  const [deleteOpen, setDeleteOpen] = createSignal(false);

  let handle: number | null = null;
  let metaValue: unknown = null;
  let disposed = false;
  /** Increments per `load()`; a slower earlier load must not paint over it. */
  let loadToken = 0;

  const close = () => {
    const module = artifact();
    if (module !== null && handle !== null) {
      module.form_close(handle);
    }
    handle = null;
  };

  const fetchDocument = async (): Promise<FetchOutcome | null> => {
    if (isNew() && !isSingle(metaValue)) {
      return null;
    }
    if (isSingle(metaValue) || !isNew()) {
      const path = isSingle(metaValue)
        ? `/api/single/${encodeURIComponent(doctype())}`
        : `/api/resource/${encodeURIComponent(doctype())}/${encodeURIComponent(documentName())}`;
      return apiGet(path);
    }
    return null;
  };

  let hooks: FormHooks;
  hooks = {
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    meta: () => metaValue,
    isNew,
    reload: async () => {
      const module = artifact();
      if (module === null || handle === null) {
        return;
      }
      const outcome = await fetchDocument();
      if (outcome === null) {
        return;
      }
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        pushToast("error", errorText(outcome, "Could not reload the document"));
        return;
      }
      await formCommand(
        module,
        handle,
        {
          Loaded: {
            meta: metaValue,
            doc: outcome.body as JsonValue,
            is_new: false,
          },
        },
        hooks,
      );
    },
    onEnvelope: (envelope) => {
      if (disposed) {
        return;
      }
      setView(envelope.view);
    },
  };

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();
    if (type === "") {
      setFailure("The route does not name a DocType.");
      return;
    }

    close();
    setFailure(null);
    setMissing(null);
    setView(null);
    setActiveTab(null);
    metaValue = null;

    const loaded = await loadDesk("form");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    setArtifact(loaded.module);

    const meta = await apiGet(`/api/doctype/meta/${encodeURIComponent(type)}`);
    if (stale()) {
      return;
    }
    if (!meta.ok || meta.status < 200 || meta.status >= 300) {
      setFailure(errorText(meta, `Could not load the metadata of ${type}`));
      return;
    }
    metaValue = meta.body;

    const document = await fetchDocument();
    if (stale()) {
      return;
    }
    if (document !== null && (!document.ok || document.status < 200 || document.status >= 300)) {
      setFailure(errorText(document, `Could not load ${type} ${documentName()}`.trim()));
      return;
    }

    const envelope = openForm(
      loaded.module,
      type,
      moduleName(),
      JSON.stringify(metaValue),
      document !== null && document.ok ? JSON.stringify(document.body) : "",
      isNew() && !isSingle(metaValue),
    );
    if (!envelope.ok) {
      setFailure(`Could not open the form (${envelope.error.code}): ${envelope.error.message}`);
      return;
    }

    handle = envelope.value.handle;
    setView(envelope.value.view);
    setActiveTab(envelope.value.view.default_tab);
    const scoped: FormHooks = {
      ...hooks,
      onEnvelope: (next) => {
        if (!stale()) {
          setView(next.view);
        }
      },
    };
    await runFormEffects(loaded.module, envelope.value.handle, envelope.value.effects, scoped);
  };

  createEffect(
    on(
      () => [moduleName(), doctype(), documentName()] as const,
      () => {
        void load();
      },
    ),
  );

  const send = (command: FormCommand) => {
    const module = artifact();
    if (module === null || handle === null) {
      return;
    }
    void formCommand(module, handle, command, hooks);
  };

  onMount(() => {
    const saveShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (view()?.actions.can_save === true) {
          send("Save");
        }
      }
    };
    window.addEventListener("keydown", saveShortcut);
    onCleanup(() => window.removeEventListener("keydown", saveShortcut));
  });

  onCleanup(() => {
    disposed = true;
    close();
  });

  const fieldsJson = createMemo(() => JSON.stringify(view()?.fields ?? []));

  /**
   * Ask the core's rule engine. A missing expression is visible; a malformed
   * one fails open, matching `ferris_desk_core::rules::evaluate_fields`.
   */
  const evalRule = (expression: string | null | undefined): boolean => {
    const module = artifact();
    if (module === null || expression === null || expression === undefined || expression === "") {
      return true;
    }
    try {
      return module.eval_rule(expression, fieldsJson());
    } catch {
      return true;
    }
  };

  const isVisible = (field: FieldState) => evalRule(field.depends_on);
  const isReadOnly = (field: FieldState) =>
    field.read_only || (field.read_only_depends_on !== null && !evalRule(field.read_only_depends_on));
  const isRequired = (field: FieldState) =>
    field.reqd || (field.mandatory_depends_on !== null && evalRule(field.mandatory_depends_on));

  createEffect(() => {
    const current = view();
    if (current === null) {
      return;
    }
    const selected = activeTab();
    if (selected === null || !current.tabs.some(([value]) => value === selected)) {
      setActiveTab(current.default_tab);
    }
  });

  const active = () => {
    const current = view();
    if (current === null) {
      return "";
    }
    return activeTab() ?? current.default_tab;
  };

  const sections = createMemo(() =>
    (view()?.sections ?? []).filter((section) => section.tab === active()),
  );

  const fieldAt = (index: number): FieldState | undefined => view()?.fields[index];

  const tabValueId = (value: string) =>
    `form-tab-${value === "" ? "general" : value.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  const moveTab = (offset: number) => {
    const values = (view()?.tabs ?? []).map(([value]) => value);
    if (values.length === 0) {
      return;
    }
    const current = values.indexOf(active());
    const next = values[(current + offset + values.length) % values.length];
    if (next === undefined) {
      return;
    }
    setActiveTab(next);
    document.getElementById(tabValueId(next))?.focus();
  };

  return (
    <section aria-labelledby="form-title">
      <header class="fd-page__header">
        <div>
          <h1 class="fd-page__title" id="form-title">
            <Show when={view()} fallback={doctype()}>
              {(current) => current().title}
            </Show>
          </h1>
          <p class="fd-page__subtitle">
            {doctype()}
            <Show when={!isNew()}> · {documentName()}</Show>
            <Show when={view()?.is_single}> · single</Show>
          </p>
        </div>
        <div class="fd-page__actions">
          <Show when={view()?.dirty}>
            <Badge variant="warning">Unsaved changes</Badge>
          </Show>
          <Show when={view()?.is_new}>
            <Badge variant="default">New</Badge>
          </Show>
          <Show when={view()?.saving}>
            <Badge variant="secondary">Saving…</Badge>
          </Show>
          <A
            class="fd-button fd-button--md"
            data-variant="outline"
            href={`/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}`}
          >
            Back to list
          </A>
        </div>
      </header>

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <div class="fd-banner" data-level="error" role="alert">
            <span>{message()}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        )}
      </Show>

      <Show when={view()}>
        {(current) => (
          <form
            class="fd-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (view()?.actions.can_save === true) {
                send("Save");
              }
            }}
          >
            <Show when={current().error}>
              {(message) => (
                <div class="fd-banner" data-level="error" role="alert">
                  <span>{translate(message())}</span>
                  <Show when={current().error_detail}>
                    {(detail) => <span class="fd-banner__detail">{detail()}</span>}
                  </Show>
                </div>
              )}
            </Show>

            <Show when={current().notice}>
              {(message) => (
                <div class="fd-banner" data-level="success" role="status">
                  {translate(message())}
                </div>
              )}
            </Show>

            <FormToolbar
              actions={current().actions}
              busy={current().saving || current().loading}
              onCommand={(command) => send(command)}
              onDelete={() => setDeleteOpen(true)}
            />

            <Show when={current().tabs.length > 1}>
              <div
                class="fd-tabs"
                role="tablist"
                aria-label="Form tabs"
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                    event.preventDefault();
                    moveTab(1);
                  } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                    event.preventDefault();
                    moveTab(-1);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    setActiveTab(current().tabs[0]?.[0] ?? "");
                  } else if (event.key === "End") {
                    event.preventDefault();
                    setActiveTab(current().tabs[current().tabs.length - 1]?.[0] ?? "");
                  }
                }}
              >
                <Index each={current().tabs}>
                  {(tab) => {
                    const value = () => tab()[0];
                    const label = () => tab()[1];
                    return (
                      <button
                        type="button"
                        role="tab"
                        id={tabValueId(value())}
                        class="fd-tabs__tab"
                        aria-selected={active() === value()}
                        aria-controls="form-tabpanel"
                        tabindex={active() === value() ? 0 : -1}
                        onClick={() => setActiveTab(value())}
                      >
                        {label() === "" ? "General" : label()}
                      </button>
                    );
                  }}
                </Index>
              </div>
            </Show>

            <div
              role="tabpanel"
              id="form-tabpanel"
              aria-labelledby={
                current().tabs.length > 1 ? tabValueId(active()) : undefined
              }
              aria-label={
                current().tabs.length > 1 ? undefined : `${doctype()} fields`
              }
              tabindex={0}
            >
              <Index each={sections()}>
                {(section) => (
                  <section
                    class="fd-section"
                    aria-label={section().heading === "" ? "General" : section().heading}
                  >
                    <Show when={section().heading !== ""}>
                      <h2 class="fd-section__heading">{section().heading}</h2>
                    </Show>
                    <div
                      class="fd-section__grid"
                      style={{
                        "grid-template-columns": `repeat(${Math.max(1, section().cols)}, minmax(0, 1fr))`,
                      }}
                    >
                      <Index each={section().items}>
                        {(entry) => {
                          const fieldIndex = () => {
                            const item = entry();
                            return "Field" in item ? item.Field : item.Table;
                          };
                          const field = () => fieldAt(fieldIndex());
                          const wide = () => {
                            const current = field();
                            const item = entry();
                            if (current === undefined) {
                              return false;
                            }
                            return (
                              "Table" in item ||
                              current.fieldtype === "Table" ||
                              current.fieldtype === "JSON" ||
                              current.fieldtype === "Text"
                            );
                          };
                          return (
                            <Show when={field()}>
                              {(current) => (
                                <Show when={isVisible(current())}>
                                  <FormField
                                    field={current()}
                                    wide={wide()}
                                    readOnly={isReadOnly(current())}
                                    required={isRequired(current())}
                                    onValue={(value) =>
                                      send({
                                        SetField: {
                                          field: current().fieldname,
                                          value,
                                        },
                                      })
                                    }
                                    onCheck={(checked) =>
                                      send({
                                        SetField: {
                                          field: current().fieldname,
                                          value: {
                                            text: current().value.text,
                                            checked,
                                          },
                                        },
                                      })
                                    }
                                    onBlur={() =>
                                      send({ Blur: { field: current().fieldname } })
                                    }
                                  />
                                </Show>
                              )}
                            </Show>
                          );
                        }}
                      </Index>
                    </div>
                  </section>
                )}
              </Index>

              <Show when={sections().length === 0}>
                <div class="fd-empty" role="status">
                  <p class="fd-empty__title">No fields on this tab</p>
                  <p class="fd-empty__body">
                    The DocType's metadata declares no visible field for this tab.
                  </p>
                </div>
              </Show>
            </div>
          </form>
        )}
      </Show>

      <Dialog
        open={deleteOpen() && (view()?.actions.can_delete ?? false)}
        title="Delete this document?"
        description="Deleting is permanent for a submitted document only through the server's own rules; the toast reports the outcome."
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setDeleteOpen(false);
                send("Delete");
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p>
          The server decides whether this document can be deleted. If it can, the
          form navigates back to the list.
        </p>
      </Dialog>
    </section>
  );
}


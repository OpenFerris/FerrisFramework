/**
 * `/desk/console`: the System Console for `System Manager`/`Administrator`.
 *
 * There is no second SQL runner: every query is the same read-only path a saved
 * report uses (`POST /api/console/query`), and the method list is the registry
 * of Rust handlers under `/api/method`. The page is the safe surface the CSP
 * allows — it never evaluates JavaScript or Python.
 *
 * The role check is a *door*, not the lock: a lesser account is told why the
 * console is administration-only and the two endpoints are not called at all.
 * The server re-checks the role on every request anyway.
 *
 * The page owns exactly one action row: title, status and Run are published
 * into the shell's top bar through `useTopBar`. The editor, results and method
 * list below are content, never a second toolbar. `Ctrl`/`Cmd` + `Enter` runs
 * the same action from the keyboard.
 */

import { useViewTransitionNavigate } from "@/app/view-transition";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { useSession } from "@/app/session";
import { t } from "@/app/text";
import { useTopBar, type FormBarState } from "@/components/form/form-bar";
import { ListIcon } from "@/components/list/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
// Card wrappers removed: console sections are flat.
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice, PageHeader } from "@/components/ui/page";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ariaBool } from "@/lib/aria";
import {
  appendMethod,
  canUseConsole,
  fetchConsoleMethods,
  runConsoleQuery,
  type ConsoleCell,
  type ConsoleQueryResult,
} from "@/lib/console";
import { pushToast } from "@/lib/effects";

type RunState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; result: ConsoleQueryResult };

type MethodsState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; methods: string[] };

const DEFAULT_LIMIT = 1000;

function cellText(cell: ConsoleCell): string {
  if (cell === null) {
    return t("views.console.null");
  }
  if (typeof cell === "boolean") {
    return cell ? "true" : "false";
  }
  return String(cell);
}

export default function ConsolePage() {
  const session = useSession();
  const navigate = useViewTransitionNavigate();
  const bar = useTopBar();

  const [draft, setDraft] = createSignal("SELECT 1 AS value");
  const [limitInput, setLimitInput] = createSignal(String(DEFAULT_LIMIT));
  const [run, setRun] = createSignal<RunState>({ kind: "idle" });
  const [methods, setMethods] = createSignal<MethodsState>({ kind: "loading" });

  let disposed = false;
  let runToken = 0;
  let methodsToken = 0;
  let sqlRef: HTMLTextAreaElement | undefined;

  const admin = createMemo(() => canUseConsole(session.user()?.roles ?? []));
  const running = (): boolean => run().kind === "loading";
  const result = createMemo(() => {
    const current = run();
    return current.kind === "ready" ? current.result : null;
  });
  const runError = createMemo(() => {
    const current = run();
    return current.kind === "error" ? current.message : null;
  });
  const methodList = createMemo(() => {
    const current = methods();
    return current.kind === "ready" ? current.methods : [];
  });
  const methodsError = createMemo(() => {
    const current = methods();
    return current.kind === "error" ? current.message : null;
  });

  /** `undefined` = no limit, `null` = the typed value is not a valid cap. */
  const limitValue = (): number | undefined | null => {
    const raw = limitInput().trim();
    if (raw === "") {
      return undefined;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 10_000) {
      return null;
    }
    return value;
  };

  const loadMethods = async (): Promise<void> => {
    const current = ++methodsToken;
    setMethods({ kind: "loading" });
    const answer = await fetchConsoleMethods();
    if (disposed || current !== methodsToken) {
      return;
    }
    setMethods(
      answer.ok
        ? { kind: "ready", methods: answer.value }
        : { kind: "error", message: answer.message },
    );
  };

  const runQuery = async (): Promise<void> => {
    const sql = draft().trim();
    const limit = limitValue();
    if (!admin() || running() || sql === "" || limit === null) {
      return;
    }
    const current = ++runToken;
    setRun({ kind: "loading" });
    const answer = await runConsoleQuery(sql, limit);
    if (disposed || current !== runToken) {
      return;
    }
    setRun(
      answer.ok
        ? { kind: "ready", result: answer.value }
        : { kind: "error", message: answer.message },
    );
  };

  const insertMethod = (method: string): void => {
    setDraft((current) => appendMethod(current, method));
    sqlRef?.focus();
  };

  const copyMethod = async (method: string): Promise<void> => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      pushToast("error", t("views.console.copy_failed"));
      return;
    }
    try {
      await clipboard.writeText(method);
      pushToast("success", t("views.console.copied", [["method", method]]));
    } catch {
      pushToast("error", t("views.console.copy_failed"));
    }
  };

  const onEditorKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) {
      return;
    }
    event.preventDefault();
    void runQuery();
  };

  // The methods list is discovery, not a boot dependency: a failure leaves the
  // editor usable and retries from the same card.
  createEffect(
    () => admin(),
    (allowed) => {
      if (allowed) {
        void loadMethods();
      }
    },
  );

  // One bar: the route title, whether the console is ready restricted, and Run
  // as the only primary action. The editor never duplicates it.
  createEffect(
    () => {
      if (bar === null) {
        return null;
      }
      const allowed = admin();
      const busy = running();
      const invalidLimit = limitValue() === null;
      const published: FormBarState = {
        status: {
          label: busy
            ? t("views.console.running")
            : allowed
              ? t("views.console.read_only")
              : t("views.console.restricted"),
          variant: allowed ? "secondary" : "warning",
        },
        title: t("views.console.title"),
        saving: false,
        primary: {
          label: t("views.console.run"),
          disabled: !allowed || busy || draft().trim() === "" || invalidLimit,
          run: () => {
            void runQuery();
          },
        },
        actions: allowed
          ? [
              {
                icon: "refresh",
                label: t("views.console.reload_methods"),
                run: () => {
                  void loadMethods();
                },
              },
            ]
          : [],
        groups: [],
      };
      return published;
    },
    (published) => {
      if (published !== null) {
        bar?.publish(published);
      }
    },
  );

  onCleanup(() => {
    disposed = true;
    bar?.publish(null);
  });

  return (
    <div class="mx-auto flex h-full w-full max-w-6xl flex-col gap-4 overflow-y-auto p-4">
      <PageHeader
        id="console-title"
        title={t("views.console.title")}
        description={t("views.console.description")}
      />

      <Show when={!admin()}>
        <Notice
          tone="warning"
          title={t("views.console.forbidden_title")}
          message={t("views.console.forbidden_body")}
          actionLabel={t("views.console.back_to_desk")}
          onAction={() => void navigate("/desk")}
        />
      </Show>

      <Show when={admin()}>
        <div class="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div class="flex min-w-0 flex-col gap-4">
            <section class="flex flex-col gap-3">
              <header class="flex flex-col gap-1">
                <h2 class="text-base font-medium text-foreground">{t("views.console.editor_title")}</h2>
                <p class="text-sm text-muted-foreground">{t("views.console.schema_hint")}</p>
              </header>
              <div class="flex flex-col gap-3">
                <div class="flex flex-col gap-2">
                  <div class="flex flex-wrap items-baseline justify-between gap-2">
                    <Label for="console-sql">{t("views.console.sql_label")}</Label>
                    <span id="console-shortcut" class="text-xs text-muted-foreground">
                      {t("views.console.shortcut_hint")}
                    </span>
                  </div>
                  <Textarea
                    id="console-sql"
                    ref={(element) => {
                      sqlRef = element;
                    }}
                    code
                    rows={10}
                    class="min-h-[12rem] resize-y"
                    spellcheck={false}
                    autocomplete="off"
                    autocapitalize="off"
                    value={draft()}
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={onEditorKeyDown}
                    aria-describedby="console-shortcut console-schema-hint"
                    placeholder={t("views.console.sql_placeholder")}
                  />
                  <p id="console-schema-hint" class="text-xs text-muted-foreground">
                    {t("views.console.schema_hint")}
                  </p>
                </div>

                <div class="flex flex-col gap-1.5">
                  <Label for="console-limit">{t("views.console.limit_label")}</Label>
                  <Input
                    id="console-limit"
                    type="number"
                    min="1"
                    max="10000"
                    step="1"
                    class="w-32"
                    value={limitInput()}
                    aria-invalid={ariaBool(limitValue() === null)}
                    aria-describedby="console-limit-hint"
                    onInput={(event) => setLimitInput(event.currentTarget.value)}
                  />
                  <p
                    id="console-limit-hint"
                    class="text-xs text-muted-foreground"
                    role={limitValue() === null ? "alert" : undefined}
                  >
                    {limitValue() === null
                      ? t("views.console.limit_invalid")
                      : t("views.console.limit_hint")}
                  </p>
                </div>
              </div>
            </section>

            <section class="flex flex-col gap-3">
              <header class="flex flex-col gap-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <h2 class="text-base font-medium text-foreground">{t("views.console.results_title")}</h2>
                  <Show when={result()?.truncated === true}>
                    <Badge variant="warning">{t("views.console.truncated")}</Badge>
                  </Show>
                </div>
                <p class="text-sm text-muted-foreground">
                  {result()
                    ? t("views.console.results_total", [
                        ["count", String(result()?.total ?? 0)],
                      ])
                    : running()
                      ? t("views.console.running")
                      : t("views.console.results_idle")}
                </p>
              </header>
              <div class="flex flex-col gap-3">
                <Show when={running()}>
                  <div
                    class="flex items-center gap-2 text-sm text-muted-foreground"
                    role="status"
                    aria-live="polite"
                  >
                    <Spinner class="size-4 motion-reduce:animate-none" role="presentation" />
                    {t("views.console.running")}
                  </div>
                </Show>

                <Show when={runError()}>
                  {(message) => (
                    <Notice
                      tone="error"
                      title={t("views.console.error_title")}
                      message={message()}
                    />
                  )}
                </Show>

                <Show when={result()}>
                  {(value) => (
                    <>
                      <Show
                        when={value().columns.length > 0}
                        fallback={
                          <Notice tone="muted" message={t("views.console.empty")} />
                        }
                      >
                        <div
                          class="overflow-x-auto rounded-lg border bg-background text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                          tabindex={0}
                          role="region"
                          aria-label={t("views.console.results_caption")}
                        >
                          <table class="w-full border-collapse text-sm">
                            <caption class="sr-only">
                              {t("views.console.results_caption")}
                            </caption>
                            <thead class="bg-muted/40">
                              <tr class="border-b border-border">
                                <For each={value().columns}>
                                  {(column) => (
                                    <th
                                      scope="col"
                                      class="whitespace-nowrap px-3 py-2 text-start text-xs font-semibold text-foreground"
                                    >
                                      {column.label}
                                    </th>
                                  )}
                                </For>
                              </tr>
                            </thead>
                            <tbody aria-busy={ariaBool(running())}>
                              <For
                                each={value().rows}
                                fallback={
                                  <tr>
                                    <td
                                      colspan={Math.max(1, value().columns.length)}
                                      class="px-3 py-8 text-center text-muted-foreground"
                                    >
                                      {t("views.console.empty")}
                                    </td>
                                  </tr>
                                }
                              >
                                {(row) => (
                                  <tr class="border-b border-border/60 transition-colors last:border-b-0 hover:bg-muted/50 motion-reduce:transition-none">
                                    <For each={row}>
                                      {(cell) => (
                                        <td
                                          class={[
                                            "max-w-[36rem] break-words px-3 py-2 align-top font-mono text-xs",
                                            cell === null
                                              ? "italic text-muted-foreground"
                                              : "text-foreground",
                                          ]}
                                        >
                                          {cellText(cell)}
                                        </td>
                                      )}
                                    </For>
                                  </tr>
                                )}
                              </For>
                            </tbody>
                          </table>
                        </div>
                      </Show>

                      <Show when={value().truncated}>
                        <Notice tone="warning" message={t("views.console.truncated")} />
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            </section>
          </div>

          <section class="flex h-fit min-w-0 flex-col gap-3">
            <header class="flex flex-col gap-1">
              <h2 class="text-base font-medium text-foreground">{t("views.console.methods_title")}</h2>
              <p class="text-sm text-muted-foreground">{t("views.console.methods_description")}</p>
            </header>
            <div class="flex min-w-0 flex-col gap-3">
              <Show when={methods().kind === "loading"}>
                <p class="text-sm text-muted-foreground" role="status" aria-live="polite">
                  {t("views.console.methods_loading")}
                </p>
              </Show>

              <Show when={methodsError()}>
                {(message) => (
                  <Notice
                    tone="error"
                    title={t("views.console.methods_error_title")}
                    message={message()}
                    actionLabel={t("views.common.retry")}
                    onAction={() => void loadMethods()}
                  />
                )}
              </Show>

              <Show when={methods().kind === "ready"}>
                <p class="text-xs text-muted-foreground">
                  {t("views.console.methods_count", [
                    ["count", String(methodList().length)],
                  ])}
                </p>
                <Show
                  when={methodList().length > 0}
                  fallback={
                    <Notice tone="muted" message={t("views.console.methods_empty")} />
                  }
                >
                  <ul class="flex flex-col divide-y divide-border">
                    <For each={methodList()}>
                      {(method) => (
                        <li class="flex flex-wrap items-center justify-between gap-2 py-2">
                          <code class="min-w-0 break-all font-mono text-xs text-foreground">
                            {method}
                          </code>
                          <div class="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              class="max-md:h-10"
                              onClick={() => insertMethod(method)}
                            >
                              {t("views.console.insert")}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              class="max-md:h-10"
                              onClick={() => void copyMethod(method)}
                            >
                              <ListIcon name="copy" class="size-3" />
                              {t("views.console.copy")}
                            </Button>
                          </div>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </Show>
            </div>
          </section>
        </div>
      </Show>
    </div>
  );
}

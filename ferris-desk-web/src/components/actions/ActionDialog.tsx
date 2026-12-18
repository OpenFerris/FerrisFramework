/**
 * One action's dialog: confirmation, parameters and result.
 *
 * Every surface (form, list, global menu, a `Button` field) opens this same
 * component with its runner. The runner owns *what* runs and whether it is
 * busy; this dialog owns the three phases the user sees:
 *
 * - `confirm`: the declaration asked for confirmation. Accept advances to
 *   `params` when the action declares any, otherwise submits with no args.
 * - `params`: the dashboard's parameter engine paints and validates the
 *   declaration. `depends_on` is evaluated by the core's own rule language
 *   through the `form` artifact (`evaluateRule`), and a required parameter the
 *   draft hides does not block Apply.
 * - `result`: the normalized outcome message plus its `data` payload.
 *
 * The dialog never posts anything itself: Apply and Run call
 * `runner.submit(action, surface, args)`, and the runner closes the dialog when
 * the execution (and the declared refresh/result policy) is done.
 */

import { createEffect, createMemo, createSignal, Match, Switch } from "solid-js";

import { t, tOr } from "@/app/text";
import {
  buildParamLayout,
  paintedParams,
  validateParamValues,
  visibleParamNames,
  type ParamErrorCode,
} from "@/components/dashboard/param-layout";
import { Button } from "@/components/ui/button";
import { AppDialog } from "@/components/ui/dialog";
import { ariaBool } from "@/lib/aria";
import { evaluateRule, loadDesk, type RulesArtifact } from "@/lib/wasm";
import type { ActionDialogState, ActionRunner } from "@/lib/action-model";

import { ActionParams, actionArgs, defaultParamValues } from "./ActionParams";
import { ActionResult } from "./ActionResult";

export interface ActionDialogProps {
  /** The surface's runner; `dialog()` is the state this component paints. */
  runner: ActionRunner;
}

/** A parameter error code and the catalogue message it paints. */
const PARAM_ERROR_KEYS: Record<ParamErrorCode, string> = {
  required: "components.form.validation.required",
  number: "components.form.validation.number",
  json: "components.form.validation.json",
};

export function ActionDialog(props: ActionDialogProps) {
  const state = (): ActionDialogState | null => props.runner.dialog();
  const action = () => state()?.action;
  const params = () => action()?.params ?? [];

  /**
   * The runner owns the phase: accepting a confirmation calls `submit`, which
   * advances to `params` (or executes directly), and a later call replaces the
   * state with a result or closes it. The dialog never keeps a second mode.
   */
  const phase = (): ActionDialogState["mode"] | null => state()?.mode ?? null;
  const [values, setValues] = createSignal<Record<string, string>>({});
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const [activeTab, setActiveTab] = createSignal("");
  /** The core's rule engine, loaded on first use; `null` fails open. */
  const [rules, setRules] = createSignal<RulesArtifact | null>(null);

  /** Seed a fresh draft when the params phase opens. */
  createEffect(
    () => (phase() === "params" ? action() : undefined),
    (current) => {
      if (current === undefined) {
        return;
      }
      setValues(defaultParamValues(current.params));
      setErrors({});
      setActiveTab("");
    },
  );

  // Only a declaration with a condition pays for the artifact; while it loads
  // `evaluateRule(null, …)` fails open, so nothing is hidden by a slow module.
  createEffect(
    () =>
      params().some((param) => (param.depends_on ?? "").trim() !== "") &&
      rules() === null,
    (needs) => {
      if (!needs) {
        return;
      }
      void loadDesk("form").then((loaded) => {
        if (loaded.ok) {
          setRules(loaded.module);
        }
      });
    },
  );

  const visible = createMemo(() =>
    visibleParamNames(params(), values(), (expression, fieldsJson) =>
      evaluateRule(rules(), expression, fieldsJson),
    ),
  );

  const tabs = createMemo(() =>
    buildParamLayout(params(), (param) => visible().has(param.name)),
  );

  /** The active tab, falling back when a condition hides the selected one. */
  const tabKey = (): string => {
    const available = tabs();
    return available.some((tab) => tab.key === activeTab())
      ? activeTab()
      : (available[0]?.key ?? "");
  };

  const busy = (): boolean => {
    const current = action();
    return current === undefined ? false : props.runner.isBusy(current.name);
  };

  const label = (): string => {
    const declared = (action()?.label ?? "").trim();
    return declared !== "" ? declared : t("components.form.button.run");
  };

  const description = (): string | undefined => {
    const declared = (action()?.description ?? "").trim();
    return declared === "" ? undefined : declared;
  };

  const confirmMessage = (): string => {
    const declared = (action()?.confirmMessage ?? "").trim();
    return declared !== ""
      ? declared
      : tOr("components.actions.confirm_default", "Run “{label}”?", [
          ["label", label()],
        ]);
  };

  const resultMessage = (): string => {
    const declared = (state()?.outcome?.message ?? "").trim();
    return declared !== ""
      ? declared
      : t("components.form.action.ran", [["label", label()]]);
  };

  const setValue = (name: string, value: string): void => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (current[name] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[name];
      return next;
    });
  };

  const close = (): void => props.runner.closeDialog();

  const submit = (args: Record<string, string>): void => {
    const current = state();
    if (current === null) {
      return;
    }
    void props.runner.submit(current.action, current.surface, args);
  };

  /**
   * Confirm-mode accept. The runner decides what follows: it advances to the
   * parameter phase when the action declares parameters, and executes with the
   * empty args otherwise.
   */
  const accept = (): void => submit({});

  /**
   * Validate only the parameters the draft actually paints, so a required
   * field hidden by `depends_on` (or by its section) cannot block Apply.
   */
  const apply = (): void => {
    const codes = validateParamValues(paintedParams(tabs()), values());
    const nextErrors: Record<string, string> = {};
    for (const [name, code] of Object.entries(codes)) {
      nextErrors[name] = t(PARAM_ERROR_KEYS[code]);
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    submit(actionArgs(params(), values()));
  };

  return (
    <AppDialog
      open={state() !== null}
      title={label()}
      description={description()}
      onClose={close}
      class="sm:max-w-xl"
      footer={
        <Switch
          fallback={
            <Button variant="default" onClick={close}>
              {t("common.close")}
            </Button>
          }
        >
          <Match when={phase() === "confirm"}>
            <Button variant="outline" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={action()?.variant === "danger" ? "destructive" : "default"}
              disabled={busy()}
              onClick={accept}
            >
              {t("components.form.button.run")}
            </Button>
          </Match>
          <Match when={phase() === "params"}>
            <Button variant="outline" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button variant="default" disabled={busy()} onClick={apply}>
              {t("views.common.apply")}
            </Button>
          </Match>
        </Switch>
      }
    >
      <Switch>
        <Match when={phase() === "confirm"}>
          <p class="min-w-0 break-words text-sm">{confirmMessage()}</p>
        </Match>

        <Match when={phase() === "params"}>
          <div aria-busy={ariaBool(busy())}>
            <ActionParams
              tabs={tabs()}
              tabKey={tabKey()}
              onTabChange={setActiveTab}
              values={values()}
              errors={errors()}
              onChange={setValue}
            />
          </div>
        </Match>

        <Match when={phase() === "result"}>
          <ActionResult
            label={label()}
            message={resultMessage()}
            data={state()?.outcome?.data}
          />
        </Match>
      </Switch>
    </AppDialog>
  );
}

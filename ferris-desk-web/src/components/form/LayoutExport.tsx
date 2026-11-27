/**
 * "Export fixtures": write this DocType's customizations into a plugin world.
 *
 * A runtime customization lives in the database and does not travel with the
 * app that needed it. `POST /api/customization/{doctype}/export` copies it to
 * `plugins/<app>/customizations/<doctype>.json`, which `ferris migrate`
 * replays on a fresh deployment.
 *
 * Two scopes, because both are real workflows (the reference's
 * `topbar/export_dialog.rs`): export everything customized on this DocType (the
 * default, and what makes a world reproducible), or only the changes the user
 * ticked. The two kinds of change are mutually exclusive in one export; ticking
 * both is reported instead of silently dropping half the selection.
 */

import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createMemo, createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Input } from "@/components/ui/input";
import { t } from "@/app/text";
import { apiGet, apiRequest, errorText } from "@/lib/effects";

import { parseCustomization, type Customization } from "./api-types";

export interface LayoutExportProps {
  open: boolean;
  doctype: string;
  onClose: () => void;
  onNotify: (level: "info" | "success" | "warning" | "error", text: string) => void;
}

type Scope = "all" | "some";

interface PropertyKey {
  fieldname: string | null;
  property: string;
  value: string;
}

export function LayoutExport(props: LayoutExportProps) {
  const [app, setApp] = createSignal("");
  const [scope, setScope] = createSignal<Scope>("all");
  const [customization, setCustomization] = createSignal<Customization | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [pickedFields, setPickedFields] = createSignal<string[]>([]);
  const [pickedProperties, setPickedProperties] = createSignal<string[]>([]);
  const [exporting, setExporting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [written, setWritten] = createSignal<string | null>(null);

  const propertyKey = (setter: { fieldname?: string | null; property: string }): string =>
    `${setter.fieldname ?? ""}\u0000${setter.property}`;

  const properties = createMemo<PropertyKey[]>(() =>
    (customization()?.properties ?? []).map((setter) => ({
      fieldname: setter.fieldname,
      property: setter.property,
      value: setter.value,
    })),
  );

  createTrackedEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) {
          setApp("");
          setScope("all");
          setError(null);
          setWritten(null);
          setExporting(false);
          setPickedFields([]);
          setPickedProperties([]);
          return;
        }
        setError(null);
        setWritten(null);
        setPickedFields([]);
        setPickedProperties([]);
        setCustomization(null);
        setLoading(true);
        void (async () => {
          const outcome = await apiGet(
            `/api/customization/${encodeURIComponent(props.doctype)}`,
          );
          setLoading(false);
          if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
            setError(errorText(outcome, t("components.form.export.load_failed")));
            return;
          }
          setCustomization(parseCustomization(outcome.body));
        })();
      },
    ),
  );

  const toggle = (key: string, checked: boolean, which: "field" | "property") => {
    const setter = which === "field" ? setPickedFields : setPickedProperties;
    setter((current) =>
      checked
        ? current.includes(key)
          ? current
          : [...current, key]
        : current.filter((item) => item !== key),
    );
  };

  const scopeBody = ():
    | null
    | undefined
    | { Fields: string[] }
    | { Properties: Array<[string | null, string]> } => {
    if (scope() === "all") {
      return null;
    }
    const fields = pickedFields();
    const setters = pickedProperties();
    if (fields.length === 0 && setters.length === 0) {
      setError(t("components.form.export.pick_one"));
      return undefined;
    }
    if (fields.length > 0 && setters.length > 0) {
      setError(t("components.form.export.one_kind"));
      return undefined;
    }
    if (fields.length > 0) {
      return { Fields: fields };
    }
    return {
      Properties: properties()
        .filter((setter) => setters.includes(propertyKey(setter)))
        .map((setter) => [setter.fieldname, setter.property]),
    };
  };

  const run = async () => {
    const target = app().trim();
    if (target === "") {
      setError(t("components.form.export.app_required"));
      return;
    }
    setError(null);
    setWritten(null);
    const payloadScope = scopeBody();
    if (payloadScope === undefined) {
      return;
    }
    setExporting(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/customization/${encodeURIComponent(props.doctype)}/export`,
      body: { app: target, scope: payloadScope },
    });
    setExporting(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, t("components.form.export.export_failed")));
      return;
    }
    const path =
      outcome.body !== null &&
      typeof outcome.body === "object" &&
      !Array.isArray(outcome.body) &&
      typeof (outcome.body as { path?: unknown }).path === "string"
        ? (outcome.body as { path: string }).path
        : `${target}/customizations`;
    setWritten(path);
    props.onNotify(
      "success",
      t("components.form.export.success", [["path", path]]),
    );
  };

  const noChanges = () =>
    customization() !== null &&
    customization()!.fields.length === 0 &&
    customization()!.properties.length === 0;

  return (
    <Dialog
      open={props.open}
      title={t("components.form.menu.export_fixtures")}
      description={t("components.form.export.description", [
        ["doctype", props.doctype],
      ])}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="default"
            disabled={exporting() || loading()}
            onClick={() => void run()}
          >
            {exporting()
              ? t("components.form.export.exporting")
              : t("components.form.export.export")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <fieldset class="flex flex-col gap-2">
          <legend class="text-sm font-medium">{t("components.form.export.what")}</legend>
          <label class="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="export-scope"
              value="all"
              checked={scope() === "all"}
              onChange={() => setScope("all")}
            />
            {t("components.form.export.scope_all")}
          </label>
          <label class="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="export-scope"
              value="some"
              checked={scope() === "some"}
              onChange={() => setScope("some")}
            />
            {t("components.form.export.scope_some")}
          </label>
        </fieldset>

        <Show when={scope() === "some"}>
          <div class="flex max-h-64 flex-col gap-2 overflow-y-auto rounded-lg border p-2">
            <Show
              when={!loading()}
              fallback={
                <p class="px-2 py-3 text-sm text-muted-foreground">
                  {t("components.form.export.loading_changes")}
                </p>
              }
            >
              <Show
                when={!noChanges()}
                fallback={
                  <p class="px-2 py-3 text-sm text-muted-foreground">
                    {t("components.form.export.no_changes")}
                  </p>
                }
              >
                <div class="flex flex-col">
                  <span class="px-2 py-1 text-xs font-semibold text-muted-foreground">
                    {t("components.form.export.custom_fields")}
                  </span>
                  <For each={customization()?.fields ?? []}>
                    {(field) => (
                      <label class="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                        <Checkbox
                          checked={pickedFields().includes(field.fieldname)}
                          onChange={(event) =>
                            toggle(field.fieldname, event.currentTarget.checked, "field")
                          }
                        />
                        <span class="min-w-0">
                          <span class="block truncate">
                            {field.label !== undefined && field.label.trim() !== ""
                              ? field.label
                              : field.fieldname}
                          </span>
                          <span class="block truncate font-mono text-xs text-muted-foreground">
                            {field.fieldname}
                          </span>
                        </span>
                      </label>
                    )}
                  </For>
                </div>
                <div class="flex flex-col">
                  <span class="px-2 py-1 text-xs font-semibold text-muted-foreground">
                    {t("components.form.export.properties")}
                  </span>
                  <For each={properties()}>
                    {(setter) => {
                      const key = propertyKey(setter);
                      return (
                        <label class="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                          <Checkbox
                            checked={pickedProperties().includes(key)}
                            onChange={(event) =>
                              toggle(key, event.currentTarget.checked, "property")
                            }
                          />
                          <span class="min-w-0">
                            <span class="block truncate font-mono text-xs">
                              {setter.property} = {setter.value}
                            </span>
                            <span class="block truncate text-xs text-muted-foreground">
                              {setter.fieldname !== null && setter.fieldname !== ""
                                ? setter.fieldname
                                : t("components.form.export.doctype_level")}
                            </span>
                          </span>
                        </label>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </Show>
          </div>
        </Show>

        <label class="flex flex-col gap-1 text-xs font-medium">
          {t("components.form.export.app")}
          <Input
            type="text"
            value={app()}
            placeholder={t("components.form.export.app_placeholder")}
            onInput={(event) => setApp(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void run();
              }
            }}
          />
          <span class="font-normal text-muted-foreground">
            {t("components.form.export.world_hint")}
          </span>
        </label>

        <Show when={error()}>
          {(message) => (
            <p
              class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {message()}
            </p>
          )}
        </Show>
        <Show when={written()}>
          {(path) => (
            <p
              class="rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm text-success"
              role="status"
            >
              {t("components.form.export.written_to", [["path", path()]])}
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}

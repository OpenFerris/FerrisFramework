
import { ariaBool } from "@/lib/aria";
/**
 * `Link`, `Dynamic Link`, `Table MultiSelect` and the standard `tags` field.
 *
 * All four are thin adapters over `DocPicker` (`../DocPicker`), the universal
 * document picker: the debounce, the accessible listbox, the keyboard cursor
 * and the labels live there once. This module only translates the field's wire
 * shape — one name for `Link`, a JSON array of names for `Table MultiSelect`,
 * the comma-separated catalogue string for `tags` — into the picker's
 * `string[]` and back.
 *
 * A `Dynamic Link` reads its target from the field the metadata names; when
 * that field is empty the picker searches nothing and the input stays usable as
 * typed text, which is the reference's raw-name fallback.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { DocPicker } from "../DocPicker";
import { t } from "@/app/text";
import { Checkbox } from "@/components/ui/checkbox";
import {
  encodeJsonNameList,
  encodeNameList,
  joinTags,
  parseJsonNameList,
  parseNameList,
  splitTags,
} from "@/lib/form-layout";
import { fetchModuleNames } from "@/lib/module-catalogue";

import type { ControlProps } from "./types";

function targetOf(props: ControlProps): string {
  if (props.field.fieldtype === "Dynamic Link") {
    return props.field.options === null
      ? ""
      : props.ctx.fieldText(props.field.options).trim();
  }
  return (props.field.options ?? "").trim();
}

export function LinkControl(props: ControlProps) {
  const target = () => targetOf(props);
  const values = () => {
    const text = props.field.value.text.trim();
    return text === "" ? [] : [text];
  };
  // The server's generic Link placeholder is "Document name"; a Frappe Link
  // names the target instead. An explicit, non-generic placeholder still wins.
  const placeholder = (): string | undefined => {
    const declared = (props.field.placeholder ?? "").trim();
    return declared === "" || declared === t("components.form.field.document_placeholder")
      ? undefined
      : declared;
  };
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <DocPicker
        id={props.id}
        target={target()}
        values={values()}
        mode="single"
        filters={props.field.link_filters}
        placeholder={placeholder()}
        readOnly={props.readOnly}
        allowFreeText
        aria-invalid={ariaBool(props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        aria-describedby={props.describedBy}
        onChange={(next) => props.onText(next[0] ?? "")}
        onSelect={() => props.onBlur()}
      />
      <Show when={target() === ""}>
        <p class="text-xs text-muted-foreground">
          {t("components.form.field.link_unresolved")}
        </p>
      </Show>
    </div>
  );
}

/**
 * `Table MultiSelect`: a child table of `Link` rows, stored as a JSON array of
 * names.
 *
 * The parent field is a `Table`, so it declares no `link_filters` of its own;
 * the narrowing would live on the child table's `Link` field, which the parent
 * metadata does not carry. The picker therefore searches the child DocType
 * unfiltered — a declared exclusion, not a silently ignored property.
 */
export function MultiLinkControl(props: ControlProps) {
  return (
    <DocPicker
      id={props.id}
      target={(props.field.options ?? "").trim()}
      values={parseNameList(props.field.value.text)}
      mode="multiple"
      placeholder={(() => {
        const declared = (props.field.placeholder ?? "").trim();
        return declared === "" || declared === t("components.form.field.document_placeholder")
          ? undefined
          : declared;
      })()}
      readOnly={props.readOnly}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onChange={(next) => props.onText(encodeNameList(next))}
      onSelect={() => props.onBlur()}
    />
  );
}

/**
 * `User.roles`: a JSON array of Role names on the wire, but a multi-select in
 * the Desk. Frappe draws it as a table; the picker is the same interaction in
 * this schema and keeps the stored shape intact.
 */
export function RolesControl(props: ControlProps) {
  return (
    <DocPicker
      id={props.id}
      target="Role"
      values={parseNameList(props.field.value.text)}
      mode="multiple"
      resolveLabels={false}
      readOnly={props.readOnly}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onChange={(next) => props.onText(encodeNameList(next))}
      onSelect={() => props.onBlur()}
    />
  );
}

/**
 * `User.allow_modules`: a JSON array of module names, edited as a readable
 * checkbox list over the schema catalogue instead of a raw JSON textarea.
 *
 * Empty means "every module", which the hint states explicitly. Names already
 * in the document stay visible when the catalogue read fails or no longer
 * declares one, so opening and saving the form never silently drops a value.
 */
export function ModuleListControl(props: ControlProps) {
  const [catalogue, setCatalogue] = createSignal<string[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const selected = createMemo(() => parseJsonNameList(props.field.value.text));
  const options = createMemo(() => {
    const names = new Set([...catalogue(), ...selected()]);
    return [...names].sort((left, right) => left.localeCompare(right));
  });

  onSettled(() => {
    void (async () => {
      const names = await fetchModuleNames();
      setCatalogue(names ?? []);
      setFailed(names === null);
      setLoading(false);
    })();
  });

  const toggle = (name: string, checked: boolean): void => {
    const next = checked
      ? [...selected(), name]
      : selected().filter((entry) => entry !== name);
    props.onText(encodeJsonNameList([...new Set(next)]));
    props.onBlur();
  };

  return (
    <div class="flex min-w-0 flex-col gap-2" role="group" aria-describedby={props.describedBy}>
      <div class="max-h-64 min-w-0 overflow-y-auto rounded-lg border border-input bg-background p-1.5">
        <For each={options()}>
          {(name) => (
            <div class="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent">
              <Checkbox
                checked={selected().includes(name)}
                disabled={props.readOnly}
                aria-label={name}
                onCheckedChange={(checked) => toggle(name, checked)}
              />
              <span class="min-w-0 truncate">{name}</span>
            </div>
          )}
        </For>
        <Show when={options().length === 0}>
          <p class="px-1.5 py-1 text-sm text-muted-foreground">
            {loading()
              ? t("components.form.field.allow_modules_loading")
              : t("components.form.field.allow_modules_empty")}
          </p>
        </Show>
      </div>
      <Show when={failed() && !loading()}>
        <p class="text-xs text-warning" role="status">
          {t("components.form.field.allow_modules_catalogue_error")}
        </p>
      </Show>
      <p class="text-xs text-muted-foreground">
        {selected().length === 0
          ? t("components.form.field.allow_modules_all")
          : t("components.form.field.allow_modules_selected", [
              ["count", String(selected().length)],
            ])}
      </p>
    </div>
  );
}

/**
 * `Report.allowed_roles`: a JSON array of Role names on the wire, edited as a
 * role multi-select. `All` is a real value in the array (every authenticated
 * user) rather than a role, so it gets its own checkbox.
 */
export function ReportRolesControl(props: ControlProps) {
  const ALL = "All";
  const selected = createMemo(() => parseJsonNameList(props.field.value.text));
  const all = createMemo(() => selected().includes(ALL));
  const roles = createMemo(() => selected().filter((entry) => entry !== ALL));

  const setRoles = (next: string[]): void => {
    props.onText(encodeJsonNameList(all() ? [ALL, ...next] : next));
  };
  const toggleAll = (checked: boolean): void => {
    // Keep the explicit role choices: `All` widens the report, and unchecking
    // it must return the operator to the roles they had picked.
    props.onText(encodeJsonNameList(checked ? [ALL, ...roles()] : roles()));
    props.onBlur();
  };

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <DocPicker
        id={props.id}
        target="Role"
        values={roles()}
        mode="multiple"
        resolveLabels={false}
        readOnly={props.readOnly}
        aria-invalid={ariaBool(props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        aria-describedby={props.describedBy}
        onChange={setRoles}
        onSelect={() => props.onBlur()}
      />
      <div class="flex items-center gap-2 text-sm text-foreground">
        <Checkbox
          checked={all()}
          disabled={props.readOnly}
          aria-label={t("components.form.field.allowed_roles_all")}
          onCheckedChange={toggleAll}
        />
        <span>{t("components.form.field.allowed_roles_all")}</span>
      </div>
    </div>
  );
}

export function TagsControl(props: ControlProps) {
  return (
    <DocPicker
      id={props.id}
      target="Tag"
      values={splitTags(props.field.value.text)}
      mode="multiple"
      resolveLabels={false}
      placeholder={props.field.placeholder ?? t("components.form.field.tags_placeholder")}
      readOnly={props.readOnly}
      allowFreeText
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onChange={(next) => props.onText(joinTags(next))}
      onSelect={() => props.onBlur()}
    />
  );
}

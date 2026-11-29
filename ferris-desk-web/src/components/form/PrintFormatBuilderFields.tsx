/**
 * The draft half of the Print Format builder: the editable fields of a stored
 * `Print Format`, the inline validation and the save error.
 *
 * The rules themselves are pure (`lib/print-format-builder.ts`); this file only
 * labels them and paints the controls. It never talks to the network.
 */

import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { ariaBool } from "@/lib/aria";
import {
  PRINT_FORMAT_ENGINES,
  PRINT_FORMAT_ORIENTATIONS,
  PRINT_FORMAT_PAPERS,
  type PrintFormatDraft,
  type PrintFormatField,
  type PrintFormatIssue,
} from "@/lib/print-format-builder";
import type { PrintLetterhead, PrintPreset } from "@/lib/print";

export interface PrintFormatBuilderFieldsProps {
  draft: PrintFormatDraft;
  invalid: (field: PrintFormatField) => boolean;
  issues: readonly PrintFormatIssue[];
  saveAttempted: boolean;
  saveError: string | null;
  letterheads: readonly PrintLetterhead[];
  presets: readonly PrintPreset[];
  onUpdate: <K extends keyof PrintFormatDraft>(
    field: K,
    value: PrintFormatDraft[K],
  ) => void;
  onPreset: (preset: PrintPreset) => void;
}

function fieldLabel(field: PrintFormatField): string {
  switch (field) {
    case "formatName":
      return tOr("components.print.builder.field.format_name", "Format name");
    case "docType":
      return tOr("components.print.builder.field.doc_type", "Document type");
    case "template":
      return tOr("components.print.builder.field.template", "Template");
    case "parameters":
      return tOr(
        "components.print.builder.field.parameters",
        "Parameters (JSON object)",
      );
    case "sampleData":
      return tOr("components.print.builder.field.sample_data", "Sample data (JSON)");
    case "marginTop":
      return tOr("components.print.builder.field.margin_top", "Top margin (mm)");
    case "marginBottom":
      return tOr(
        "components.print.builder.field.margin_bottom",
        "Bottom margin (mm)",
      );
    case "marginLeft":
      return tOr("components.print.builder.field.margin_left", "Left margin (mm)");
    case "marginRight":
      return tOr(
        "components.print.builder.field.margin_right",
        "Right margin (mm)",
      );
    case "scale":
      return tOr("components.print.builder.field.scale", "Scale");
  }
}

function issueMessage(issue: PrintFormatIssue): string {
  if (issue.code === "required") {
    switch (issue.field) {
      case "formatName":
        return tOr(
          "components.print.builder.required.format_name",
          "Format name is required.",
        );
      case "docType":
        return tOr(
          "components.print.builder.required.doc_type",
          "Document type is required.",
        );
      default:
        return tOr(
          "components.print.builder.required.template",
          "Template is required.",
        );
    }
  }
  const field = fieldLabel(issue.field);
  switch (issue.code) {
    case "not_number":
      return tOr(
        "components.print.builder.not_number",
        "{field} must be a number.",
        [["field", field]],
      );
    case "not_positive":
      return tOr(
        "components.print.builder.not_positive",
        "Scale must be a positive number.",
      );
    case "invalid_json":
      return tOr(
        "components.print.builder.invalid_json",
        "{field} must be valid JSON.",
        [["field", field]],
      );
    case "not_object":
      return tOr(
        "components.print.builder.not_object",
        "Parameters must be a JSON object.",
      );
    case "not_structured":
      return tOr(
        "components.print.builder.not_structured",
        "Sample data must be a JSON object or an array.",
      );
  }
}

function engineLabel(engine: string): string {
  return engine === "Typst"
    ? tOr("components.print.builder.engine.typst", "Typst")
    : tOr("components.print.builder.engine.jinja", "Jinja");
}

function paperLabel(paper: string): string {
  switch (paper) {
    case "A3":
      return tOr("components.print.builder.paper.a3", "A3");
    case "A5":
      return tOr("components.print.builder.paper.a5", "A5");
    case "Letter":
      return tOr("components.print.builder.paper.letter", "Letter");
    case "Legal":
      return tOr("components.print.builder.paper.legal", "Legal");
    case "Tabloid":
      return tOr("components.print.builder.paper.tabloid", "Tabloid");
    default:
      return tOr("components.print.builder.paper.a4", "A4");
  }
}

function orientationLabel(orientation: string): string {
  return orientation === "Landscape"
    ? tOr("components.print.builder.orientation.landscape", "Landscape")
    : tOr("components.print.builder.orientation.portrait", "Portrait");
}

/** A label + control pair. The label wraps the control, so no `for` is needed. */
function Field(props: { label: string; hint?: string; children: JSX.Element }) {
  return (
    <label class="flex min-w-0 flex-col gap-1.5 text-sm">
      <span class="font-medium">{props.label}</span>
      {props.children}
      <Show when={props.hint}>
        {(hint) => <span class="text-xs text-muted-foreground">{hint()}</span>}
      </Show>
    </label>
  );
}

const MARGIN_FIELDS = [
  {
    field: "marginTop",
    key: "components.print.builder.field.margin_top",
    fallback: "Top margin (mm)",
  },
  {
    field: "marginBottom",
    key: "components.print.builder.field.margin_bottom",
    fallback: "Bottom margin (mm)",
  },
  {
    field: "marginLeft",
    key: "components.print.builder.field.margin_left",
    fallback: "Left margin (mm)",
  },
  {
    field: "marginRight",
    key: "components.print.builder.field.margin_right",
    fallback: "Right margin (mm)",
  },
] as const;

export function PrintFormatBuilderFields(props: PrintFormatBuilderFieldsProps) {
  return (
    <div class="flex min-w-0 flex-col gap-5">
      <section class="flex min-w-0 flex-col gap-4">
        <h3 class="text-sm font-semibold">
          {tOr("components.print.builder.section.identity", "Format")}
        </h3>
        <Field label={fieldLabel("formatName")}>
          <Input
            value={props.draft.formatName}
            autocomplete="off"
            aria-invalid={ariaBool(props.invalid("formatName"))}
            onInput={(event) =>
              props.onUpdate("formatName", event.currentTarget.value)
            }
          />
        </Field>
        <Field label={fieldLabel("docType")}>
          <Input
            value={props.draft.docType}
            autocomplete="off"
            aria-invalid={ariaBool(props.invalid("docType"))}
            onInput={(event) =>
              props.onUpdate("docType", event.currentTarget.value)
            }
          />
        </Field>
        <Field
          label={tOr("components.print.builder.field.description", "Description")}
        >
          <Input
            value={props.draft.description}
            autocomplete="off"
            onInput={(event) =>
              props.onUpdate("description", event.currentTarget.value)
            }
          />
        </Field>
        <Field
          label={tOr(
            "components.print.builder.field.engine",
            "Template engine",
          )}
        >
          <Select
            class="w-full"
            value={props.draft.engine}
            onChange={(event) =>
              props.onUpdate("engine", event.currentTarget.value)
            }
          >
            <For each={PRINT_FORMAT_ENGINES}>
              {(engine) => <option value={engine}>{engineLabel(engine)}</option>}
            </For>
          </Select>
        </Field>
        <Field
          label={tOr("components.print.builder.field.letterhead", "Letterhead")}
          hint={tOr(
            "components.print.builder.hint.letterhead",
            "Header, footer and logo painted around the page. Empty uses Print Settings or the default Letterhead.",
          )}
        >
          <Select
            class="w-full"
            value={props.draft.letterhead}
            onChange={(event) =>
              props.onUpdate("letterhead", event.currentTarget.value)
            }
          >
            <option value="">
              {tOr(
                "components.print.builder.letterhead.default",
                "Install default",
              )}
            </option>
            <For each={props.letterheads}>
              {(head) => <option value={head.name}>{head.label}</option>}
            </For>
            <Show
              when={
                props.draft.letterhead !== "" &&
                !props.letterheads.some(
                  (head) => head.name === props.draft.letterhead,
                )
              }
            >
              <option value={props.draft.letterhead}>
                {props.draft.letterhead}
              </option>
            </Show>
          </Select>
        </Field>
        <Field
          label={tOr("components.print.builder.field.watermark", "Watermark")}
          hint={tOr(
            "components.print.builder.hint.watermark",
            "Default watermark of this layout. A print request may override it.",
          )}
        >
          <Input
            value={props.draft.watermark}
            autocomplete="off"
            placeholder={tOr(
              "components.print.builder.placeholder.watermark",
              "No watermark",
            )}
            onInput={(event) =>
              props.onUpdate("watermark", event.currentTarget.value)
            }
          />
        </Field>
      </section>

      <section class="flex min-w-0 flex-col gap-4">
        <h3 class="text-sm font-semibold">
          {tOr(
            "components.print.builder.section.template",
            "Template and data",
          )}
        </h3>
        <Field
          label={tOr("components.print.builder.field.preset", "Style preset")}
          hint={tOr(
            "components.print.builder.hint.preset",
            "Copies a builtin layout into the template. Edit it afterwards.",
          )}
        >
          <Select
            class="w-full"
            value=""
            disabled={props.presets.length === 0}
            onChange={(event) => {
              const preset = props.presets.find(
                (entry) => entry.id === event.currentTarget.value,
              );
              if (preset !== undefined) {
                props.onPreset(preset);
              }
              // The control is a catalogue picker, not a stored field: after
              // applying a preset it goes back to its placeholder.
              event.currentTarget.value = "";
            }}
          >
            <option value="">
              {tOr(
                "components.print.builder.preset.none",
                "Choose a style…",
              )}
            </option>
            <For each={props.presets}>
              {(preset) => <option value={preset.id}>{preset.name}</option>}
            </For>
          </Select>
        </Field>
        <Field
          label={fieldLabel("template")}
          hint={tOr(
            "components.print.builder.hint.template",
            "Typst source, or Jinja that renders Typst.",
          )}
        >
          <Textarea
            code
            rows={14}
            spellcheck={false}
            value={props.draft.template}
            placeholder={tOr(
              "components.print.builder.placeholder.template",
              "Typst source, or Jinja that renders Typst",
            )}
            aria-invalid={ariaBool(props.invalid("template"))}
            onInput={(event) =>
              props.onUpdate("template", event.currentTarget.value)
            }
          />
        </Field>
        <Field
          label={tOr(
            "components.print.builder.field.template_dir",
            "Template folder",
          )}
          hint={tOr(
            "components.print.builder.hint.template_dir",
            "Relative folder under the print template root, for Jinja includes and Typst reads.",
          )}
        >
          <Input
            value={props.draft.templateDir}
            autocomplete="off"
            onInput={(event) =>
              props.onUpdate("templateDir", event.currentTarget.value)
            }
          />
        </Field>
        <Field
          label={fieldLabel("parameters")}
          hint={tOr(
            "components.print.builder.hint.parameters",
            "A JSON object exposed to the template as params.",
          )}
        >
          <Textarea
            code
            rows={6}
            spellcheck={false}
            value={props.draft.parameters}
            aria-invalid={ariaBool(props.invalid("parameters"))}
            onInput={(event) =>
              props.onUpdate("parameters", event.currentTarget.value)
            }
          />
        </Field>
        <Field
          label={fieldLabel("sampleData")}
          hint={tOr(
            "components.print.builder.hint.sample_data",
            "The document the preview renders. Leave empty to preview with an empty document.",
          )}
        >
          <Textarea
            code
            rows={6}
            spellcheck={false}
            value={props.draft.sampleData}
            aria-invalid={ariaBool(props.invalid("sampleData"))}
            onInput={(event) =>
              props.onUpdate("sampleData", event.currentTarget.value)
            }
          />
        </Field>
      </section>

      <section class="flex min-w-0 flex-col gap-4">
        <h3 class="text-sm font-semibold">
          {tOr("components.print.builder.section.page", "Page setup")}
        </h3>
        <div class="grid grid-cols-2 gap-3">
          <Field
            label={tOr(
              "components.print.builder.field.paper_size",
              "Paper size",
            )}
          >
            <Select
              class="w-full"
              value={props.draft.paperSize}
              onChange={(event) =>
                props.onUpdate("paperSize", event.currentTarget.value)
              }
            >
              <For each={PRINT_FORMAT_PAPERS}>
                {(paper) => (
                  <option value={paper}>{paperLabel(paper)}</option>
                )}
              </For>
            </Select>
          </Field>
          <Field
            label={tOr(
              "components.print.builder.field.orientation",
              "Orientation",
            )}
          >
            <Select
              class="w-full"
              value={props.draft.orientation}
              onChange={(event) =>
                props.onUpdate("orientation", event.currentTarget.value)
              }
            >
              <For each={PRINT_FORMAT_ORIENTATIONS}>
                {(orientation) => (
                  <option value={orientation}>
                    {orientationLabel(orientation)}
                  </option>
                )}
              </For>
            </Select>
          </Field>
          <For each={MARGIN_FIELDS}>
            {(entry) => (
              <Field label={tOr(entry.key, entry.fallback)}>
                <Input
                  type="number"
                  inputmode="decimal"
                  step="0.1"
                  value={props.draft[entry.field]}
                  aria-invalid={ariaBool(props.invalid(entry.field))}
                  onInput={(event) =>
                    props.onUpdate(entry.field, event.currentTarget.value)
                  }
                />
              </Field>
            )}
          </For>
          <Field label={fieldLabel("scale")}>
            <Input
              type="number"
              inputmode="decimal"
              step="0.1"
              value={props.draft.scale}
              aria-invalid={ariaBool(props.invalid("scale"))}
              onInput={(event) =>
                props.onUpdate("scale", event.currentTarget.value)
              }
            />
          </Field>
          <div class="flex items-end pb-1.5">
            <label class="flex items-center gap-2 text-sm">
              <Checkbox
                checked={props.draft.enabled}
                aria-label={tOr(
                  "components.print.builder.field.enabled",
                  "Enabled",
                )}
                onCheckedChange={(checked) =>
                  props.onUpdate("enabled", checked)
                }
              />
              <span>
                {tOr("components.print.builder.field.enabled", "Enabled")}
              </span>
            </label>
          </div>
        </div>
      </section>

      <Show when={props.saveAttempted && props.issues.length > 0}>
        <div
          class="flex flex-col gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          <p class="font-medium">
            {tOr(
              "components.print.builder.issues.title",
              "Fix these fields before saving:",
            )}
          </p>
          <ul class="list-disc pl-5">
            <For each={props.issues}>
              {(issue) => <li>{issueMessage(issue)}</li>}
            </For>
          </ul>
        </div>
      </Show>

      <Show when={props.saveError}>
        {(message) => (
          <div
            class="flex flex-col gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="font-medium">
              {tOr(
                "components.print.builder.save_failed",
                "The server refused the save:",
              )}
            </span>
            <span class="min-w-0 whitespace-pre-wrap break-words">
              {message()}
            </span>
          </div>
        )}
      </Show>
    </div>
  );
}

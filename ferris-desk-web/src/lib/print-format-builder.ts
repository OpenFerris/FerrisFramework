/**
 * The pure rules of the Print Format builder.
 *
 * `Print Format` is an ordinary DocType (`ferris-print/src/doctypes.rs`), so the
 * builder never owns a second model: it reads the stored row into a draft,
 * validates the required fields the form declares, and builds the two wire
 * shapes the server already accepts:
 *
 * - the inline preview body of `POST /api/print/preview/{doctype}`
 *   (`PreviewRequest` in `ferris-print/src/http/request.rs`);
 * - the `PUT /api/resource/Print Format/{name}` payload.
 *
 * JSON fields are edited as text but stored as objects/arrays, which is what
 * `validate_json` requires (`ferris-document/src/validation/rules.rs`); a
 * `parameters` value must additionally be an object because the renderer reads
 * it as a string-keyed map (`formats.rs::json_object`). Nothing here renders a
 * template: the server is the only renderer.
 */

import type { JsonValue } from "@/types/bridge";

import type { PrintOutput, PrintPreset } from "./print";

/** The engines the `Print Format` metadata offers. */
export const PRINT_FORMAT_ENGINES = ["Jinja", "Typst"] as const;

/** The paper sizes the `Print Format` metadata offers. */
export const PRINT_FORMAT_PAPERS = [
  "A3",
  "A4",
  "A5",
  "Letter",
  "Legal",
  "Tabloid",
] as const;

/** The orientations the `Print Format` metadata offers. */
export const PRINT_FORMAT_ORIENTATIONS = ["Portrait", "Landscape"] as const;

/** The editable shape of one stored `Print Format`. */
export interface PrintFormatDraft {
  formatName: string;
  docType: string;
  description: string;
  engine: string;
  template: string;
  templateDir: string;
  /** `Letterhead` link; empty = Print Settings or the default letterhead. */
  letterhead: string;
  /** Default watermark of the layout; empty = none. */
  watermark: string;
  /** JSON text; `parameters` is a JSON object. */
  parameters: string;
  /** JSON text; a sample document (object or array). */
  sampleData: string;
  paperSize: string;
  orientation: string;
  marginTop: string;
  marginBottom: string;
  marginLeft: string;
  marginRight: string;
  scale: string;
  enabled: boolean;
}

/** Fields a UI-side validation issue can name. */
export type PrintFormatField =
  | "formatName"
  | "docType"
  | "template"
  | "parameters"
  | "sampleData"
  | "marginTop"
  | "marginBottom"
  | "marginLeft"
  | "marginRight"
  | "scale";

export type PrintFormatIssueCode =
  | "required"
  | "not_number"
  | "not_positive"
  | "invalid_json"
  | "not_object"
  | "not_structured";

/** One `required`/number/JSON problem, mapped to a label by the view. */
export interface PrintFormatIssue {
  field: PrintFormatField;
  code: PrintFormatIssueCode;
}

type JsonObject = Record<string, JsonValue>;

type ParsedJson =
  | { kind: "empty" }
  | { kind: "valid"; value: unknown }
  | { kind: "invalid" };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A number column as text, with the DocType's default when absent. */
function numberText(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  const text = textOf(value).trim();
  return text === "" ? fallback : text;
}

/** JSON column as pretty text. A legacy JSON string is re-indented. */
function jsonText(value: unknown, fallback: string): string {
  if (value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return fallback;
    }
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return fallback;
  }
}

function booleanOf(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    const raw = value.trim().toLowerCase();
    if (raw === "1" || raw === "true" || raw === "t" || raw === "yes" || raw === "y") {
      return true;
    }
    if (raw === "0" || raw === "false" || raw === "f" || raw === "no" || raw === "n") {
      return false;
    }
  }
  return fallback;
}

/** The stored spelling of an enum, or the metadata default. */
function optionOf(
  value: string,
  options: readonly string[],
  fallback: string,
): string {
  const raw = value.trim();
  if (raw === "") {
    return fallback;
  }
  return (
    options.find((option) => option.toLowerCase() === raw.toLowerCase()) ?? fallback
  );
}

/** `Typst`/`Server` and `Jinja`/`Jinja2` are the spellings the server parses. */
function engineOf(value: unknown): string {
  const raw = textOf(value).trim().toLowerCase();
  if (raw === "typst" || raw === "server") {
    return "Typst";
  }
  if (raw === "jinja" || raw === "jinja2" || raw === "minijinja") {
    return "Jinja";
  }
  // The DocType's own default (`FieldMeta::select(...).default_value("Jinja")`).
  return "Jinja";
}

/**
 * Project a stored document (or a save payload, which uses the same keys) onto
 * the builder draft. Missing values keep the DocType's defaults so an empty
 * row is still usable.
 */
export function readPrintFormatDraft(doc: unknown): PrintFormatDraft {
  const record = asRecord(doc) ?? {};
  const legacyEngine =
    textOf(record.engine).trim() === ""
      ? record.print_format_type
      : record.engine;
  return {
    formatName: textOf(record.format_name) || textOf(record.name),
    docType: textOf(record.doc_type),
    description: textOf(record.description),
    engine: engineOf(legacyEngine),
    template: textOf(record.template),
    templateDir: textOf(record.template_dir),
    letterhead: textOf(record.letterhead),
    watermark: textOf(record.watermark),
    parameters: jsonText(record.parameters, "{}"),
    sampleData: jsonText(record.sample_data, "{}"),
    paperSize: optionOf(
      textOf(record.paper_size),
      PRINT_FORMAT_PAPERS,
      "A4",
    ),
    orientation: optionOf(
      textOf(record.orientation),
      PRINT_FORMAT_ORIENTATIONS,
      "Portrait",
    ),
    marginTop: numberText(record.margin_top, "20"),
    marginBottom: numberText(record.margin_bottom, "20"),
    marginLeft: numberText(record.margin_left, "20"),
    marginRight: numberText(record.margin_right, "20"),
    scale: numberText(record.scale, "1"),
    enabled: booleanOf(record.enabled, true),
  };
}

function parseJson(text: string): ParsedJson {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { kind: "empty" };
  }
  try {
    return { kind: "valid", value: JSON.parse(trimmed) as unknown };
  } catch {
    return { kind: "invalid" };
  }
}

function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function isStructured(value: unknown): boolean {
  return Array.isArray(value) || asRecord(value) !== null;
}

/** The validation the metadata already declares: required fields and JSON shape. */
export function validatePrintFormatDraft(
  draft: PrintFormatDraft,
): PrintFormatIssue[] {
  const issues: PrintFormatIssue[] = [];

  if (draft.formatName.trim() === "") {
    issues.push({ field: "formatName", code: "required" });
  }
  if (draft.docType.trim() === "") {
    issues.push({ field: "docType", code: "required" });
  }
  if (draft.template.trim() === "") {
    issues.push({ field: "template", code: "required" });
  }

  const parameters = parseJson(draft.parameters);
  if (parameters.kind === "invalid") {
    issues.push({ field: "parameters", code: "invalid_json" });
  } else if (
    parameters.kind === "valid" &&
    asRecord(parameters.value) === null
  ) {
    issues.push({ field: "parameters", code: "not_object" });
  }

  const sample = parseJson(draft.sampleData);
  if (sample.kind === "invalid") {
    issues.push({ field: "sampleData", code: "invalid_json" });
  } else if (sample.kind === "valid" && !isStructured(sample.value)) {
    issues.push({ field: "sampleData", code: "not_structured" });
  }

  for (const [field, value] of [
    ["marginTop", draft.marginTop],
    ["marginBottom", draft.marginBottom],
    ["marginLeft", draft.marginLeft],
    ["marginRight", draft.marginRight],
  ] as const) {
    if (parseNumber(value) === null) {
      issues.push({ field, code: "not_number" });
    }
  }

  const scale = parseNumber(draft.scale);
  if (scale === null) {
    issues.push({ field: "scale", code: "not_number" });
  } else if (scale <= 0) {
    issues.push({ field: "scale", code: "not_positive" });
  }

  return issues;
}

function parsedParameters(draft: PrintFormatDraft): JsonObject | null {
  const parsed = parseJson(draft.parameters);
  if (parsed.kind === "empty") {
    return {};
  }
  return parsed.kind === "valid" ? asRecord(parsed.value) as JsonObject | null : null;
}

function parsedSample(draft: PrintFormatDraft): JsonValue | null {
  const parsed = parseJson(draft.sampleData);
  if (parsed.kind === "empty") {
    return {};
  }
  return parsed.kind === "valid" && isStructured(parsed.value)
    ? (parsed.value as JsonValue)
    : null;
}

function parsedMargins(draft: PrintFormatDraft): Record<string, number> | null {
  const top = parseNumber(draft.marginTop);
  const bottom = parseNumber(draft.marginBottom);
  const left = parseNumber(draft.marginLeft);
  const right = parseNumber(draft.marginRight);
  if (top === null || bottom === null || left === null || right === null) {
    return null;
  }
  return { top, bottom, left, right };
}

export interface PrintFormatPreviewBuild {
  /** The body of `POST /api/print/preview/{doctype}`. */
  body: JsonObject;
  issues: PrintFormatIssue[];
}

/**
 * The inline preview body. `template`/`engine`/`data` are the fields the
 * visual editor sends before saving (`PreviewRequest`); `params`, page setup
 * and scale mirror the stored format so the draft previews with its own
 * geometry instead of the install defaults.
 */
export function buildPrintFormatPreviewPayload(
  draft: PrintFormatDraft,
  output: PrintOutput = "pdf",
): PrintFormatPreviewBuild {
  const body: JsonObject = {
    format: output,
    engine: engineOf(draft.engine).toLowerCase(),
    template: draft.template,
    paper_size: draft.paperSize,
    orientation: draft.orientation,
  };

  const templateDir = draft.templateDir.trim();
  if (templateDir !== "") {
    body.template_dir = templateDir;
  }

  const watermark = draft.watermark.trim();
  if (watermark !== "") {
    body.watermark = watermark;
  }
  const letterhead = draft.letterhead.trim();
  if (letterhead !== "") {
    body.letterhead = letterhead;
  }

  body.params = parsedParameters(draft) ?? {};
  body.data = parsedSample(draft) ?? {};

  const margins = parsedMargins(draft);
  if (margins !== null) {
    body.margins = margins;
  }
  const scale = parseNumber(draft.scale);
  if (scale !== null && scale > 0) {
    body.scale = scale;
  }

  return { body, issues: validatePrintFormatDraft(draft) };
}

/**
 * The stored-format preview body: `print_format` selects the saved row and the
 * server resolves its own template, sample data and geometry. Mutually
 * exclusive with an inline `template` (`preview.rs` rejects both).
 */
export function buildStoredPrintFormatPreviewPayload(
  name: string,
  output: PrintOutput = "pdf",
): JsonObject {
  return { format: output, print_format: name.trim() };
}

export type PrintFormatSaveBuild =
  | { ok: true; payload: Record<string, JsonValue> }
  | { ok: false; issues: PrintFormatIssue[] };

/**
 * The `PUT /api/resource/Print Format/{name}` payload.
 *
 * Every field is sent, so a cleared value (a removed description or an empty
 * `template_dir`) reaches the server instead of being mistaken for "unchanged".
 * JSON columns are objects, never their editor text: `validate_json` accepts an
 * object or an array and rejects the string.
 */
export function buildPrintFormatSavePayload(
  draft: PrintFormatDraft,
): PrintFormatSaveBuild {
  const issues = validatePrintFormatDraft(draft);
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const margins = parsedMargins(draft);
  return {
    ok: true,
    payload: {
      format_name: draft.formatName.trim(),
      doc_type: draft.docType.trim(),
      description: draft.description,
      engine: engineOf(draft.engine),
      template: draft.template,
      template_dir: draft.templateDir.trim(),
      letterhead: draft.letterhead.trim(),
      watermark: draft.watermark.trim(),
      parameters: parsedParameters(draft) ?? {},
      sample_data: parsedSample(draft) ?? {},
      paper_size: draft.paperSize,
      orientation: draft.orientation,
      margin_top: margins?.top ?? 20,
      margin_bottom: margins?.bottom ?? 20,
      margin_left: margins?.left ?? 20,
      margin_right: margins?.right ?? 20,
      scale: parseNumber(draft.scale) ?? 1,
      enabled: draft.enabled,
    },
  };
}

/**
 * Copy a preset's source and engine into the draft.
 *
 * The catalogue is metadata: choosing a style writes its Typst source into the
 * `template` field, which is the only thing the server renders. Editing it
 * afterwards is expected.
 */
export function applyPrintPreset(
  draft: PrintFormatDraft,
  preset: PrintPreset,
): PrintFormatDraft {
  return {
    ...draft,
    engine: engineOf(preset.engine),
    template: preset.source,
  };
}

/**
 * Whether the draft would write anything different from `baseline`.
 *
 * An invalid draft counts as changed: the editor is holding text the stored row
 * does not contain, even when it cannot be saved yet.
 */
export function hasPrintFormatChanges(
  draft: PrintFormatDraft,
  baseline: PrintFormatDraft,
): boolean {
  const current = buildPrintFormatSavePayload(draft);
  if (!current.ok) {
    return true;
  }
  const previous = buildPrintFormatSavePayload(baseline);
  if (!previous.ok) {
    return true;
  }
  return JSON.stringify(current.payload) !== JSON.stringify(previous.payload);
}

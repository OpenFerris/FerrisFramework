/**
 * The builder rules: reading a stored row, the required-field validation, the
 * exact preview body and the exact save payload. The transport is exercised
 * against a running bench, not here.
 */

import { describe, expect, it } from "vitest";

import {
  applyPrintPreset,
  buildPrintFormatPreviewPayload,
  buildPrintFormatSavePayload,
  buildStoredPrintFormatPreviewPayload,
  hasPrintFormatChanges,
  readPrintFormatDraft,
  validatePrintFormatDraft,
  type PrintFormatDraft,
} from "./print-format-builder";
import type { PrintPreset } from "./print";

const stored = {
  name: "Invoice A",
  format_name: "Invoice A",
  doc_type: "Sales Invoice",
  description: "The official invoice",
  engine: "Jinja",
  template: "{{ doc.name }}",
  template_dir: "invoices",
  letterhead: "ACME",
  watermark: "DRAFT",
  parameters: { accent: "#000", compact: true },
  sample_data: { name: "INV-001", grand_total: 42 },
  paper_size: "Letter",
  orientation: "Landscape",
  margin_top: 10,
  margin_bottom: 11,
  margin_left: 12,
  margin_right: 13,
  scale: 0.9,
  enabled: false,
};

const draft: PrintFormatDraft = {
  formatName: "Invoice A",
  docType: "Sales Invoice",
  description: "The official invoice",
  engine: "Jinja",
  template: "{{ doc.name }}",
  templateDir: "invoices",
  letterhead: "ACME",
  watermark: "DRAFT",
  parameters: '{\n  "accent": "#000",\n  "compact": true\n}',
  sampleData: '{\n  "name": "INV-001",\n  "grand_total": 42\n}',
  paperSize: "Letter",
  orientation: "Landscape",
  marginTop: "10",
  marginBottom: "11",
  marginLeft: "12",
  marginRight: "13",
  scale: "0.9",
  enabled: false,
};

describe("readPrintFormatDraft", () => {
  it("reads every stored field", () => {
    expect(readPrintFormatDraft(stored)).toEqual(draft);
  });

  it("keeps the DocType defaults when the row is empty", () => {
    expect(readPrintFormatDraft(null)).toEqual({
      formatName: "",
      docType: "",
      description: "",
      engine: "Jinja",
      template: "",
      templateDir: "",
      letterhead: "",
      watermark: "",
      parameters: "{}",
      sampleData: "{}",
      paperSize: "A4",
      orientation: "Portrait",
      marginTop: "20",
      marginBottom: "20",
      marginLeft: "20",
      marginRight: "20",
      scale: "1",
      enabled: true,
    });
  });

  it("maps the legacy engine spelling and the document name", () => {
    const legacy = readPrintFormatDraft({
      name: "Legacy",
      print_format_type: "Server",
      enabled: "0",
      paper_size: "a4",
    });

    expect(legacy.formatName).toBe("Legacy");
    expect(legacy.engine).toBe("Typst");
    expect(legacy.enabled).toBe(false);
    expect(legacy.paperSize).toBe("A4");
  });

  it("re-indents a JSON field stored as text", () => {
    const row = readPrintFormatDraft({
      parameters: '{"a":1}',
      sample_data: '{"name":"X"}',
    });

    expect(row.parameters).toBe('{\n  "a": 1\n}');
    expect(row.sampleData).toBe('{\n  "name": "X"\n}');
  });
});

describe("validatePrintFormatDraft", () => {
  it("accepts a complete draft", () => {
    expect(validatePrintFormatDraft(draft)).toEqual([]);
  });

  it("requires the three fields the metadata marks required", () => {
    const issues = validatePrintFormatDraft({
      ...draft,
      formatName: "   ",
      docType: "",
      template: "",
    });

    expect(issues).toEqual([
      { field: "formatName", code: "required" },
      { field: "docType", code: "required" },
      { field: "template", code: "required" },
    ]);
  });

  it("rejects malformed JSON and a parameters value that is not an object", () => {
    expect(
      validatePrintFormatDraft({ ...draft, parameters: "{", sampleData: "[" }),
    ).toEqual([
      { field: "parameters", code: "invalid_json" },
      { field: "sampleData", code: "invalid_json" },
    ]);

    expect(validatePrintFormatDraft({ ...draft, parameters: "[1, 2]" })).toEqual([
      { field: "parameters", code: "not_object" },
    ]);
    expect(validatePrintFormatDraft({ ...draft, sampleData: "42" })).toEqual([
      { field: "sampleData", code: "not_structured" },
    ]);
  });

  it("rejects a non-numeric margin and a non-positive scale", () => {
    expect(
      validatePrintFormatDraft({
        ...draft,
        marginTop: "",
        marginLeft: "wide",
        scale: "0",
      }),
    ).toEqual([
      { field: "marginTop", code: "not_number" },
      { field: "marginLeft", code: "not_number" },
      { field: "scale", code: "not_positive" },
    ]);
  });

  it("treats an empty JSON editor as an empty object", () => {
    expect(
      validatePrintFormatDraft({ ...draft, parameters: " ", sampleData: "" }),
    ).toEqual([]);
  });
});

describe("buildPrintFormatPreviewPayload", () => {
  it("sends the inline template, engine, sample data, params and geometry", () => {
    const { body, issues } = buildPrintFormatPreviewPayload(draft);

    expect(issues).toEqual([]);
    expect(body).toEqual({
      format: "pdf",
      engine: "jinja",
      template: "{{ doc.name }}",
      template_dir: "invoices",
      watermark: "DRAFT",
      letterhead: "ACME",
      paper_size: "Letter",
      orientation: "Landscape",
      params: { accent: "#000", compact: true },
      data: { name: "INV-001", grand_total: 42 },
      margins: { top: 10, bottom: 11, left: 12, right: 13 },
      scale: 0.9,
    });
  });

  it("omits an empty template folder and uses empty JSON defaults", () => {
    const { body } = buildPrintFormatPreviewPayload({
      ...draft,
      engine: "Typst",
      templateDir: "  ",
      letterhead: "",
      watermark: " ",
      parameters: "",
      sampleData: "",
      marginTop: "not a number",
      scale: "-1",
    });

    expect(body).toEqual({
      format: "pdf",
      engine: "typst",
      template: "{{ doc.name }}",
      paper_size: "Letter",
      orientation: "Landscape",
      params: {},
      data: {},
    });
  });

  it("honours the HTML output", () => {
    expect(buildPrintFormatPreviewPayload(draft, "html").body.format).toBe(
      "html",
    );
  });
});

describe("buildStoredPrintFormatPreviewPayload", () => {
  it("names the stored row and never sends an inline template", () => {
    expect(buildStoredPrintFormatPreviewPayload(" Invoice A ")).toEqual({
      format: "pdf",
      print_format: "Invoice A",
    });
    expect(buildStoredPrintFormatPreviewPayload("Invoice A", "html")).toEqual({
      format: "html",
      print_format: "Invoice A",
    });
  });
});

describe("buildPrintFormatSavePayload", () => {
  it("sends every field with JSON columns as objects and numbers as numbers", () => {
    expect(buildPrintFormatSavePayload(draft)).toEqual({
      ok: true,
      payload: {
        format_name: "Invoice A",
        doc_type: "Sales Invoice",
        description: "The official invoice",
        engine: "Jinja",
        template: "{{ doc.name }}",
        template_dir: "invoices",
        letterhead: "ACME",
        watermark: "DRAFT",
        parameters: { accent: "#000", compact: true },
        sample_data: { name: "INV-001", grand_total: 42 },
        paper_size: "Letter",
        orientation: "Landscape",
        margin_top: 10,
        margin_bottom: 11,
        margin_left: 12,
        margin_right: 13,
        scale: 0.9,
        enabled: false,
      },
    });
  });

  it("clears a field instead of omitting it", () => {
    const built = buildPrintFormatSavePayload({
      ...draft,
      description: "",
      templateDir: "",
      letterhead: "",
      watermark: "",
      parameters: "",
      sampleData: "",
    });

    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.payload.description).toBe("");
      expect(built.payload.template_dir).toBe("");
      expect(built.payload.letterhead).toBe("");
      expect(built.payload.watermark).toBe("");
      expect(built.payload.parameters).toEqual({});
      expect(built.payload.sample_data).toEqual({});
    }
  });

  it("refuses to build a payload the server would reject", () => {
    const built = buildPrintFormatSavePayload({ ...draft, template: "" });

    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(built.issues).toContainEqual({
        field: "template",
        code: "required",
      });
    }
  });
});

describe("applyPrintPreset", () => {
  const preset: PrintPreset = {
    id: "invoice",
    name: "Invoice",
    description: "Invoice layout",
    engine: "typst",
    source: "#text[Invoice]",
  };

  it("copies the source and the engine without touching the rest", () => {
    const applied = applyPrintPreset(draft, preset);
    expect(applied.template).toBe("#text[Invoice]");
    expect(applied.engine).toBe("Typst");
    expect(applied.formatName).toBe(draft.formatName);
    expect(applied.letterhead).toBe("ACME");
  });
});

describe("hasPrintFormatChanges", () => {  it("is false after reading the stored row back into a draft", () => {
    expect(hasPrintFormatChanges(readPrintFormatDraft(stored), draft)).toBe(
      false,
    );
  });

  it("detects an edit to a field the payload sends", () => {
    expect(hasPrintFormatChanges({ ...draft, scale: "1" }, draft)).toBe(true);
    expect(
      hasPrintFormatChanges({ ...draft, enabled: true }, draft),
    ).toBe(true);
    expect(
      hasPrintFormatChanges({ ...draft, watermark: "COPY" }, draft),
    ).toBe(true);
    expect(
      hasPrintFormatChanges({ ...draft, letterhead: "Other" }, draft),
    ).toBe(true);
  });

  it("counts an invalid draft as changed", () => {
    expect(hasPrintFormatChanges({ ...draft, parameters: "{" }, draft)).toBe(
      true,
    );
  });
});

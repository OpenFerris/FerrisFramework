/**
 * The print rules the dialog relies on: the wire list, the default selection
 * and the exact request body. The fetch itself is exercised against the
 * running bench, not here.
 */

import { describe, expect, it } from "vitest";

import type { JsonValue } from "@/types/bridge";

import {
  BUILTIN_PRINT_FORMAT,
  buildPreviewRequest,
  buildPrintRequest,
  defaultFormatName,
  invalidStoredFormats,
  isBuiltinFormat,
  isPrintOutput,
  parsePrintFormats,
  parsePrintLetterheads,
  parsePrintPresets,
  printFilename,
  sortLetterheads,
  usableStoredFormats,
} from "./print";

const response = [
  {
    name: "Invoice A",
    format_name: "Invoice A",
    source: "db",
    engine: "jinja",
    enabled: true,
    valid: true,
    description: "The official invoice",
  },
  {
    name: "Broken",
    format_name: "Broken",
    source: "db",
    engine: "typst",
    enabled: true,
    valid: false,
    error: "print format `Broken` has no template",
  },
  {
    name: "Off",
    format_name: "Off",
    source: "db",
    engine: "typst",
    enabled: false,
    valid: true,
  },
  {
    name: "builtin",
    format_name: "builtin",
    source: "builtin",
    engine: "typst",
    enabled: true,
    valid: true,
    description: "Generic two-column table of the document's fields",
  },
];

describe("parsePrintFormats", () => {
  it("keeps the server's order and normalizes the optional fields", () => {
    const formats = parsePrintFormats(response);

    expect(formats).toHaveLength(4);
    expect(formats[0]).toEqual({
      name: "Invoice A",
      formatName: "Invoice A",
      source: "db",
      engine: "jinja",
      enabled: true,
      valid: true,
      description: "The official invoice",
      letterhead: "",
      watermark: "",
      error: null,
    });
    expect(formats[1]?.valid).toBe(false);
    expect(formats[1]?.error).toBe("print format `Broken` has no template");
    expect(formats[2]?.enabled).toBe(false);
    expect(formats[3]?.source).toBe("builtin");
  });

  it("drops entries that cannot name a format", () => {
    const formats = parsePrintFormats([
      null,
      "builtin",
      [],
      {},
      { name: "   " },
      { name: "Ok" },
    ]);

    expect(formats).toEqual([
      {
        name: "Ok",
        formatName: "Ok",
        source: "db",
        engine: "",
        enabled: true,
        valid: true,
        description: "",
        letterhead: "",
        watermark: "",
        error: null,
      },
    ]);
  });

  it("returns an empty list for a body that is not an array", () => {
    expect(parsePrintFormats(null)).toEqual([]);
    expect(parsePrintFormats({ name: "builtin" })).toEqual([]);
  });
});

describe("usableStoredFormats", () => {
  it("keeps only enabled, valid stored rows", () => {
    const usable = usableStoredFormats(parsePrintFormats(response));

    expect(usable.map((entry) => entry.name)).toEqual(["Invoice A"]);
    expect(usable.every((entry) => !isBuiltinFormat(entry))).toBe(true);
  });

  it("reports disabled and rejected rows separately", () => {
    const invalid = invalidStoredFormats(parsePrintFormats(response));

    expect(invalid.map((entry) => entry.name)).toEqual(["Broken", "Off"]);
  });
});

describe("defaultFormatName", () => {
  it("picks the first usable stored format, like the document endpoint", () => {
    expect(defaultFormatName(parsePrintFormats(response))).toBe("Invoice A");
  });

  it("falls back to the builtin when nothing is usable", () => {
    expect(defaultFormatName([])).toBe(BUILTIN_PRINT_FORMAT);
    expect(defaultFormatName(parsePrintFormats(response.slice(1)))).toBe(
      BUILTIN_PRINT_FORMAT,
    );
  });
});

describe("buildPrintRequest", () => {
  it("always sends the output and the chosen format", () => {
    expect(
      buildPrintRequest({
        format: "pdf",
        printFormat: "builtin",
        paperSize: "",
        orientation: "",
      }),
    ).toEqual({ format: "pdf", print_format: "builtin" });
  });

  it("maps paper and orientation and omits the format defaults", () => {
    expect(
      buildPrintRequest({
        format: "html",
        printFormat: "Invoice A",
        paperSize: "letter",
        orientation: "landscape",
      }),
    ).toEqual({
      format: "html",
      print_format: "Invoice A",
      paper_size: "letter",
      orientation: "landscape",
    });
  });

  it("sends the watermark and the letterhead only when they are set", () => {
    expect(
      buildPrintRequest({
        format: "pdf",
        printFormat: "Invoice A",
        paperSize: "",
        orientation: "",
        watermark: "  DRAFT  ",
        letterhead: "ACME",
      }),
    ).toEqual({
      format: "pdf",
      print_format: "Invoice A",
      watermark: "DRAFT",
      letterhead: "ACME",
    });

    expect(
      buildPrintRequest({
        format: "pdf",
        printFormat: "builtin",
        paperSize: "",
        orientation: "",
        watermark: "   ",
        letterhead: "",
      }),
    ).toEqual({ format: "pdf", print_format: "builtin" });
  });
});

describe("buildPreviewRequest", () => {
  const selection = {
    format: "pdf" as const,
    printFormat: "builtin",
    paperSize: "" as const,
    orientation: "" as const,
  };

  it("forwards a real document as the sample data", () => {
    const data: JsonValue = { name: "INV-001", grand_total: 42 };

    expect(buildPreviewRequest(selection, data)).toEqual({
      format: "pdf",
      print_format: "builtin",
      data,
    });
  });

  it("leaves the format's own sample data in charge for a null or array", () => {
    expect(buildPreviewRequest(selection, null)).not.toHaveProperty("data");
    expect(buildPreviewRequest(selection, [1, 2])).not.toHaveProperty("data");
    expect(buildPreviewRequest(selection, undefined)).not.toHaveProperty("data");
  });
});

describe("printFilename", () => {
  it("uses the output extension and makes path separators harmless", () => {
    expect(printFilename("Sales Invoice", "INV/001", "pdf")).toBe(
      "Sales_Invoice-INV_001.pdf",
    );
    expect(printFilename("Note", "hello", "html")).toBe("Note-hello.html");
  });

  it("never returns an empty stem", () => {
    expect(printFilename("", "", "pdf")).toBe("document-document.pdf");
  });
});

describe("isPrintOutput", () => {
  it("accepts only the outputs the dialog exposes", () => {
    expect(isPrintOutput("pdf")).toBe(true);
    expect(isPrintOutput("html")).toBe(true);
    expect(isPrintOutput("svg")).toBe(false);
    expect(isPrintOutput("docx")).toBe(false);
  });
});

describe("parsePrintLetterheads", () => {
  it("normalizes the optional fields and drops nameless rows", () => {
    expect(
      parsePrintLetterheads([
        { name: "ACME", letterhead_name: "ACME S.L.", logo: "x.png", default: true },
        { name: "Plain" },
        { name: "  " },
        null,
      ]),
    ).toEqual([
      { name: "ACME", label: "ACME S.L.", logo: "x.png", isDefault: true },
      { name: "Plain", label: "Plain", logo: "", isDefault: false },
    ]);
    expect(parsePrintLetterheads(null)).toEqual([]);
  });

  it("lists the install default first", () => {
    const sorted = sortLetterheads([
      { name: "B", label: "Beta", logo: "", isDefault: false },
      { name: "Z", label: "Zeta", logo: "", isDefault: true },
      { name: "A", label: "Alpha", logo: "", isDefault: false },
    ]);
    expect(sorted.map((head) => head.name)).toEqual(["Z", "A", "B"]);
  });
});

describe("parsePrintPresets", () => {
  it("keeps the entries the builder can copy into a template", () => {
    expect(
      parsePrintPresets([
        { id: "invoice", name: "Invoice", description: "Lines", source: "#text[x]" },
        { id: "empty", name: "Empty", source: "   " },
        { id: "", name: "No id", source: "#x" },
      ]),
    ).toEqual([
      {
        id: "invoice",
        name: "Invoice",
        description: "Lines",
        engine: "typst",
        source: "#text[x]",
      },
    ]);
    expect(parsePrintPresets({ id: "invoice" })).toEqual([]);
  });
});

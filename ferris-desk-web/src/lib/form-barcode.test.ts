import { describe, expect, it } from "vitest";

import { barcodeFormat } from "./form-barcode";

describe("barcodeFormat", () => {
  it("matches a declared format case-insensitively and trimmed", () => {
    expect(barcodeFormat("ean13")).toBe("EAN13");
    expect(barcodeFormat(" CODE128 ")).toBe("CODE128");
    expect(barcodeFormat("pharmacode")).toBe("pharmacode");
  });

  it("never forwards an unknown format to JsBarcode", () => {
    expect(barcodeFormat("")).toBe("CODE128");
    expect(barcodeFormat(null)).toBe("CODE128");
    expect(barcodeFormat(undefined)).toBe("CODE128");
    expect(barcodeFormat("<script>")).toBe("CODE128");
    expect(barcodeFormat("PURPLE")).toBe("CODE128");
  });
});

/**
 * The barcode symbology selection for the `Barcode` field.
 *
 * Frappe stores the format in the field's `options`; JsBarcode throws on a
 * format it does not know, so an unknown or empty option must never reach the
 * library. The list is the reference's `misc.rs::barcode_format`, matched
 * case-insensitively and trimmed, with `CODE128` as the fallback.
 */

const KNOWN = [
  "CODE39",
  "CODE128",
  "EAN",
  "EAN8",
  "EAN13",
  "EAN14",
  "UPC",
  "ITF",
  "ITF14",
  "MSI",
  "MSI10",
  "MSI11",
  "MSI1010",
  "MSI10010",
  "pharmacode",
  "codabar",
] as const;

export function barcodeFormat(options: string | null | undefined): string {
  const wanted = (options ?? "").trim();
  const found = KNOWN.find((format) => format.toLowerCase() === wanted.toLowerCase());
  return found ?? "CODE128";
}

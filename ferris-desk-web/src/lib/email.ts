/**
 * Pure helpers for the minimal document email dialog.
 *
 * The server owns the real validation (address syntax, limits, permission); the
 * dialog only turns the boxes into the array `to` and the attachment rows into
 * the file references `POST /api/email/send` expects.
 */

/** Split the recipient box on comma/semicolon/whitespace, dropping blanks. */
export function parseRecipients(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

/** The `File` id behind an attachment URL (or the value itself when bare). */
export function attachmentFileId(fileUrl: string): string {
  const clean = fileUrl.split(/[?#]/)[0] ?? fileUrl;
  const index = clean.indexOf("/api/files/");
  if (index >= 0) {
    return clean.slice(index + "/api/files/".length).replace(/\/+$/, "");
  }
  return clean.split("/").pop() ?? clean;
}

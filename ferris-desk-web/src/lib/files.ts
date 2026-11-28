/**
 * Binary and download helpers: files and JSON export.
 *
 * `effects.ts` owns the JSON transport (and the only `fetch` in the reducer
 * path). An upload cannot go through it because it sends a `File`, not JSON;
 * it lives here and follows the same rules:
 *
 * - same-origin credentials;
 * - the CSRF token echoed on every mutation. The token is a per-session value
 *   the server returns in `X-CSRF-Token`; `rawRequest` in `effects.ts` captures
 *   and echoes it, so an upload shares the one state store instead of keeping
 *   a second copy here;
 * - a non-2xx answer becomes the server's own message, never a silent no-op.
 *
 * Print is binary too, but it has its own endpoint module: `print.ts`.
 */

import { rawRequest } from "./effects";

export interface FileItem {
  id: string;
  name: string;
  content_type: string;
  size: number;
  created_at: string | null;
  url: string;
}

/** The server's message for a non-2xx `Response`, or its status. */
export async function responseMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (text.trim() !== "") {
      try {
        const body: unknown = JSON.parse(text);
        if (body !== null && typeof body === "object" && "message" in body) {
          const message = (body as { message?: unknown }).message;
          if (typeof message === "string" && message.trim() !== "") {
            return message;
          }
        }
      } catch {
        return text;
      }
      return text;
    }
  } catch {
    // Fall through to the status.
  }
  return `Request failed (HTTP ${response.status})`;
}

/* -------------------------------------------------------------------------- */
/* Files                                                                      */
/* -------------------------------------------------------------------------- */

/** `GET /api/files` — the stored files, newest first. */
export async function listFiles(search: string, limit = 50): Promise<FileItem[]> {
  const response = await rawRequest(
    `/api/files?limit=${Math.max(1, Math.min(200, limit))}&search=${encodeURIComponent(search)}`,
  );
  if (!response.ok) {
    throw new Error(await responseMessage(response));
  }
  const body: unknown = await response.json();
  return Array.isArray(body) ? (body as FileItem[]) : [];
}

/** `POST /api/files` — upload the bytes with their original name. */
export async function uploadFile(file: File): Promise<FileItem> {
  const response = await rawRequest("/api/files", {
    method: "POST",
    headers: {
      "Content-Type": file.type === "" ? "application/octet-stream" : file.type,
      // The server reads the name from this header and percent-decodes it.
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  if (!response.ok) {
    throw new Error(await responseMessage(response));
  }
  return (await response.json()) as FileItem;
}

/** The bare URL of a stored file. */
export function fileUrl(item: FileItem): string {
  return item.url !== "" ? item.url : `/api/files/${encodeURIComponent(item.id)}`;
}

/**
 * The value an `Attach` field stores: the URL, with the readable file name in
 * the fragment. Mirrors `ferris-web/src/api/files.rs::display_url`.
 */
export function displayFileUrl(item: FileItem): string {
  const name = item.name.trim() === "" ? "file" : item.name;
  return `${fileUrl(item)}#${encodeURIComponent(name)}`;
}

/** `(href, visible name)` of an attach value, accepting a plain URL too. */
export function splitFileUrl(value: string): { href: string; name: string } {
  const hash = value.indexOf("#");
  if (hash >= 0) {
    return {
      href: value.slice(0, hash),
      name: decodeUrl(value.slice(hash + 1)),
    };
  }
  const clean = value.split("?")[0] ?? value;
  const last = clean.split("/").pop() ?? value;
  return { href: value, name: last === "" ? value : decodeUrl(last) };
}

function decodeUrl(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* -------------------------------------------------------------------------- */
/* Downloads                                                                  */
/* -------------------------------------------------------------------------- */

/** Download the JSON document the current form would save. */
export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  openBlob(blob, filename);
}

function openBlob(blob: Blob, filename: string): void {
  if (typeof URL === "undefined" || typeof document === "undefined") {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  // Opening the blob in a new tab keeps the Desk mounted; a download would
  // otherwise replace the form with the file viewer.
  anchor.target = "_blank";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

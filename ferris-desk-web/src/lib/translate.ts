/**
 * `MessageKey` -> prose.
 *
 * The core never returns translated text: a `FieldError` carries a catalogue
 * key and its arguments, and a toast carries a `MessageKey`. The catalogue is
 * the server's (`GET /api/i18n` advertises `{default, supported}` and
 * `GET /api/i18n/{locale}` returns the merged map), so the new shell reuses the
 * existing translations instead of growing a second catalogue.
 *
 * `translate()` is reactive: it reads a version signal, so a component that
 * rendered the key before the catalogue arrived re-renders when it lands.
 * The catalogue is cached in memory for the lifetime of the tab; it only
 * changes on a full reload, which is also when the locale changes.
 */

import type { MessageKey } from "@bindings/MessageKey";
import { createSignal } from "solid-js";

import { apiGet } from "./effects";

type Catalogue = Record<string, string>;

let catalogue: Catalogue = {};
let loading: Promise<void> | null = null;
/** Whether `catalogue` holds a fetched catalogue (distinct from an empty one). */
let loaded = false;
let locale = "";

const [version, setVersion] = createSignal(0);

/** The locale whose catalogue is loaded ("" until the first fetch). */
export function currentLocale(): string {
  version();
  return locale;
}

/**
 * Load the catalogue once.
 *
 * A failure is not cached: the promise is dropped so the session's retry (or a
 * later caller) asks again, and the shell's labels recover without a full
 * reload. Failures are still surfaced by missing keys, never thrown.
 */
export function ensureCatalogue(): Promise<void> {
  if (loading === null) {
    loading = loadCatalogue()
      .then((succeeded) => {
        if (!succeeded) {
          loading = null;
        }
      })
      .catch(() => {
        loading = null;
      });
  }
  return loading;
}

/**
 * Drop a failed catalogue promise so the next `ensureCatalogue()` retries.
 *
 * A successful catalogue is kept: it is the tab's copy for the rest of the
 * session and only a reload can change the locale. The session's `retry`
 * calls this before re-running the boot probe.
 */
export function resetCatalogue(): void {
  if (!loaded) {
    loading = null;
  }
}

async function loadCatalogue(): Promise<boolean> {
  const policy = await apiGet("/api/i18n");
  if (!policy.ok) {
    return false;
  }
  const advertised = readPolicy(policy.body);

  const requested =
    preferredLocale() ||
    (advertised !== null && advertised.default !== "" ? advertised.default : "en");

  const supported =
    advertised !== null && advertised.supported.length > 0
      ? advertised.supported
      : [requested];

  const tag = chooseLocale(requested, supported);
  if (tag === "") {
    return false;
  }

  const response = await apiGet(`/api/i18n/${encodeURIComponent(tag)}`);
  if (!response.ok || response.status < 200 || response.status >= 300) {
    return false;
  }
  if (response.body === null || typeof response.body !== "object") {
    return false;
  }
  const next: Catalogue = {};
  for (const [key, value] of Object.entries(response.body as Record<string, unknown>)) {
    if (typeof value === "string") {
      next[key] = value;
    }
  }
  catalogue = next;
  locale = tag;
  loaded = true;
  setVersion((current) => current + 1);
  return true;
}

interface Policy {
  default: string;
  supported: string[];
}

function readPolicy(body: unknown): Policy | null {
  if (body === null || typeof body !== "object") {
    return null;
  }
  const candidate = body as { default?: unknown; supported?: unknown };
  if (typeof candidate.default !== "string" || !Array.isArray(candidate.supported)) {
    return null;
  }
  const supported = candidate.supported.filter(
    (entry): entry is string => typeof entry === "string",
  );
  return { default: candidate.default, supported };
}

/** The `<html lang>` wins; then the browser's preference; then nothing. */
function preferredLocale(): string {
  if (typeof document !== "undefined") {
    const documentLanguage = document.documentElement.lang.trim();
    if (documentLanguage !== "") {
      return documentLanguage;
    }
  }
  if (typeof navigator !== "undefined" && navigator.language.trim() !== "") {
    return navigator.language;
  }
  return "";
}

/**
 * Exact tag, then base language, then the advertised default.
 *
 * `es-MX` against `["en", "es"]` reads Spanish; `en-GB` against `["en"]` reads
 * English; an unknown tag falls back to the default instead of leaving the UI
 * with raw keys.
 */
function chooseLocale(requested: string, supported: string[]): string {
  const normalised = requested.toLowerCase();
  const exact = supported.find((tag) => tag.toLowerCase() === normalised);
  if (exact !== undefined) {
    return exact;
  }
  const base = normalised.split("-")[0] ?? normalised;
  const language = supported.find((tag) => tag.toLowerCase() === base);
  if (language !== undefined) {
    return language;
  }
  return supported[0] ?? "";
}

/**
 * Translate one key.
 *
 * A missing key returns the key itself: a visible `components.form.x` is a
 * useful diagnostic, and it is what the current Desk does before the
 * catalogue lands.
 */
export function translate(message: MessageKey | null | undefined): string {
  if (message === null || message === undefined) {
    return "";
  }
  // Reactive dependency: re-render when the catalogue arrives.
  version();
  const template = catalogue[message.key];
  if (template === undefined) {
    return message.key;
  }
  return interpolate(template, message.args);
}

/**
 * Replace `{name}` placeholders with the message's arguments.
 *
 * Catalogue text uses named placeholders (`{fields}`, `{name}`); positional
 * `{0}` is also accepted when a message passes its arguments in order, which
 * keeps a mis-authored catalogue from leaking braces.
 */
export function interpolate(template: string, args: [string, string][]): string {
  let text = template;
  for (const [index, [name, value]] of args.entries()) {
    text = text.split(`{${name}}`).join(value);
    text = text.split(`{${index}}`).join(value);
  }
  return text;
}

/** Test seam: install a catalogue without the network. */
export function installCatalogue(next: Catalogue, tag = "en"): void {
  catalogue = { ...next };
  locale = tag;
  loaded = true;
  loading = null;
  setVersion((current) => current + 1);
}

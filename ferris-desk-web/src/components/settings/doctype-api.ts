/**
 * Settings -> DocType builder: the stored DocType reads and writes.
 *
 * Routes used (see `ferris-api/src/router/routes.rs`):
 *
 *   GET    /api/doctype/fieldtypes                     the canonical vocabulary
 *   GET    /api/doctype/modules                        module names the builder offers
 *   GET    /api/resource/DocType/{name}                custom flag + meta_json
 *   POST   /api/doctype                                create a custom DocType
 *   PUT    /api/doctype/{name}                         edit a custom DocType
 *   DELETE /api/doctype/{name}?force=true              delete a custom DocType
 *
 * `./api` re-exports every symbol here, so the builder keeps importing from the
 * facade. Refusals travel verbatim through `./api-core`.
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";

import {
  doctypePayload,
  parseDoctypeDraft,
  type DoctypeDraft,
  type FieldTypeOption,
} from "@/lib/settings";

import { getJson, isRecord, mutate, text, type Outcome } from "./api-core";

/* -------------------------------------------------------------------------- */
/* DocType builder                                                             */
/* -------------------------------------------------------------------------- */

/** `GET /api/doctype/fieldtypes` — the canonical vocabulary, once per screen. */
export async function fetchFieldTypes(): Promise<Outcome<FieldTypeOption[]>> {
  const result = await getJson(
    "/api/doctype/fieldtypes",
    t("views.settings.error.load_fieldtypes"),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const entries = Array.isArray(body.fieldtypes) ? body.fieldtypes : [];
  const fieldtypes: FieldTypeOption[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const name = text(entry.name).trim();
    if (name === "") {
      continue;
    }
    fieldtypes.push({
      name,
      layout: entry.layout === true,
      virtual: entry.virtual === true,
    });
  }
  return { ok: true, value: fieldtypes };
}

/** `GET /api/doctype/modules` — the module names the builder offers. */
export async function fetchModuleCatalogue(): Promise<Outcome<string[]>> {
  const result = await getJson(
    "/api/doctype/modules",
    t("views.settings.error.load_modules"),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const entries = Array.isArray(body.modules) ? body.modules : [];
  const modules = entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  modules.sort((left, right) => left.localeCompare(right));
  return { ok: true, value: modules };
}

export interface DocTypeDeletion {
  /** Document rows the server dropped with the table. */
  documents: number;
  /** Metadata rows the server reports as removed, already humanised. */
  cleared: string[];
}

/**
 * `DELETE /api/doctype/{name}?force=true` — delete a **custom** DocType.
 *
 * The server refuses a compiled, referenced or non-empty DocType; its message
 * is what the screen shows, verbatim. `force` is the operator's confirmation
 * that the documents may be destroyed.
 */
export async function deleteDocType(
  name: string,
  force: boolean,
): Promise<Outcome<DocTypeDeletion>> {
  const path = `/api/doctype/${pathSegment(name)}${force ? "?force=true" : ""}`;
  const result = await mutate(
    "DELETE",
    path,
    null,
    t("views.settings.error.delete_doctype", [["name", name]]),
  );
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const documents =
    typeof body.documents === "number" && Number.isFinite(body.documents)
      ? body.documents
      : 0;
  const cleared = Array.isArray(body.cleared)
    ? body.cleared.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { ok: true, value: { documents, cleared } };
}

export interface LoadedDocType {
  /** Whether the stored row says `custom = true`; compiled ones are read-only. */
  custom: boolean;
  /** The full stored metadata; `null` for a compiled declaration. */
  draft: DoctypeDraft | null;
}

/**
 * `GET /api/resource/DocType/{name}`.
 *
 * The `DocType` document carries both the `custom` flag and the lossless
 * `meta_json`, which `GET /api/doctype/meta/{name}` does not expose. An edit
 * needs the full body so flags the builder does not show survive the save.
 */
export async function loadDocType(name: string): Promise<Outcome<LoadedDocType>> {
  const result = await getJson(
    `/api/resource/DocType/${pathSegment(name)}`,
    t("views.settings.error.load_doctype", [["name", name]]),
  );
  if (!result.ok) {
    return result;
  }
  if (!isRecord(result.value)) {
    return { ok: false, message: t("views.settings.error.no_doctype_row", [["name", name]]) };
  }
  if (result.value.custom !== true) {
    return { ok: true, value: { custom: false, draft: null } };
  }
  const metaJson = text(result.value.meta_json);
  if (metaJson.trim() === "") {
    return {
      ok: false,
      message: t("views.settings.error.no_stored_metadata", [["name", name]]),
    };
  }
  let meta: unknown;
  try {
    meta = JSON.parse(metaJson);
  } catch {
    return { ok: false, message: t("views.settings.error.invalid_metadata", [["name", name]]) };
  }
  return { ok: true, value: { custom: true, draft: parseDoctypeDraft(meta) } };
}

function parseSavedDraft(value: unknown): Outcome<DoctypeDraft> {
  if (!isRecord(value)) {
    return { ok: false, message: t("views.settings.error.no_metadata") };
  }
  return { ok: true, value: parseDoctypeDraft(value) };
}

/** `POST /api/doctype` — create a runtime DocType. */
export async function createDocType(draft: DoctypeDraft): Promise<Outcome<DoctypeDraft>> {
  const result = await mutate(
    "POST",
    "/api/doctype",
    doctypePayload(draft),
    t("views.settings.error.create_doctype"),
  );
  return result.ok ? parseSavedDraft(result.value) : result;
}

/** `PUT /api/doctype/{name}` — edit an existing **custom** DocType. */
export async function updateDocType(
  name: string,
  draft: DoctypeDraft,
): Promise<Outcome<DoctypeDraft>> {
  const result = await mutate(
    "PUT",
    `/api/doctype/${pathSegment(name)}`,
    doctypePayload(draft),
    t("views.settings.error.save_doctype"),
  );
  return result.ok ? parseSavedDraft(result.value) : result;
}

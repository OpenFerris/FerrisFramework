/**
 * Pure helpers of the form sidebar (mirrors of `sidebar/helpers.rs`).
 *
 * The stored document arrives as `JsonValue`, so every read is defensive: a
 * missing or wrongly-typed key is an empty string, never a cast. The title,
 * subtitle and image follow the reference's fallback order so the card shows a
 * human label before an opaque id.
 */

import type { FormView, JsonValue } from "@/types/bridge";

export function readDoc(doc: JsonValue, key: string): string {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return "";
  }
  const value = (doc as Record<string, unknown>)[key];
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}

export function editedBy(doc: JsonValue): string {
  const modified = readDoc(doc, "modified_by");
  return modified === "" || modified === "—" ? readDoc(doc, "owner") : modified;
}

export function stampOf(doc: JsonValue, key: string): string {
  return readDoc(doc, key);
}

/** The Desk's initials rule (`users::initials`): at most two parts, uppercased. */
export function initials(label: string): string {
  const stem = label.split("@")[0] ?? label;
  let out = "";
  for (const part of stem.split(/[._\- ]/)) {
    const first = part.charAt(0);
    if (first !== "") {
      out += first.toUpperCase();
    }
    if (out.length >= 2) {
      break;
    }
  }
  return out === "" ? "?" : out;
}

/** The text value of a field in the open view, trimmed. */
export function fieldText(view: FormView, fieldname: string): string {
  const field = view.fields.find((candidate) => candidate.fieldname === fieldname);
  return field === undefined ? "" : field.value.text.trim();
}

export function docTitle(view: FormView, titleField: string | null, doc: JsonValue): string {
  if (titleField !== null && titleField !== "" && titleField !== "name") {
    const value = fieldText(view, titleField) || readDoc(doc, titleField);
    if (value !== "") {
      return value;
    }
  }
  // The shared heuristic (`ferris_web_shared::meta::doc_label`): a document
  // with a human name is shown by it, never by an opaque id.
  for (const key of [
    "full_name",
    "display_name",
    "email",
    "subject",
    "project_name",
    "title",
    "task",
    "short_text",
    "label",
    "description",
  ]) {
    const value = fieldText(view, key) || readDoc(doc, key);
    if (value !== "") {
      return value;
    }
  }
  return readDoc(doc, "name") || view.title || view.doctype;
}

export function docSubtitle(view: FormView, doc: JsonValue, title: string): string {
  if (view.doctype.toLowerCase() === "user") {
    return fieldText(view, "email") || readDoc(doc, "email");
  }
  const name = readDoc(doc, "name") || view.name;
  return name === title ? "" : name;
}

export function docImage(meta: unknown, doc: JsonValue): string {
  // `DynMeta.image_field` is the declaration; the three historical names
  // remain a fallback for documents written before the role existed.
  const declared =
    meta !== null && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)["image_field"]
      : undefined;
  if (typeof declared === "string" && declared.trim() !== "") {
    const value = readDoc(doc, declared);
    if (value !== "") {
      return value;
    }
  }
  for (const key of ["image", "user_image", "photo"]) {
    const value = readDoc(doc, key);
    if (value !== "") {
      return value;
    }
  }
  return "";
}

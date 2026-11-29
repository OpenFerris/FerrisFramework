/**
 * The authenticated Web Form portal and the CMS/inspection surface around it.
 *
 * The server owns the contract (`ferris-server/src/router/website.rs`):
 *
 *   GET    /api/website/forms/{name}                         resolved form (any session)
 *   GET    /api/website/forms/{name}/submissions             caller's submissions
 *   GET    /api/website/forms/{name}/submissions/{doc}       one submission
 *   PUT    /api/website/forms/{name}/submissions/{doc}       edit it (form fields only)
 *   DELETE /api/website/forms/{name}/submissions/{doc}       delete it
 *   GET    /api/website/forms/{name}/preview                 administrator preview
 *   GET    /api/website/routes                               administrator route inventory
 *
 * The form *definition* is not caller data of its own: any signed-in user may
 * read the resolved configuration, exactly as the portal needs it. Preview and
 * the route inventory stay administrator-only, and the server re-checks every
 * one of those rules; this module only transports and projects the answers.
 *
 * A submission is edited in the generic document form, never here: the portal
 * lists, opens and deletes, and the form's own fields/metadata decide the rest.
 *
 * Every call goes through `lib/effects.ts`; this module never calls `fetch`.
 */

import type { FieldState, JsonValue } from "@/types/bridge";

import { apiGet, apiRequest, errorText, type FetchOutcome } from "./effects";
import { doctypeRoute, type Workspace } from "./modules";
import { doctypeHref } from "./workspaces";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/** One effective input of a stored `Web Form`. */
export interface WebsiteFormField {
  fieldname: string;
  label: string;
  fieldtype: string;
  reqd: boolean;
  options: string[];
  /** Uploads are declared but not wired; the page shows them as unsupported. */
  supported: boolean;
}

/** The resolved configuration both the portal read and the preview answer. */
export interface WebsiteFormConfig {
  name: string;
  route: string;
  doctype: string;
  published: boolean;
  fieldsSource: "metadata" | "declared";
  fields: WebsiteFormField[];
  unsupported: string[];
  requireLogin: boolean;
  allowGuest: boolean;
  allowMultiple: boolean;
  allowEdit: boolean;
  showList: boolean;
  successUrl: string;
}

/** One stored document created through the form, as the portal sees it. */
export interface WebsiteSubmission {
  /** The stored document name (the route's last segment). */
  name: string;
  owner: string;
  modified: string;
  /** 0 draft, 1 submitted, 2 cancelled. */
  docstatus: 0 | 1 | 2;
  workflowState: string | null;
  /** The full reconstructed document, for the form's own fields. */
  values: Record<string, unknown>;
}

/** One stored route of the CMS catalogue. */
export interface WebsiteRouteEntry {
  route: string;
  source: string;
  title: string;
  published: boolean;
  doctype: string | null;
}

export interface WebsiteRouteCollision {
  route: string;
  sources: string[];
}

export interface WebsiteReservedRoute {
  route: string;
  reason: string;
}

export interface WebsiteRouteInventory {
  routes: WebsiteRouteEntry[];
  collisions: WebsiteRouteCollision[];
  reserved: WebsiteReservedRoute[];
}

/** The answer of every call here: a value or the server's own message. */
export type WebsiteResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status: number };

/* -------------------------------------------------------------------------- */
/* Defensive parsers                                                          */
/* -------------------------------------------------------------------------- */

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strings(value: unknown): string[] {
  return list(value)
    .map(text)
    .filter((entry) => entry !== "");
}

/** The field a document publishes as its human title. */
export function websiteTitleField(config: WebsiteFormConfig | null): string {
  if (config === null) {
    return "name";
  }
  const field = config.fields.find((candidate) => candidate.supported);
  return field?.fieldname ?? "name";
}

/** The label of the first supported input, or the generic "Name" column. */
export function websiteTitleLabel(config: WebsiteFormConfig | null): string {
  const field = config?.fields.find((candidate) => candidate.supported);
  return field?.label ?? "";
}

/** Project the resolved form; `null` when the answer cannot name a target. */
export function parseWebsiteForm(body: unknown): WebsiteFormConfig | null {
  const raw = record(body);
  if (raw === null) {
    return null;
  }
  const doctype = text(raw.doctype);
  if (doctype === "") {
    return null;
  }
  const name = text(raw.name) || text(raw.route);
  if (name === "") {
    return null;
  }
  const fields: WebsiteFormField[] = [];
  for (const entry of list(raw.fields)) {
    const field = record(entry);
    if (field === null) {
      continue;
    }
    const fieldname = text(field.fieldname);
    if (fieldname === "") {
      continue;
    }
    fields.push({
      fieldname,
      label: text(field.label) || fieldname,
      fieldtype: text(field.fieldtype),
      reqd: bool(field.reqd),
      options: strings(field.options),
      supported: bool(field.supported, true),
    });
  }
  return {
    name,
    route: text(raw.route),
    doctype,
    published: bool(raw.published),
    fieldsSource: raw.fields_source === "declared" ? "declared" : "metadata",
    fields,
    unsupported: strings(raw.unsupported),
    requireLogin: bool(raw.require_login),
    allowGuest: bool(raw.allow_guest),
    allowMultiple: bool(raw.allow_multiple),
    allowEdit: bool(raw.allow_edit),
    showList: bool(raw.show_list),
    successUrl: text(raw.success_url),
  };
}

/** Project one stored document; `null` when it has no usable name. */
export function parseWebsiteSubmission(body: unknown): WebsiteSubmission | null {
  const raw = record(body);
  if (raw === null) {
    return null;
  }
  const name = text(raw.name);
  if (name === "") {
    return null;
  }
  const status = raw.docstatus;
  return {
    name,
    owner: text(raw.owner),
    modified: text(raw.modified),
    docstatus: status === 1 || status === "1" ? 1 : status === 2 || status === "2" ? 2 : 0,
    workflowState: text(raw.workflow_state) || null,
    values: raw,
  };
}

/** Project the submission list, dropping rows that cannot name a document. */
export function parseWebsiteSubmissions(body: unknown): WebsiteSubmission[] {
  const rows: WebsiteSubmission[] = [];
  for (const entry of list(body)) {
    const parsed = parseWebsiteSubmission(entry);
    if (parsed !== null) {
      rows.push(parsed);
    }
  }
  return rows;
}

function parseRouteEntry(value: unknown): WebsiteRouteEntry | null {
  const raw = record(value);
  if (raw === null) {
    return null;
  }
  const route = text(raw.route);
  if (route === "") {
    return null;
  }
  return {
    route,
    source: text(raw.source),
    title: text(raw.title),
    published: bool(raw.published),
    doctype: text(raw.doctype) || null,
  };
}

/** Project the administrator route inventory. */
export function parseWebsiteRoutes(body: unknown): WebsiteRouteInventory | null {
  const raw = record(body);
  if (raw === null) {
    return null;
  }
  const routes: WebsiteRouteEntry[] = [];
  for (const entry of list(raw.routes)) {
    const parsed = parseRouteEntry(entry);
    if (parsed !== null) {
      routes.push(parsed);
    }
  }
  const collisions: WebsiteRouteCollision[] = [];
  for (const entry of list(raw.collisions)) {
    const collision = record(entry);
    const route = text(collision?.route);
    if (collision === null || route === "") {
      continue;
    }
    collisions.push({ route, sources: strings(collision.sources) });
  }
  const reserved: WebsiteReservedRoute[] = [];
  for (const entry of list(raw.reserved)) {
    const item = record(entry);
    const route = text(item?.route);
    if (item === null || route === "") {
      continue;
    }
    reserved.push({ route, reason: text(item.reason) });
  }
  return { routes, collisions, reserved };
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

/**
 * A local site route, or `null`.
 *
 * `href` is an attribute, so a stored `route` must stay same-origin: only a
 * rooted path survives, never `//host`, a scheme or a backslash-smuggled path.
 */
export function siteRoute(route: string | null | undefined): string | null {
  const value = (route ?? "").trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return null;
  }
  return value;
}

/** The roles that may call the preview and the route inventory. */
export function canPreviewWebsite(roles: readonly string[]): boolean {
  return roles.includes("System Manager") || roles.includes("Administrator");
}

/**
 * Where a submission opens: the generic form of the target `DocType`, with the
 * module resolved from the live navigation when it lists that DocType.
 */
export function submissionRoute(
  workspaces: readonly Workspace[],
  doctype: string,
  name: string,
): string {
  const base = doctypeRoute([...workspaces], doctype) ?? doctypeHref(doctype, doctype);
  return `${base.replace(/\/$/, "")}/${encodeURIComponent(name)}`;
}

/** Read a form field as text; `""` when it is missing. */
export function viewFieldText(fields: readonly FieldState[], fieldname: string): string {
  const field = fields.find((candidate) => candidate.fieldname === fieldname);
  return field === undefined ? "" : field.value.text;
}

/**
 * Read a check field. The engine stores `Check` as a boolean; a stored row that
 * serialises it as `1` is accepted as true for compatibility.
 */
export function viewFieldChecked(fields: readonly FieldState[], fieldname: string): boolean {
  const field = fields.find((candidate) => candidate.fieldname === fieldname);
  if (field === undefined) {
    return false;
  }
  return field.value.checked || field.value.text.trim() === "1";
}

/* -------------------------------------------------------------------------- */
/* Calls                                                                      */
/* -------------------------------------------------------------------------- */

function isSuccess(outcome: FetchOutcome): outcome is Extract<FetchOutcome, { ok: true }> {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function fail(outcome: FetchOutcome, fallback: string): WebsiteResult<never> {
  return {
    ok: false,
    message: errorText(outcome, fallback),
    status: outcome.ok ? outcome.status : 0,
  };
}

function formPath(name: string): string {
  return `/api/website/forms/${encodeURIComponent(name)}`;
}

/** The portal's resolved configuration (any signed-in caller). */
export async function fetchWebsiteForm(name: string): Promise<WebsiteResult<WebsiteFormConfig>> {
  const outcome = await apiGet(formPath(name));
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not load the form ${name}`);
  }
  const form = parseWebsiteForm(outcome.body);
  if (form === null) {
    return { ok: false, message: "The form answer is not a form.", status: outcome.status };
  }
  return { ok: true, value: form };
}

/** The administrator preview: the same projection, gated by the server. */
export async function previewWebsiteForm(name: string): Promise<WebsiteResult<WebsiteFormConfig>> {
  const outcome = await apiGet(`${formPath(name)}/preview`);
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not preview the form ${name}`);
  }
  const form = parseWebsiteForm(outcome.body);
  if (form === null) {
    return { ok: false, message: "The form answer is not a form.", status: outcome.status };
  }
  return { ok: true, value: form };
}

/** The caller's own submissions; the server owns the `owner` filter. */
export async function listSubmissions(
  name: string,
): Promise<WebsiteResult<WebsiteSubmission[]>> {
  const outcome = await apiGet(`${formPath(name)}/submissions`);
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not load your submissions");
  }
  return { ok: true, value: parseWebsiteSubmissions(outcome.body) };
}

/** One submission; `404`/`403` both arrive as a failed outcome. */
export async function getSubmission(
  name: string,
  document: string,
): Promise<WebsiteResult<WebsiteSubmission>> {
  const outcome = await apiGet(
    `${formPath(name)}/submissions/${encodeURIComponent(document)}`,
  );
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not load the submission");
  }
  const parsed = parseWebsiteSubmission(outcome.body);
  if (parsed === null) {
    return { ok: false, message: "The submission answer is not a document.", status: outcome.status };
  }
  return { ok: true, value: parsed };
}

/** Update a submission with the form's own fields (the server filters them). */
export async function updateSubmission(
  name: string,
  document: string,
  patch: JsonValue,
): Promise<WebsiteResult<WebsiteSubmission>> {
  const outcome = await apiRequest({
    method: "PUT",
    path: `${formPath(name)}/submissions/${encodeURIComponent(document)}`,
    body: patch,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not update the submission");
  }
  const parsed = parseWebsiteSubmission(outcome.body);
  if (parsed === null) {
    return { ok: false, message: "The submission answer is not a document.", status: outcome.status };
  }
  return { ok: true, value: parsed };
}

/** Delete a submission; the server also requires the target `Delete` grant. */
export async function deleteSubmission(
  name: string,
  document: string,
): Promise<WebsiteResult<null>> {
  const outcome = await apiRequest({
    method: "DELETE",
    path: `${formPath(name)}/submissions/${encodeURIComponent(document)}`,
    body: null,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not delete the submission");
  }
  return { ok: true, value: null };
}

/** The administrator route inventory, with collisions and reserved names. */
export async function fetchWebsiteRoutes(): Promise<WebsiteResult<WebsiteRouteInventory>> {
  const outcome = await apiGet("/api/website/routes");
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not load the website routes");
  }
  const inventory = parseWebsiteRoutes(outcome.body);
  if (inventory === null) {
    return { ok: false, message: "The route answer is not an inventory.", status: outcome.status };
  }
  return { ok: true, value: inventory };
}

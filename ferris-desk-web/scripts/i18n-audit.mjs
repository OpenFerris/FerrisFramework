#!/usr/bin/env node
/**
 * Catalogue coverage for the Solid Desk.
 *
 * The Leptos reference resolves every label through FerrisCore's catalogues;
 * the Solid port must not keep a second, English copy of the UI. This audit
 * reads the Core TOMLs (a sibling checkout) and fails when:
 *
 *   1. `en` and `es` do not carry exactly the same key set;
 *   2. a literal key used by `t()`, `st()` or `tOr()` is missing from either;
 *   3. a shared primitive or list component hardcodes a label in
 *      `aria-label`, `title`, `placeholder` or `alt` instead of resolving it
 *      through `t()`/`tOr()`/`st()`.
 *
 * It is static on purpose: keys built at runtime (a document field's label, a
 * server `MessageKey`) are not chrome and never come from this catalogue.
 *
 * Usage: node scripts/i18n-audit.mjs
 * Exit code 0 when both catalogues cover every literal key, 1 otherwise.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repo = resolve(project, "..");
// FerrisFramework and FerrisCore are sibling checkouts (AGENTS §2): from the
// framework root, the Core repository is `../FerrisCore`.
const i18n = resolve(repo, "../FerrisCore/ferris-core/src/i18n");

const read = (path) => readFileSync(path, "utf8");

/**
 * The catalogue as a flat map.
 *
 * `en.toml` keeps `[login]` / `[common]` tables while the per-screen files use
 * inline dotted keys; both spell *the same* key, so the parser joins the table
 * prefix with the key. There are no arrays or multi-line strings in these
 * files, only `"value"` scalars (with backslash escapes).
 */
function catalogue(locale) {
  const keys = new Map();
  for (const name of readdirSync(i18n)) {
    if (!name.startsWith(`${locale}.`) || !name.endsWith(".toml")) continue;
    let table = "";
    for (const raw of read(join(i18n, name)).split("\n")) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) continue;
      const header = /^\[([^\]]+)\]$/.exec(line);
      if (header) {
        table = `${header[1]}.`;
        continue;
      }
      const pair = /^(?:"([^"]+)"|([A-Za-z0-9_. -]+))\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
      if (pair) {
        const key = `${table}${(pair[1] ?? pair[2]).trim()}`;
        keys.set(key, pair[3].replace(/\\(.)/g, "$1"));
      }
    }
  }
  return keys;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

const en = catalogue("en");
const es = catalogue("es");
const results = [];
const ok = (label, detail) => results.push({ ok: true, label, detail });
const bad = (label, detail) => results.push({ ok: false, label, detail });

const missingInEs = [...en.keys()].filter((key) => !es.has(key));
const missingInEn = [...es.keys()].filter((key) => !en.has(key));
if (missingInEs.length === 0 && missingInEn.length === 0) {
  ok("catalogues", `${en.size} keys in en and es, identical sets`);
} else {
  bad(
    "catalogues",
    `${missingInEs.length} missing in es, ${missingInEn.length} missing in en: ${[...missingInEs, ...missingInEn].slice(0, 8).join(", ")}`,
  );
}

const used = new Set();
for (const file of walk(resolve(project, "src"))) {
  for (const match of read(file).matchAll(/\b(?:t|st|tOr)\(\s*"([a-z0-9_.]+)"/g)) {
    used.add(match[1]);
  }
}
const missing = [...used].filter((key) => !en.has(key) || !es.has(key));
if (missing.length === 0) {
  ok("used keys", `${used.size} literal keys, all in both catalogues`);
} else {
  bad("used keys", `${missing.length} missing: ${missing.slice(0, 12).join(", ")}`);
}

/**
 * Hardcoded accessible labels.
 *
 * Scope: `src/components/ui` and `src/components/list`. Those are the two
 * places where a label is written inline next to the markup instead of being
 * resolved from metadata; the pages already route every visible string through
 * `t()`/`tOr()`, and they are covered by the "used keys" check above. Keeping
 * the scan narrow keeps the heuristic honest: measured values, class strings
 * and dynamic identifiers elsewhere in the tree are not labels.
 *
 * An attribute is accepted when:
 *   - it is a quoted string in the allowlist (product marks, key names,
 *     URL schemes and the deliberate technical examples);
 *   - it is an expression that calls `t(`, `st(`, `tOr(` or `translate(`;
 *   - it is dynamic and carries no string literal (`{props.title}`,
 *     `{label()}`, `{cellTitle(column())}`), which is metadata or a caller's
 *     own already-translated label.
 *
 * `aria-label={props["aria-label"]}` is a pass-through, not a literal, so the
 * bracketed key is stripped before the literal scan.
 */
const LABEL_DIRS = ["src/components/ui", "src/components/list"];
const LABEL_ATTRIBUTES = /\b(aria-label|title|placeholder|alt)\s*=\s*/g;
const TRANSLATED = /\b(?:t|st|tOr|translate)\s*\(/;
/**
 * Explicit exceptions. Every entry is a product mark, a keyboard name, a short
 * technical term or a URL scheme (a sample `href`, never prose):
 *   - `Ferris Desk`, the product name;
 *   - `Ctrl K`, the documented command-palette shortcut;
 *   - key names as a screen reader should hear them;
 *   - `http:`/`mailto:`/`#` for a placeholder link.
 * Add an entry only with the same justification; prose does not belong here.
 */
const LABEL_ALLOW = [
  /^Ferris Desk$/,
  /^(?:Ctrl|Cmd|Alt|Shift|Meta)(?:\s*\+?\s*[A-Za-z0-9])+$/,
  /^(?:Enter|Escape|Esc|Tab|Space|Backspace|Delete|Home|End|PageUp|PageDown)$/,
  /^(?:Arrow(?:Up|Down|Left|Right))$/,
  /^(?:https?:|mailto:|#)/,
];

/** Skip a JS string/template literal starting at `start`; returns the index past it. */
function skipLiteral(text, start) {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (quote === "`" && char === "$" && text[index + 1] === "{") {
      const nested = expressionAt(text, index + 1);
      if (nested === null) return text.length;
      index = nested.end;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return text.length;
}

/** Read a balanced `{…}` expression starting at `start`. */
function expressionAt(text, start) {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      index = skipLiteral(text, index);
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { body: text.slice(start + 1, index), end: index + 1 };
    }
    index += 1;
  }
  return null;
}

/** Prose-shaped string literals inside a JSX expression (interpolations excluded). */
function literalChunks(expression) {
  const body = expression.replace(/\[[^\]]*\]/g, "[]");
  const chunks = [];
  let index = 0;
  while (index < body.length) {
    const char = body[index];
    if (char === '"' || char === "'" || char === "`") {
      const end = skipLiteral(body, index);
      const raw = body.slice(index + 1, Math.max(index + 1, end - 1));
      if (char === "`") {
        for (const part of raw.split(/\$\{[^}]*\}/)) chunks.push(part);
      } else {
        chunks.push(raw);
      }
      index = end;
      continue;
    }
    index += 1;
  }
  return chunks.filter((chunk) => /[A-Za-z]{2}/.test(chunk));
}

/** `file:line` for a character offset, for the failure message. */
function location(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

const labelLiterals = [];
let labelAttributes = 0;
for (const directory of LABEL_DIRS) {
  for (const file of walk(resolve(project, directory))) {
    const text = read(file);
    const relative = file.slice(project.length + 1);
    for (const match of text.matchAll(LABEL_ATTRIBUTES)) {
      const offset = match.index + match[0].length;
      const valueStart = text[offset];
      if (valueStart !== '"' && valueStart !== "'" && valueStart !== "{") continue;
      labelAttributes += 1;
      let literal = null;
      if (valueStart === '"' || valueStart === "'") {
        const end = skipLiteral(text, offset);
        literal = text.slice(offset + 1, end - 1);
      } else {
        const expression = expressionAt(text, offset);
        if (expression === null || TRANSLATED.test(expression.body)) continue;
        const chunks = literalChunks(expression.body);
        if (chunks.length > 0) literal = chunks.join(" / ");
      }
      if (literal !== null && !LABEL_ALLOW.some((allowed) => allowed.test(literal))) {
        labelLiterals.push(`${relative}:${location(text, offset)} ${match[1]}="${literal}"`);
      }
    }
  }
}
if (labelLiterals.length === 0) {
  ok(
    "attribute labels",
    `${labelAttributes} aria-label/title/placeholder/alt values in ${LABEL_DIRS.join(" + ")}, all translated`,
  );
} else {
  bad(
    "attribute labels",
    `${labelLiterals.length} hardcoded: ${labelLiterals.slice(0, 8).join("; ")}`,
  );
}

for (const result of results) {
  console.log(`${result.ok ? "OK  " : "FAIL"} ${result.label}: ${result.detail}`);
}
process.exit(results.every((result) => result.ok) ? 0 : 1);

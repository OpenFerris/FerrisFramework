#!/usr/bin/env node
/**
 * Catalogue coverage for the Solid Desk.
 *
 * The Leptos reference resolves every label through FerrisCore's catalogues;
 * the Solid port must not keep a second, English copy of the UI. This audit
 * reads the Core TOMLs (a sibling checkout) and fails when:
 *
 *   1. `en` and `es` do not carry exactly the same key set;
 *   2. a literal key used by `t()`, `st()` or `tOr()` is missing from either.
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

for (const result of results) {
  console.log(`${result.ok ? "OK  " : "FAIL"} ${result.label}: ${result.detail}`);
}
process.exit(results.every((result) => result.ok) ? 0 : 1);

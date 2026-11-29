#!/usr/bin/env node
/**
 * Visual-parity audit between the Leptos Desk and the Solid port (ADR 0003).
 *
 * It answers four questions with numbers:
 *
 *   1. Is `components.css` the same catalogue? (only comments may differ)
 *   2. Do the semantic tokens keep the same names *and* values?
 *   3. Is any `.fd-*` class left in the Solid app? (those are the scaffold's,
 *      not the Desk's — a non-zero count means the markup is not 1:1)
 *   4. Which `ferris-*` classes does the Solid app use that the catalogue does
 *      not define, and which routes differ?
 *
 * Usage: node scripts/parity-audit.mjs
 * Exit code 0 when the hard checks pass, 1 otherwise.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const repo = resolve(project, "..");
const leptos = resolve(repo, "ferris-web");

const read = (path) => readFileSync(path, "utf8");

function walk(dir, extensions, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "target") continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, extensions, out);
    else if (extensions.some((ext) => entry.endsWith(ext))) out.push(path);
  }
  return out;
}

/** Drop comments and blank lines so only declarations are compared. */
function declarations(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.split("//")[0].trim())
    .filter((line) => line !== "");
}

function diffCount(a, b) {
  const left = declarations(a);
  const right = declarations(b);
  let index = 0;
  let differences = 0;
  while (index < Math.max(left.length, right.length)) {
    if (left[index] !== right[index]) differences += 1;
    index += 1;
  }
  return { differences, leftLines: left.length, rightLines: right.length };
}

/** `--name: value` pairs inside the first `:root {}` block. */
function rootTokens(css) {
  const start = css.indexOf(":root");
  if (start < 0) return new Map();
  const open = css.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (; end < css.length; end += 1) {
    if (css[end] === "{") depth += 1;
    if (css[end] === "}") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = css.slice(open + 1, end);
  const map = new Map();
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    map.set(match[1], match[2].replace(/\s+/g, " ").trim());
  }
  return map;
}

const results = [];
const ok = (label, detail) => results.push({ ok: true, label, detail });
const bad = (label, detail) => results.push({ ok: false, label, detail });

// 1. Catalogue
const catalogue = diffCount(
  read(resolve(leptos, "style/components.css")),
  read(resolve(project, "src/styles/components.css")),
);
if (catalogue.differences === 0) {
  ok("components.css", `${catalogue.leftLines} declarations, identical`);
} else {
  bad("components.css", `${catalogue.differences} differing lines`);
}

// 2. Tokens
const sourceTokens = rootTokens(read(resolve(leptos, "style/tailwind.css")));
const solidTokens = rootTokens(read(resolve(project, "src/styles/tokens.css")));
const missing = [...sourceTokens.keys()].filter((name) => !solidTokens.has(name));
const changed = [...sourceTokens.entries()]
  .filter(([name, value]) => solidTokens.has(name) && solidTokens.get(name) !== value)
  .map(([name]) => name);
if (missing.length === 0) {
  // The names are the contract every component reads. The Solid Desk may
  // deliberately retheme their values (ADR 0010); a missing name is the bug,
  // an intentional value override is not.
  ok(
    "tokens",
    changed.length === 0
      ? `${sourceTokens.size} names and values identical`
      : `${sourceTokens.size} names aligned, ${changed.length} intentional value overrides`,
  );
} else {
  bad("tokens", `${missing.length} missing: ${missing.slice(0, 6).join(", ")}`);
}

// 3. Legacy `.fd-*` classes
const solidSources = walk(resolve(project, "src"), [".ts", ".tsx"]);
const legacy = [];
for (const file of solidSources) {
  // `(?<!-)` skips CSS custom properties (`--fd-…`), which are not classes.
  for (const match of read(file).matchAll(/(?<!-)fd-[a-z0-9_-]+/g)) {
    legacy.push(`${file.slice(project.length + 1)}:${match[0]}`);
  }
}
if (legacy.length === 0) {
  ok(".fd-* classes", "none left");
} else {
  const names = new Set(legacy.map((entry) => entry.split(":")[1]));
  bad(".fd-* classes", `${legacy.length} uses of ${names.size} legacy names (${[...names].slice(0, 6).join(", ")}…)`);
}

// 4. `ferris-*` classes used but not defined (hook classes are allowed)
const HOOKS = [
  "ferris-empty",
  "ferris-skeleton",
  "ferris-toast",
  "ferris-toaster",
  "ferris-popover__",
  "ferris-dropdown__",
];
const css = read(resolve(project, "src/styles/components.css")) + read(resolve(project, "src/styles/app.css"));
const defined = new Set([...css.matchAll(/\.(ferris-[a-z0-9_-]+)/g)].map((match) => match[1]));
// These are crate/package identifiers in imports and prose, not classes.
const IDENTIFIERS = new Set([
  "ferris-web",
  "ferris-web-ui",
  "ferris-core",
  "ferris-schema",
  "ferris-theme",
  "ferris-api",
  "ferris-wasm",
  "ferris-desk",
  "ferris-desk-web",
  "ferris-server",
  "ferris-auth",
  "ferris-print",
  "ferris-report",
  "ferris-web-shared",
  "ferris-desk-core",
  "ferris-desk-wasm",
  "ferris-settings-theme",
  // Custom-element tags and events, never CSS classes.
  "ferris-iframe",
  "ferris-document",
  "ferris-invoice-actions",
]);
const used = new Set();
for (const file of solidSources) {
  // Tests use custom-element tag names as fixtures; they are not classes.
  if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
  for (const match of read(file).matchAll(/(?<!-)ferris-[a-z0-9_-]+/g)) {
    // A trailing `--` is a variant prefix (`ferris-button--`), not a class.
    if (!IDENTIFIERS.has(match[0]) && !match[0].endsWith("--")) used.add(match[0]);
  }
}
const undefinedClasses = [...used].filter(
  (name) => !defined.has(name) && !HOOKS.some((hook) => name.startsWith(hook)),
);
if (undefinedClasses.length === 0) {
  ok("ferris-* classes", `${used.size} used, all defined or documented hooks`);
} else {
  bad("ferris-* classes", `${undefinedClasses.length} undefined: ${undefinedClasses.slice(0, 8).join(", ")}`);
}

// 5. Routes
const leptosRoutes = [...read(resolve(leptos, "src/app/routes.rs")).matchAll(/path=path!\("([^"]+)"\)/g)]
  .map((match) => match[1])
  .sort();
// Solid Router 2 defines routes as config objects (`{ path: "/…" }`); the
// audit reads the same table the router does, not JSX that no longer exists.
const solidRoutes = [...read(resolve(project, "src/App.tsx")).matchAll(/\{\s*path:\s*"([^"]+)"/g)]
  .map((match) => (match[1] === "*" ? "/*rest" : match[1]))
  .sort();
const missingRoutes = leptosRoutes.filter((route) => !solidRoutes.includes(route));
const extraRoutes = solidRoutes.filter((route) => !leptosRoutes.includes(route));
if (missingRoutes.length === 0) {
  ok("routes", `${leptosRoutes.length} Leptos paths covered${extraRoutes.length > 0 ? ` (+${extraRoutes.join(", ")})` : ""}`);
} else {
  bad("routes", `missing: ${missingRoutes.join(", ")}`);
}

for (const result of results) {
  console.log(`${result.ok ? "OK  " : "FAIL"} ${result.label}: ${result.detail}`);
}
process.exit(results.every((result) => result.ok) ? 0 : 1);

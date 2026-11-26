#!/usr/bin/env node
/**
 * Chromium end-to-end check for the Solid Desk against a real Ferris server.
 *
 * This is the visual/functional counterpart of `parity-audit.mjs`. It needs:
 *   - a site served by `ferris serve` (SQLite is enough) and a known admin;
 *   - the Vite dev server (`npm run dev`) proxying `/api` to it;
 *   - Chromium on the host (the browser is not in the dev image).
 *
 *   node scripts/e2e-cdp.mjs --solid http://127.0.0.1:5173 \
 *     --reference http://127.0.0.1:8000   # or `none` --user admin@demo.local \
 *     --password '…' --module Users --doctype Role --edit description
 *
 * It logs in, creates a document over the API (checking the CSRF gate),
 * screenshots the dashboard/list/form in both front ends, measures the named
 * regions, edits and saves the form, deletes the document, and writes
 * `report.json` next to the screenshots.
 */

/**
 * End-to-end harness: real Chromium (CDP), real Ferris server, the Solid app
 * and the Leptos Desk side by side.
 *
 *   node cdp.mjs --solid http://127.0.0.1:5173 --reference http://127.0.0.1:8000   # or `none` \
 *     --user admin@demo.local --password '…' --module Users --doctype Role \
 *     --edit description --out /tmp/opencode/e2e
 */

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const value = process.argv[index];
  if (value.startsWith("--")) args.set(value.slice(2), process.argv[index + 1] ?? "");
}

const SOLID = args.get("solid") ?? "http://127.0.0.1:5173";
// The reference Desk is optional: the product ships the SPA, so the audit can
// run against the server bundle alone (`--reference none`).
const REFERENCE = (args.get("reference") ?? args.get("leptos") ?? "none").trim();
const HAS_REFERENCE = REFERENCE !== "" && REFERENCE !== "none";
const USER = args.get("user") ?? "admin@demo.local";
const PASSWORD = args.get("password") ?? "";
const MODULE = args.get("module") ?? "Users";
const DOCTYPE = args.get("doctype") ?? "Role";
const EDIT_FIELD = args.get("edit") ?? "description";
const OUT = args.get("out") ?? "/tmp/opencode/e2e";
const DEBUG_PORT = Number(args.get("port") ?? "9222");

mkdirSync(OUT, { recursive: true });
const profile = join(OUT, "chromium-profile");
rmSync(profile, { recursive: true, force: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── CDP ─────────────────────────────────────────────────────────────────────
let nextId = 1;
const pending = new Map();
const events = [];
let ws;

function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method}: timeout`));
    }, 30_000);
  });
}

async function connect() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const info = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json();
      ws = new WebSocket(info.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", reject, { once: true });
      });
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(event.data);
        if (message.id && pending.has(message.id)) {
          const { resolve, reject } = pending.get(message.id);
          pending.delete(message.id);
          message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result);
        } else {
          events.push(message);
        }
      });
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error("Chromium did not open its debugging port");
}

async function newPage() {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  for (const domain of ["Page", "Runtime", "Network"]) await send(`${domain}.enable`, {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  }, sessionId);
  return sessionId;
}

async function evaluate(sessionId, expression) {
  const result = await send("Runtime.evaluate", {
    expression, awaitPromise: true, returnByValue: true, userGesture: true,
  }, sessionId);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "evaluate failed");
  return result.result.value;
}

async function waitFor(sessionId, expression, label, timeout = 25_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await evaluate(sessionId, expression)) return;
    } catch {
      // navigation in flight
    }
    await sleep(150);
  }
  throw new Error(`timed out: ${label}`);
}

async function navigate(sessionId, url) {
  await send("Page.navigate", { url }, sessionId);
  // The Leptos form hydrates the debug wasm bundle (~350 MB); a 35 s ceiling
  // is not enough for `readyState` on a cold browser.
  await waitFor(sessionId, "document.readyState === 'complete'", `load ${url}`, 120_000);
  await sleep(700);
}

async function screenshot(sessionId, name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  const path = join(OUT, `${name}.png`);
  writeFileSync(path, Buffer.from(data, "base64"));
  return path;
}

async function setInput(sessionId, selector, value) {
  const ok = await evaluate(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`input not found: ${selector}`);
}

const REGIONS = `(() => {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const box = (selector) => rect(document.querySelector(selector));
  const parentOf = (selector) => {
    const el = document.querySelector(selector);
    return el ? rect(el.parentElement) : null;
  };
  return {
    sidebar: box(".ferris-desk-sidebar, .ferris-desk-sidebar__panel"),
    topbar: box(".ferris-topbar"),
    main: box("main"),
    table: box(".ferris-table"),
    card: parentOf(".ferris-table"),
    row: rect(document.querySelector(".ferris-table tbody tr, .ferris-table__row--virtual")),
    head: box(".ferris-table thead, .ferris-table__head"),
    field: box(".ferris-field"),
    title: box("h1"),
    stack: (() => {
      const out = [];
      let node = document.querySelector("main")?.firstElementChild ?? null;
      for (let depth = 0; depth < 4 && node; depth += 1) {
        out.push({
          tag: node.tagName.toLowerCase(),
          cls: String(node.className).slice(0, 120),
          rect: rect(node),
        });
        node = node.firstElementChild;
      }
      return out;
    })(),
  };
})()`;

const report = { steps: [], screenshots: {}, consoleErrors: [], failedRequests: [] };
let chromium;

try {
  chromium = spawn(process.env.CHROMIUM ?? "/usr/bin/chromium", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`,
    "--window-size=1440,900", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  chromium.stderr.on("data", () => {});

  await connect();
  const page = await newPage();

  // 1. Login through the Solid app.
  await navigate(page, `${SOLID}/login`);
  await waitFor(page, "!!document.querySelector('#login-username, input[autocomplete=username]')", "login form");
  await setInput(page, "#login-username, input[autocomplete=username]", USER);
  await setInput(page, "input[type=password]", PASSWORD);
  await evaluate(page, "document.querySelector('form')?.requestSubmit()");
  await waitFor(page, "location.pathname !== '/login'", "post-login", 30_000);
  report.steps.push({ step: "login", ok: true, path: await evaluate(page, "location.pathname") });
  report.screenshots.solidDashboard = await screenshot(page, "solid-dashboard");

  // 2. Create a document over the API with the session's CSRF token.
  const created = await evaluate(page, `(async () => {
    const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
    const token = session.headers.get('x-csrf-token');
    const body = { role_name: 'E2E ' + Date.now() };
    const response = await fetch('/api/resource/${DOCTYPE}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify(body),
    });
    return { status: response.status, token: Boolean(token), name: body.role_name, text: await response.text() };
  })()`);
  report.steps.push({ step: "create", ...created });
  const name = JSON.parse(created.text).name;
  if (!name) throw new Error("creation did not return a stored name");

  // 3. CSRF must be required.
  const noCsrf = await evaluate(page, `(async () => {
    const response = await fetch('/api/resource/${DOCTYPE}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role_name: 'NoCsrf' }),
    });
    return response.status;
  })()`);
  report.steps.push({ step: "csrf-required", status: noCsrf, ok: noCsrf === 403 });

  // 4. List: Solid and Leptos.
  const listPath = `/desk/${MODULE}/${DOCTYPE}`;
  await navigate(page, `${SOLID}${listPath}`);
  await waitFor(page, "!!document.querySelector('.ferris-table')", "solid list");
  await waitFor(page, "document.querySelectorAll('.ferris-table__row--virtual, .ferris-table tbody tr').length > 0", "solid list rows", 40_000);
  await sleep(1200);
  report.screenshots.solidList = await screenshot(page, "solid-list");
  report.listSolid = await evaluate(page, REGIONS);

  if (HAS_REFERENCE) {
    await navigate(page, `${REFERENCE}${listPath}`);
    await waitFor(page, "!!document.querySelector('.ferris-table, main')", "reference list");
    await waitFor(page, "document.querySelectorAll('.ferris-table__row--virtual, .ferris-table tbody tr').length > 0", "list rows", 90_000);
    await sleep(1200);
    report.screenshots.leptosList = await screenshot(page, "leptos-list");
    report.listLeptos = await evaluate(page, REGIONS);
  }

  // 5. Form: Solid, edit and save.
  const formPath = `${listPath}/${encodeURIComponent(name)}`;
  await navigate(page, `${SOLID}${formPath}`);
  await waitFor(page, "!!document.querySelector('.ferris-field')", "solid form");
  // The provenance names resolve after the document (they are a second fetch);
  // a screenshot taken on the first paint would show the blank placeholder.
  await sleep(1200);
  report.screenshots.solidForm = await screenshot(page, "solid-form");
  report.formSolid = await evaluate(page, REGIONS);

  const edited = `edited by e2e ${Date.now()}`;
  await setInput(page, `#field-${EDIT_FIELD}`, edited);
  const saved = await evaluate(page, `(() => {
    const button = [...document.querySelectorAll('button')]
      .find((node) => node.textContent.trim() === 'Save' && !node.disabled
        && node.offsetParent !== null);
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!saved) throw new Error("Save button not found or disabled");
  await waitFor(page, `(async () => {
    const response = await fetch('/api/resource/${DOCTYPE}/' + encodeURIComponent(${JSON.stringify(name)}));
    if (!response.ok) return false;
    const body = await response.json();
    return body[${JSON.stringify(EDIT_FIELD)}] === ${JSON.stringify(edited)};
  })()`, "saved description", 25_000);
  report.steps.push({ step: "form-save", ok: true, field: EDIT_FIELD, value: edited });

  // 6. The same form in the Leptos Desk.
  if (HAS_REFERENCE) {
    await navigate(page, `${REFERENCE}${formPath}`);
    await waitFor(page, "!!document.querySelector('.ferris-field, form')", "reference form");
    report.screenshots.leptosForm = await screenshot(page, "leptos-form");
    report.formLeptos = await evaluate(page, REGIONS);
  }

  // 7. Clean up.
  const removed = await evaluate(page, `(async () => {
    const session = await fetch('/api/auth/session');
    const token = session.headers.get('x-csrf-token');
    const response = await fetch('/api/resource/${DOCTYPE}/' + encodeURIComponent(${JSON.stringify(name)}), {
      method: 'DELETE', headers: { 'x-csrf-token': token },
    });
    return response.status;
  })()`);
  report.steps.push({ step: "delete", status: removed });
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  for (const event of events) {
    if (event.method === "Runtime.consoleAPICalled" && event.params.type === "error") {
      report.consoleErrors.push(event.params.args.map((a) => a.value ?? a.description).join(" "));
    }
    if (event.method === "Network.responseReceived" && event.params.response.status >= 400
        && !event.params.response.url.includes("/api/auth/session")) {
      report.failedRequests.push(`${event.params.response.status} ${event.params.response.url}`);
    }
    if (event.method === "Network.loadingFailed" && !event.params.errorText.includes("ERR_ABORTED")) {
      report.failedRequests.push(`FAILED ${event.params.errorText} ${event.params.requestId}`);
    }
  }
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
  try { chromium?.kill("SIGKILL"); } catch { /* gone */ }
  console.log(JSON.stringify(report, null, 2));
}

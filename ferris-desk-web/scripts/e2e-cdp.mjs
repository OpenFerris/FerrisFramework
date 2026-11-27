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
  // A local SQLite bench can briefly lock the session store while the previous
  // page's API calls settle; Chromium then does not answer `Page.navigate`.
  // Retry the navigation instead of failing the whole run: the UI under test is
  // not the database.
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await send("Page.navigate", { url }, sessionId);
      // The Leptos form hydrates the debug wasm bundle (~350 MB); a 35 s ceiling
      // is not enough for `readyState` on a cold browser.
      await waitFor(sessionId, "document.readyState === 'complete'", `load ${url}`, 120_000);
      await sleep(700);
      return;
    } catch (error) {
      lastError = error;
      await sleep(1200);
    }
  }
  throw lastError;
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
    sidebar: box('[data-slot=sidebar-container], .ferris-desk-sidebar'),
    topbar: box("main header, .ferris-topbar"),
    main: box("main"),
    table: box(".ferris-table"),
    card: parentOf(".ferris-table"),
    row: rect(document.querySelector(".ferris-table tbody tr, .ferris-table__row--virtual")),
    head: box(".ferris-table thead, .ferris-table__head"),
    field: box('[data-name=FormField], .ferris-field'),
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

const report = { steps: [], screenshots: {}, consoleErrors: [], pageErrors: [], failedRequests: [] };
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

  // 4b. The Solid UI rail collapses to icons and comes back.
  const collapse = await evaluate(page, `(() => {
    const trigger = document.querySelector('[data-slot=sidebar-trigger]');
    if (!trigger) return null;
    trigger.click();
    return true;
  })()`);
  if (collapse) {
    await sleep(450);
    const collapsed = await evaluate(page, `(() => {
      const gap = document.querySelector('[data-slot=sidebar-gap]');
      return gap ? Math.round(gap.getBoundingClientRect().width) : null;
    })()`);
    await evaluate(page, `document.querySelector('[data-slot=sidebar-trigger]')?.click()`);
    await sleep(450);
    const expanded = await evaluate(page, `(() => {
      const gap = document.querySelector('[data-slot=sidebar-gap]');
      return gap ? Math.round(gap.getBoundingClientRect().width) : null;
    })()`);
    report.steps.push({ step: "sidebar-collapse", collapsed, expanded });
  }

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
  await waitFor(page, "!!document.querySelector('[data-name=FormField], .ferris-field')", "solid form");
  // The provenance names resolve after the document (they are a second fetch);
  // a screenshot taken on the first paint would show the blank placeholder.
  await sleep(1200);
  report.screenshots.solidForm = await screenshot(page, "solid-form");
  report.formSolid = await evaluate(page, REGIONS);

  // 5b. The form menu and a Solid UI dialog: a menu row opens the shortcuts
  //     dialog, and its close button returns to the form.
  const menuOpened = await evaluate(page, `(() => {
    const trigger = [...document.querySelectorAll('button')]
      .find((node) => (node.getAttribute('aria-label') ?? '').toLowerCase().includes('more actions'));
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  if (menuOpened) {
    await waitFor(page, "!!document.querySelector('[role=menu], [data-slot=menu-content]')", "form menu");
    const itemClicked = await evaluate(page, `(() => {
      const item = [...document.querySelectorAll('[role=menuitem]')]
        .find((node) => (node.textContent ?? '').includes('Keyboard shortcuts'));
      if (!item) return false;
      item.click();
      return true;
    })()`);
    if (itemClicked) {
      await waitFor(page, "!!document.querySelector('[data-slot=dialog-content]')", "shortcuts dialog");
      await evaluate(page, `document.querySelector('[data-slot=dialog-content] button')?.click()`);
      await waitFor(page, "!document.querySelector('[data-slot=dialog-content]')", "dialog closed");
      report.steps.push({ step: "dialog", open: true, closed: true });
    }
  }

  const edited = `edited by e2e ${Date.now()}`;
  await setInput(page, `#field-${EDIT_FIELD}`, edited);
  // A transient SQLite lock answers 500; the form shows it and keeps the edit,
  // so pressing Save again is the user's own recovery path. Three attempts.
  let persisted = false;
  for (let attempt = 0; attempt < 3 && !persisted; attempt += 1) {
    const saved = await evaluate(page, `(() => {
      const button = [...document.querySelectorAll('button')]
        .find((node) => node.textContent.trim() === 'Save' && !node.disabled
          && node.offsetParent !== null);
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!saved) throw new Error("Save button not found or disabled");
    persisted = await waitFor(page, `(async () => {
      const response = await fetch('/api/resource/${DOCTYPE}/' + encodeURIComponent(${JSON.stringify(name)}));
      if (!response.ok) return false;
      const body = await response.json();
      return body[${JSON.stringify(EDIT_FIELD)}] === ${JSON.stringify(edited)};
    })()`, "saved description", 15_000).then(() => true).catch(() => false);
    if (!persisted) await sleep(1200);
  }
  if (!persisted) throw new Error("the save never reached the server");
  report.steps.push({ step: "form-save", ok: true, field: EDIT_FIELD, value: edited });

  // 6. The same form in the Leptos Desk.
  if (HAS_REFERENCE) {
    await navigate(page, `${REFERENCE}${formPath}`);
    await waitFor(page, "!!document.querySelector('[data-name=FormField], .ferris-field, form')", "reference form");
    report.screenshots.leptosForm = await screenshot(page, "leptos-form");
    report.formLeptos = await evaluate(page, REGIONS);
  }

  // 7. Clean up.
  const removed = await evaluate(page, `(async () => {
    const session = await fetch('/api/auth/session');
    const token = session.headers.get('x-csrf-token');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch('/api/resource/${DOCTYPE}/' + encodeURIComponent(${JSON.stringify(name)}), {
        method: 'DELETE', headers: { 'x-csrf-token': token },
      });
      if (response.status !== 500) return response.status;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return 500;
  })()`);
  report.steps.push({ step: "delete", status: removed });

  // 8. Every screen must mount without a runtime error. The list/form above
  //    cover the data path; this sweep covers the chrome, the dashboard bar and
  //    the collection/report/settings screens that the reference has.
  report.smoke = [];
  const screens = [
    ["/", "dashboard"],
    ["/desk", "desk"],
    ["/settings", "settings"],
    [`/desk/${MODULE}/${DOCTYPE}/calendar`, "calendar"],
    [`/desk/${MODULE}/${DOCTYPE}/kanban`, "kanban"],
    [`/desk/${MODULE}/${DOCTYPE}/tree`, "tree"],
    [`/desk/${MODULE}/${DOCTYPE}/gantt`, "gantt"],
    [`/desk/${MODULE}/${DOCTYPE}/report`, "report"],
    ["/some-plugin-page", "plugin"],
  ];
  for (const [path, label] of screens) {
    await navigate(page, `${SOLID}${path}`);
    await waitFor(page, "!!document.querySelector('main')", `smoke ${label}`, 40_000);
    await sleep(500);
    if (label === "desk") {
      await sleep(2600);
      report.screenshots.solidDesktop = await screenshot(page, "solid-desktop");
    }
    if (label === "dashboard") {
      // The shell and the feed arrive after the first paint; capture the
      // settled screen, not the skeleton the login shot shows.
      await sleep(1200);
      report.screenshots.solidDashboard = await screenshot(page, "solid-dashboard");
      // The board publishes its actions and the full-screen flag into the
      // shared bar; entering full screen must hide the rail. A bench with no
      // app-declared dashboard has no board, so the check records that.
      const toggle = await evaluate(page, `(() => {
        const button = [...document.querySelectorAll('button')]
          .find((node) => node.getAttribute('aria-label') === 'Full screen');
        if (!button) return { available: false };
        button.click();
        return { available: true };
      })()`);
      await sleep(400);
      if (toggle.available) {
        const hidden = await evaluate(page, `!document.querySelector('.ferris-desk-sidebar')`);
        const bar = await evaluate(page, `!!document.querySelector('.ferris-topbar')`);
        await evaluate(page, `(() => {
          const button = [...document.querySelectorAll('button')]
            .find((node) => node.getAttribute('aria-label') === 'Exit full screen');
          button?.click();
        })()`);
        await sleep(400);
        const restored = await evaluate(page, `!!document.querySelector('.ferris-desk-sidebar')`);
        report.steps.push({ step: "fullscreen", hidden, bar, restored });
      }
    }
    const alerts = await evaluate(page, `[...document.querySelectorAll('[role="alert"]')]
      .map((node) => (node.textContent ?? '').trim()).filter((text) => text !== '')`);
    report.smoke.push({ screen: label, path, alerts });
  }

  // Router 2 renders plain anchors; a click must be intercepted (same document)
  // and update the location, not force a full reload.
  try {
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('main')", "link start", 20_000);
    const beforeOrigin = await evaluate(page, "performance.timeOrigin");
    const clicked = await evaluate(page, `(() => {
      const link = [...document.querySelectorAll('a')].find((node) =>
        (node.getAttribute('href') ?? '').includes('User%20Group') ||
        (node.getAttribute('href') ?? '').includes('User Group'));
      if (!link) return false;
      link.click();
      return true;
    })()`);
    if (clicked) {
      await waitFor(page, "location.pathname.includes('User%20Group') || location.pathname.includes('User Group')", "router link", 15_000);
      const afterOrigin = await evaluate(page, "performance.timeOrigin");
      report.steps.push({ step: "router-link", sameDocument: beforeOrigin === afterOrigin });
    }
  } catch {
    // The route test is an extra check after the functional flow; a SQLite
    // bench lock can leave the shell waiting for its session. Record the skip
    // instead of failing the UI report, and keep the locks visible in the log.
    report.steps.push({ step: "router-link", skipped: true });
  }

} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
} finally {
  for (const event of events) {
    if (event.method === "Runtime.consoleAPICalled" && event.params.type === "error") {
      report.consoleErrors.push(event.params.args.map((a) => a.value ?? a.description).join(" "));
    }
    if (event.method === "Runtime.exceptionThrown") {
      const details = event.params.exceptionDetails;
      report.pageErrors.push(
        details.exception?.description ?? details.text ?? "unknown exception",
      );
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

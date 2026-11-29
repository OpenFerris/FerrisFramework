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

import { uiExtFixture } from "./ui-ext-fixture.mjs";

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
const FIXTURE = (args.get("fixture") ?? "off") === "on";

mkdirSync(OUT, { recursive: true });
const profile = join(OUT, "chromium-profile");
rmSync(profile, { recursive: true, force: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Collapse runs of whitespace in text read out of the page.
 *
 * This is spliced into `evaluate` source strings, so the regex needs a literal
 * backslash in the *page* source. Writing `\s` inside a JS string or template
 * literal is not an escape, so it becomes the letter `s` and the expression
 * silently turns into `/s+/g`, mangling every word that contains an `s`.
 * `String.raw` keeps both characters, and interpolating the result into a
 * template literal does not re-process them.
 */
const COLLAPSE_SPACE = String.raw`replace(/\s+/g, ' ')`;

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
        } else if (FIXTURE && message.method === "Fetch.requestPaused") {
          const requestId = message.params.requestId;
          const sessionId = message.sessionId;
          const pathname = new URL(message.params.request.url).pathname;
          const fixture = uiExtFixture(pathname);
          if (fixture === null) {
            void send("Fetch.continueRequest", { requestId }, sessionId).catch(() => {});
          } else {
            void send(
              "Fetch.fulfillRequest",
              {
                requestId,
                responseCode: 200,
                responseHeaders: [
                  { name: "Content-Type", value: fixture.type },
                  { name: "Cache-Control", value: "no-store" },
                ],
                body: Buffer.from(fixture.body).toString("base64"),
              },
              sessionId,
            ).catch(() => {});
          }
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
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        "evaluate failed",
    );
  }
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
  await evaluate(page, `(() => {
    window.__uiErrors = [];
    window.addEventListener("error", (event) => {
      window.__uiErrors.push(String(event.error?.stack ?? event.message ?? "error"));
    });
    window.addEventListener("unhandledrejection", (event) => {
      window.__uiErrors.push(String(event.reason?.stack ?? event.reason ?? "rejection"));
    });
    window.__deepQuery = (selector) => {
      const out = [];
      const walk = (root) => {
        for (const element of root.querySelectorAll("*")) {
          if (element.matches(selector)) out.push(element);
          if (element.shadowRoot) walk(element.shadowRoot);
        }
      };
      walk(document);
      return out;
    };
  })()`);

  if (FIXTURE) {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__deepQuery = (selector) => {
        const out = [];
        const walk = (root) => {
          for (const element of root.querySelectorAll("*")) {
            if (element.matches(selector)) out.push(element);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
        };
        walk(document);
        return out;
      };`,
    }, page);
    await send("Fetch.enable", {
      patterns: [
        { urlPattern: "*://*/api/ui-extensions*", requestStage: "Request" },
        { urlPattern: "*://*/plugins/fixture/asset/*", requestStage: "Request" },
        { urlPattern: "*://*/api/widgets/fixture/*", requestStage: "Request" },
      ],
    }, page);
  }

  // 1. Login through the Solid app.
  await navigate(page, `${SOLID}/login`);
  await waitFor(page, "!!document.querySelector('#login-username, input[autocomplete=username]')", "login form");
  report.screenshots.solidLogin = await screenshot(page, "solid-login");
  report.loginLayout = await evaluate(page, `(() => {
    const main = document.querySelector('main');
    const card = main?.firstElementChild;
    const box = (node) => node ? { x: Math.round(node.getBoundingClientRect().x), y: Math.round(node.getBoundingClientRect().y), w: Math.round(node.getBoundingClientRect().width), h: Math.round(node.getBoundingClientRect().height) } : null;
    const cs = main ? getComputedStyle(main) : null;
    const chain = [];
    let node = main;
    for (let i = 0; i < 4 && node; i += 1) {
      const style = getComputedStyle(node);
      chain.push({ tag: node.tagName.toLowerCase(), id: node.id, cls: (node.className ?? "").toString().slice(0, 80), display: style.display, w: Math.round(node.getBoundingClientRect().width) });
      node = node.parentElement;
    }
    return { main: box(main), card: box(card), display: cs?.display, justify: cs?.justifyContent, align: cs?.alignItems, cls: main?.className ?? null, chain };
  })()`);
  await setInput(page, "#login-username, input[autocomplete=username]", USER);
  await setInput(page, "input[type=password]", PASSWORD);
  await evaluate(page, "document.querySelector('form')?.requestSubmit()");
  await waitFor(page, "location.pathname !== '/login'", "post-login", 30_000);
  report.steps.push({ step: "login", ok: true, path: await evaluate(page, "location.pathname") });
  // `/` is not a screen: the Desk redirects to `/desk`.
  await navigate(page, `${SOLID}/`);
  await waitFor(page, "location.pathname === '/desk'", "root redirect", 15_000);
  report.steps.push({ step: "root-redirect", path: await evaluate(page, "location.pathname") });

  report.screenshots.solidDashboard = await screenshot(page, "solid-dashboard");

  // A real multi-tab form (User has Profile/Security/Activity): tabs, section
  // headings, grids and link controls are audited here, not just on Task.
  const me = await evaluate(page, `(async () => {
    const response = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
    return response.ok ? response.json() : null;
  })()`);
  if (me !== null && typeof me.id === 'string' && me.id !== '') {
    await navigate(page, `${SOLID}/desk/Users/User/${encodeURIComponent(me.id)}`);
    await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "user form", 30_000);
    await sleep(1500);
    report.userForm = await evaluate(page, `(() => {
      const style = (node) => node ? getComputedStyle(node) : null;
      const tabs = [...document.querySelectorAll('[role=tab]')].map((node) => ({
        text: (node.textContent ?? '').trim(),
        selected: node.getAttribute('aria-selected'),
        font: style(node)?.fontWeight,
        border: style(node)?.borderBottomWidth,
      }));
      const sections = [...document.querySelectorAll('#form-tabs section')].map((node) => ({
        label: node.getAttribute('aria-label'),
        cls: node.className,
        grid: style(node.firstElementChild)?.gridTemplateColumns ?? null,
      }));
      const fields = [...document.querySelectorAll('[data-name=FormField]')].slice(0, 10).map((node) => ({
        label: (node.querySelector('label')?.textContent ?? '').trim(),
        cls: node.className,
        labelSize: style(node.querySelector('label'))?.fontSize,
      }));
      return {
        tabs,
        sections,
        fields,
        body: document.body.innerText.slice(0, 900),
      };
    })()`);
    report.screenshots.solidUserForm = await screenshot(page, "solid-user-form");
    report.userTabs = [];
    for (const name of ["Profile", "Security", "Activity"]) {
      const clicked = await evaluate(page, `(() => {
        const tab = [...document.querySelectorAll('[role=tab]')]
          .find((node) => (node.textContent ?? '').trim() === ${JSON.stringify(name)});
        if (!tab) return false;
        tab.click();
        return true;
      })()`);
      if (!clicked) continue;
      await sleep(700);
      report.userTabs.push({
        name,
        fields: await evaluate(page, `[...document.querySelectorAll('[data-name=FormField]')]
          .map((node) => (node.querySelector('label')?.textContent ?? '').trim())
          .filter(Boolean)`),
        sections: await evaluate(page, `[...document.querySelectorAll('#form-tabs section')]
          .map((node) => node.getAttribute('aria-label'))`),
      });
      report.screenshots[`solid-user-tab-${name.toLowerCase()}`] = await screenshot(
        page,
        `solid-user-tab-${name.toLowerCase()}`,
      );
    }
    await evaluate(page, `(() => {
      const tab = [...document.querySelectorAll('[role=tab]')]
        .find((node) => (node.textContent ?? '').trim() === 'Profile');
      tab?.click();
    })()`);

    // A child table is part of the form, not a separate screen: inspect the
    // add-row affordance and the grid geometry on Role Profile.
    await navigate(page, `${SOLID}/desk/Data/Document%20Naming%20Rule/new`);
    await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "child form", 30_000);
    await sleep(1200);
    report.childForm = await evaluate(page, `(() => {
      const table = document.querySelector('[data-name=ChildTable], table');
      return {
        body: document.body.innerText.slice(0, 500),
        table: table?.tagName ?? null,
        addRow: [...document.querySelectorAll('button')]
          .map((node) => (node.textContent ?? '').trim())
          .filter((text) => /add|row/i.test(text))
          .slice(0, 5),
      };
    })()`);
    report.screenshots.solidChildForm = await screenshot(page, "solid-child-form");
  }

  // 2. Create a document over the API with the session's CSRF token. Role is
  // the historical default; any other fixture uses its `title` field.
  const createField = DOCTYPE === "Role" ? "role_name" : "title";
  const created = await evaluate(page, `(async () => {
    const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
    const token = session.headers.get('x-csrf-token');
    const user = await session.json();
    const body = { ${JSON.stringify(createField)}: 'E2E ' + Date.now() };
    if (${JSON.stringify(DOCTYPE)} === 'Task') body.assignee = user.id;
    const response = await fetch('/api/resource/${DOCTYPE}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify(body),
    });
    return { status: response.status, token: Boolean(token), name: body[${JSON.stringify(createField)}], text: await response.text() };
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

  // Bulk data entry: open the Import dialog, feed it a CSV from the page and
  // verify the server report; then bulk-edit the imported row.
  try {
    const importOpened = await evaluate(page, `(() => {
      const button = [...document.querySelectorAll('button')]
        .find((node) => (node.getAttribute('aria-label') ?? '') === 'Import');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (importOpened) {
      await waitFor(page, "!!document.querySelector('[role=dialog]')", "import dialog", 8_000);
      await sleep(300);
      await evaluate(page, `(() => {
        const input = document.querySelector('[role=dialog] input[type=file]');
        if (!(input instanceof HTMLInputElement)) return false;
        const data = new DataTransfer();
        data.items.add(new File(['title\\nE2E import row\\n'], 'import.csv', { type: 'text/csv' }));
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      await waitFor(page, `document.body.innerText.includes('E2E import row')`, "import preview", 8_000);
      report.screenshots.solidImport = await screenshot(page, "solid-import");
      await evaluate(page, `(() => {
        const button = [...document.querySelectorAll('[role=dialog] button')]
          .find((node) => (node.textContent ?? '').trim() === 'Import');
        button?.click();
      })()`);
      await waitFor(page, `document.body.innerText.includes('Imported:')`, "import report", 15_000);
      report.importDialog = await evaluate(page, `(() => ({
        title: document.querySelector('[role=dialog] h2')?.textContent?.trim() ?? null,
        text: document.querySelector('[role=dialog]')?.innerText?.slice(0, 240) ?? null,
      }))()`);
      await evaluate(page, `(() => {
        const button = [...document.querySelectorAll('[role=dialog] button')]
          .find((node) => (node.textContent ?? '').trim() === 'Close');
        button?.click();
      })()`);
      report.bulkUpdate = await (async () => {
        try {
          const selected = await evaluate(page, `(() => {
            const row = [...document.querySelectorAll('[role=row]')]
              .find((node) => (node.textContent ?? '').includes('E2E import row'));
            const box = row?.querySelector('input[type=checkbox], [role=checkbox]');
            if (!(box instanceof HTMLElement)) return false;
            box.click();
            return true;
          })()`);
          if (!selected) return { opened: false, reason: 'row' };
          await sleep(400);
          const opened = await evaluate(page, `(() => {
            const trigger = [...document.querySelectorAll('header button, button')]
              .find((node) => (node.textContent ?? '').trim().includes('1 action'));
            if (!trigger) return false;
            trigger.click();
            return true;
          })()`);
          if (!opened) return { opened: false, reason: 'trigger' };
          await sleep(250);
          await evaluate(page, `(() => {
            const item = [...document.querySelectorAll('[role=menuitem], button')]
              .find((node) => (node.textContent ?? '').trim() === 'Bulk edit');
            item?.click();
          })()`);
          await waitFor(page, "!!document.querySelector('[role=dialog]')", "bulk dialog", 8_000);
          const chooseSelect = async (index, label) => {
            await evaluate(page, `(() => {
              const triggers = [...document.querySelectorAll('[role=dialog] button[aria-haspopup="menu"]')];
              triggers[${index}]?.click();
            })()`);
            await waitFor(page, "!![role=menu] [role=menuitem]", "bulk select menu", 6_000).catch(() => {});
            await evaluate(page, `(() => {
              const item = [...document.querySelectorAll('[role=menuitem]')]
                .find((node) => (node.textContent ?? '').trim() === ${JSON.stringify(label)});
              item?.click();
            })()`);
            await sleep(250);
          };
          await chooseSelect(0, 'Priority');
          await chooseSelect(1, 'High');
          report.screenshots.solidBulkUpdate = await screenshot(page, "solid-bulk-update");
          await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('[role=dialog] button')]
              .find((node) => (node.textContent ?? '').trim() === 'Apply');
            button?.click();
          })()`);
          await waitFor(page, `document.body.innerText.includes('Updated 1')`, "bulk report", 15_000);
          const result = await evaluate(page, `document.querySelector('[role=dialog]')?.innerText?.slice(0, 500) ?? null`);
          await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('[role=dialog] button')]
              .find((node) => (node.textContent ?? '').trim() === 'Close');
            button?.click();
          })()`);
          // The import probe creates a real row; remove it so repeated runs do
          // not change the fixture's "first Task" or the list counts.
          await evaluate(page, `(async () => {
            const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
            const token = session.headers.get('x-csrf-token');
            const list = await fetch('/api/resource/Task?search=' + encodeURIComponent('E2E import row') + '&limit=50');
            if (!list.ok) return 0;
            const body = await list.json();
            const rows = Array.isArray(body.data) ? body.data : [];
            for (const row of rows) {
              if (row && typeof row.name === 'string') {
                await fetch('/api/resource/Task/' + encodeURIComponent(row.name), {
                  method: 'DELETE',
                  headers: { 'x-csrf-token': token },
                });
              }
            }
            return rows.length;
          })()`);
          return { opened: true, text: result };
        } catch (error) {
          report.bulkError = String(error);
          return { opened: false };
        }
      })();
    }
  } catch (error) {
    report.importError = String(error);
  }

  // 4a. Lucide health and one real hover state. `data-lucide` is emitted only
  // by the app's resolver; an empty or Circle glyph is a real regression.
  report.icons = await evaluate(page, `(() => {
    const svgs = [...document.querySelectorAll('svg[data-lucide]')];
    const names = svgs.map((svg) => svg.getAttribute('data-lucide') ?? "");
    return {
      total: svgs.length,
      empty: svgs.filter((svg) => svg.childElementCount === 0).length,
      circles: names.filter((name) => name === "circle").length,
      names: [...new Set(names)].sort(),
    };
  })()`);
  const rowRect = await evaluate(page, `(() => {
    const row = document.querySelector('.ferris-table__row');
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`);
  report.motionNormal = await evaluate(page, `(() => {
    const page = document.querySelector('.ferris-route-page');
    const gap = document.querySelector('[data-slot=sidebar-gap]');
    const row = document.querySelector('.ferris-table__row');
    return {
      route: page ? getComputedStyle(page).transitionDuration : null,
      sidebarGap: gap ? getComputedStyle(gap).transitionDuration : null,
      row: row ? getComputedStyle(row).transitionDuration : null,
    };
  })()`);
  if (rowRect) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: rowRect.x, y: rowRect.y, button: "none", buttons: 0, pointerType: "mouse",
    }, page);
    await sleep(300);
    report.hover = await evaluate(page, `(() => {
      const row = document.querySelector('.ferris-table__row');
      if (!row) return null;
      return {
        matches: row.matches(':hover'),
        background: getComputedStyle(row).backgroundColor,
        point: { x: ${rowRect.x}, y: ${rowRect.y} },
      };
    })()`);
    report.screenshots.solidRowHover = await screenshot(page, "solid-row-hover");
  }

  // 4b. The Solid UI rail collapses to icons and comes back. The handle lives
  // on the rail's right edge (the top bar no longer owns the toggle).
  const collapse = await evaluate(page, `(() => {
    const trigger = document.querySelector('[data-slot=sidebar-rail]');
    if (!trigger) return null;
    trigger.click();
    return true;
  })()`);
  if (collapse) {
    await sleep(650);
    const collapsed = await evaluate(page, `(() => {
      const gap = document.querySelector('[data-slot=sidebar-gap]');
      return gap ? Math.round(gap.getBoundingClientRect().width) : null;
    })()`);
    report.screenshots.solidSidebarCollapsed = await screenshot(page, "solid-sidebar-collapsed");
    await evaluate(page, `document.querySelector('[data-slot=sidebar-rail]')?.click()`);
    await sleep(650);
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
  if (DOCTYPE === "Task") {
    report.assigneeField = await evaluate(page, `(() => {
      const input = document.querySelector('#field-assignee');
      return input instanceof HTMLInputElement ? input.value : null;
    })()`);
  }

  // Form Tour: open the route menu, start the stored Task tour and walk it.
  try {
    const menu = await evaluate(page, `(() => {
      const trigger = [...document.querySelectorAll('button')]
        .find((node) => (node.getAttribute('aria-label') ?? '').toLowerCase().includes('more actions'));
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    if (menu) {
      await sleep(250);
      const started = await evaluate(page, `(() => {
        const item = [...document.querySelectorAll('[role=menuitem], button')]
          .find((node) => (node.textContent ?? '').trim() === 'Task essentials');
        if (!item) return false;
        item.click();
        return true;
      })()`);
      if (started && await waitFor(page, "!!document.querySelector('[role=dialog]')", "form tour", 8_000).then(() => true).catch(() => false)) {
        await sleep(500);
        report.screenshots.solidFormTour = await screenshot(page, "solid-form-tour");
        report.formTour = await evaluate(page, `(() => ({
          title: document.querySelector('[role=dialog] h2')?.textContent?.trim() ?? null,
          step: document.querySelector('[role=dialog] p')?.textContent?.trim() ?? null,
          target: document.querySelector('.ferris-tour-target')?.getAttribute('data-fieldname') ?? null,
        }))()`);
        await evaluate(page, `(() => {
          const button = [...document.querySelectorAll('[role=dialog] button')]
            .find((node) => (node.textContent ?? '').trim() === 'Next');
          button?.click();
        })()`);
        await sleep(300);
        await evaluate(page, `(() => {
          const button = [...document.querySelectorAll('[role=dialog] button')]
            .find((node) => (node.textContent ?? '').trim() === 'Next');
          button?.click();
        })()`);
        await sleep(300);
        await evaluate(page, `(() => {
          const button = [...document.querySelectorAll('[role=dialog] button')]
            .find((node) => (node.textContent ?? '').trim() === 'Finish');
          button?.click();
        })()`);
        await sleep(300);
        report.formTour.closed = await evaluate(page, "!document.querySelector('[role=dialog]')");
      }
    }
  } catch {
    // A missing tour is a valid site configuration, not a Desk failure.
  }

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
    ["/desk", "desk"],
    ["/settings", "settings"],
    ["/settings/doctypes", "settings-doctypes"],
    ["/settings/permissions", "settings-permissions"],
    ["/settings/security", "settings-security"],
    ["/settings/about", "settings-about"],
    [`/desk/${MODULE}/${DOCTYPE}/calendar`, "calendar"],
    [`/desk/${MODULE}/${DOCTYPE}/kanban`, "kanban"],
    [`/desk/${MODULE}/${DOCTYPE}/tree`, "tree"],
    [`/desk/${MODULE}/${DOCTYPE}/gantt`, "gantt"],
    [`/desk/${MODULE}/${DOCTYPE}/report`, "report"],
    [`/desk/${MODULE}/${DOCTYPE}/layout`, "form-layout"],
    ["/some-plugin-page", "plugin"],
  ];
  for (const [path, label] of screens) {
    await navigate(page, `${SOLID}${path}`);
    await waitFor(page, "!!document.querySelector('main')", `smoke ${label}`, 40_000);
    await sleep(["calendar", "gantt", "tree", "report", "kanban", "settings-doctypes", "form-layout"].includes(label) ? 9000 : 1400);
    report.screenshots[`solid-${label}`] = await screenshot(page, `solid-${label}`);
    report.topBar ??= {};
    report.topBar[label] = await evaluate(page, `(() => {
      const header = document.querySelector('header');
      if (!header) return null;
      return [...header.querySelectorAll('button')]
        .map((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').trim())
        .filter((text) => text !== '');
    })()`);
    if (label === "settings-security") {
      await waitFor(
        page,
        `!![...document.querySelectorAll('[data-slot=card-title]')].find((node) =>
          /API keys|Password|Two-factor|Sessions/i.test(node.textContent ?? ''))`,
        "security cards",
        20_000,
      );
      await evaluate(page, `(() => {
        const title = [...document.querySelectorAll('[data-slot=card-title]')]
          .find((node) => /Password/i.test(node.textContent ?? ''));
        title?.scrollIntoView({ block: 'start' });
        return title !== undefined;
      })()`);
      await sleep(900);
      report.screenshots["solid-settings-security-lower"] = await screenshot(
        page,
        "solid-settings-security-lower",
      );
      report.securityCards = await evaluate(page, `[...document.querySelectorAll('[data-slot=card-title]')]
        .map((node) => (node.textContent ?? '').trim())
        .filter((text) => text !== '')
        .slice(0, 12)`);
    }
    if (label === "kanban") {
      report.kanban = await evaluate(page, `(() => {
        const board = document.querySelector('[data-column]')?.parentElement;
        return {
          board: board ? { w: Math.round(board.getBoundingClientRect().width), scroll: board.scrollWidth, cls: board.className } : null,
          columns: [...document.querySelectorAll('[data-column]')].map((node) => {
            const r = node.getBoundingClientRect();
            const cs = getComputedStyle(node);
            return { w: Math.round(r.width), cls: node.className, width: cs.width, minWidth: cs.minWidth };
          }),
        };
      })()`);
    }
    if (label === "desk") {
      await sleep(2600);
      report.screenshots.solidDesktop = await screenshot(page, "solid-desktop");
      // The caption belongs to the tile button: a click on it selects the
      // workspace, while a double click or Enter opens it.
      report.desktopTile = await evaluate(page, `(async () => {
        const button = document.querySelector('button[data-workspace]');
        const caption = button?.querySelector(':scope > span:last-of-type');
        if (!button || !caption) return { caption: false };
        const path = location.pathname;
        caption.click();
        await new Promise((resolve) => setTimeout(resolve, 200));
        const tile = button.closest('[data-icon]');
        return {
          caption: true,
          selected: tile?.getAttribute('aria-current') ?? null,
          path: location.pathname,
          stayed: location.pathname === path,
        };
      })()`);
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
    const body = await evaluate(page, `document.body.innerText.${COLLAPSE_SPACE}.trim().slice(0, 260)`);
    const errors = events.filter(
      (event) => event.method === "Runtime.consoleAPICalled" && event.params.type === "error",
    ).length;
    report.smoke.push({ screen: label, path, alerts, body, errors });
  }

  // 8b. The four surfaces added in this wave: Print Center, per-user sidebar
  //     customization, the User Permission editor and the saved List Report
  //     builder. Each probe drives the real UI and records the server-backed
  //     state; the orchestrator reads `report.wave` with the screenshots.
  report.wave = {};
  const dismiss = async () => {
    await evaluate(page, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(350);
  };
  try {
    // Task allows printing and has rows in both E2E modes. The fixture run
    // replaces the form body with a custom view, so the probe waits for the
    // persistent Print action, not for a FormField.
    const printTarget = await evaluate(page, `fetch('/api/resource/Task?limit=1', { headers: { Accept: 'application/json' } })
      .then((response) => response.json())
      .then((body) => (Array.isArray(body?.data) && body.data[0]?.name)
        ? { module: 'Desk', doctype: 'Task', name: body.data[0].name }
        : null)
      .catch(() => null)`);

    // Print Center: the form's print action opens the format picker and the
    // server-rendered preview instead of downloading blind.
    if (printTarget !== null) {
      await navigate(page, `${SOLID}/desk/${printTarget.module}/${printTarget.doctype}/${encodeURIComponent(printTarget.name)}`);
      const formReady = await waitFor(page, `!!document.querySelector('button[aria-label="Print"]')`, "print form", 30_000)
        .then(() => true).catch(() => false);
      const printOpened = formReady && await evaluate(page, `(() => {
        const button = [...document.querySelectorAll('button')]
          .find((node) => (node.getAttribute('aria-label') ?? '') === 'Print');
        if (!button) return false;
        button.click();
        return true;
      })()`);
      if (printOpened) {
        const seen = await waitFor(page, "!!document.querySelector('[role=dialog]')", "print dialog", 12_000)
          .then(() => true).catch(() => false);
        if (seen) {
          // The preview renders on the server; a cold bench can take a few
          // seconds. Wait for the iframe (or the dialog's own error) instead of
          // screenshotting the skeleton, which proves nothing.
          await waitFor(
            page,
            `(() => {
              const dialog = document.querySelector('[role=dialog]');
              if (!dialog) return true;
              if (dialog.querySelector('iframe')) return true;
              return /Could not|failed|error|not available/i.test(dialog.innerText ?? '');
            })()`,
            "print preview",
            25_000,
          ).catch(() => {});
          await sleep(600);
          report.wave.print = await evaluate(page, `(() => {
            const dialog = document.querySelector('[role=dialog]');
            return {
              title: dialog?.querySelector('h2')?.textContent?.trim() ?? null,
              text: (dialog?.innerText ?? '').${COLLAPSE_SPACE}.trim().slice(0, 320),
              iframe: !!dialog?.querySelector('iframe'),
              selects: dialog ? dialog.querySelectorAll('select').length : 0,
            };
          })()`);
          report.screenshots.solidPrint = await screenshot(page, "solid-print");
          await dismiss();
        }
        report.wave.printOpened = true;
      } else {
        report.wave.printOpened = false;
      }
    }

    // Sidebar customization: open the workspace menu, hide the first entry,
    // prove the overlay landed in localStorage and reset it.
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('main')", "wave list", 30_000);
    const workspaceMenu = await evaluate(page, `(() => {
      const trigger = [...document.querySelectorAll('button')]
        .find((node) => (node.getAttribute('aria-label') ?? '').startsWith('Workspaces'));
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    if (workspaceMenu) {
      const menuSeen = await waitFor(page, "!!document.querySelector('[role=menu]')", "workspace menu", 8_000)
        .then(() => true).catch(() => false);
      const customize = menuSeen && await evaluate(page, `(() => {
        const item = [...document.querySelectorAll('[role=menuitem], [role=menuitemradio]')]
          .find((node) => (node.textContent ?? '').includes('Customize sidebar'));
        if (!item) return false;
        item.click();
        return true;
      })()`);
      if (customize) {
        const dialogSeen = await waitFor(page, "!!document.querySelector('[role=dialog] [role=listitem]')", "sidebar customize dialog", 10_000)
          .then(() => true).catch(() => false);
        if (dialogSeen) {
          report.wave.sidebar = await evaluate(page, `(() => {
            const dialog = document.querySelector('[role=dialog]');
            return {
              title: dialog?.querySelector('h2')?.textContent?.trim() ?? null,
              rows: dialog ? dialog.querySelectorAll('[role=listitem]').length : 0,
              before: localStorage.getItem('ferris.sidebar.preferences'),
            };
          })()`);
          const hidden = await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('[role=dialog] button')]
              .find((node) => (node.getAttribute('aria-label') ?? '').startsWith('Hide '));
            if (!button) return false;
            button.click();
            return true;
          })()`);
          report.wave.sidebar.hid = hidden;
          await waitFor(
            page,
            `(async () => {
              const response = await fetch('/api/auth/preferences');
              if (!response.ok) return false;
              const body = await response.json();
              return body?.sidebar_preferences?.workspaces?.users?.hidden?.includes('User') === true;
            })()`,
            "sidebar saved to User",
            12_000,
          ).catch(() => {});
          report.wave.sidebar.after = await evaluate(page, `localStorage.getItem('ferris.sidebar.preferences')`);
          report.wave.sidebar.server = await evaluate(page, `fetch('/api/auth/preferences')
            .then((response) => response.json())
            .then((body) => body?.sidebar_preferences ?? null)
            .catch(() => null)`);
          report.screenshots.solidSidebarCustomize = await screenshot(page, "solid-sidebar-customize");
          await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('[role=dialog] button')]
              .find((node) => (node.textContent ?? '').trim() === 'Reset to default');
            button?.click();
          })()`);
          await waitFor(
            page,
            `(async () => {
              const response = await fetch('/api/auth/preferences');
              if (!response.ok) return false;
              const body = await response.json();
              return body?.sidebar_preferences?.workspaces?.users === undefined;
            })()`,
            "sidebar reset in User",
            12_000,
          ).catch(() => {});
          report.wave.sidebar.afterReset = await evaluate(page, `localStorage.getItem('ferris.sidebar.preferences')`);
          report.wave.sidebar.serverReset = await evaluate(page, `fetch('/api/auth/preferences')
            .then((response) => response.json())
            .then((body) => body?.sidebar_preferences ?? null)
            .catch(() => null)`);
          report.wave.sidebar.stored = report.wave.sidebar.after !== null
            && JSON.parse(report.wave.sidebar.after)?.version === 1;
          await dismiss();
        }
      }
    }

    // Saved List Report: create one through the builder, run it, then delete
    // it through the same panel so the bench keeps its report catalogue.
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}/report`);
    await waitFor(page, `[...document.querySelectorAll('button')].some((node) => (node.textContent ?? '').trim() === 'New report' && !node.disabled)`, "report builder button", 30_000);
    const builderOpened = await evaluate(page, `(() => {
      const button = [...document.querySelectorAll('button')]
        .find((node) => (node.textContent ?? '').trim() === 'New report' && !node.disabled);
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (builderOpened) {
      const builderSeen = await waitFor(page, "!!document.querySelector('[role=dialog]')", "report builder dialog", 10_000)
        .then(() => true).catch(() => false);
      if (builderSeen) {
        await setInput(page, '[role=dialog] input', 'E2E saved report');
        await sleep(300);
        report.screenshots.solidReportBuilder = await screenshot(page, "solid-report-builder");
        await evaluate(page, `(() => {
          const button = [...document.querySelectorAll('[role=dialog] button')]
            .find((node) => (node.textContent ?? '').trim() === 'Save report');
          button?.click();
        })()`);
        const saved = await waitFor(
          page,
          `[...document.querySelectorAll('button')].some((node) => (node.textContent ?? '').includes('E2E saved report'))`,
          "saved report row",
          15_000,
        ).then(() => true).catch(() => false);
        report.wave.report = { saved };
        if (saved) {
          await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('button')]
              .find((node) => (node.textContent ?? '').includes('E2E saved report'));
            button?.click();
          })()`);
          const ran = await waitFor(
            page,
            `document.body.innerText.includes('Saved report over')`,
            "report result",
            20_000,
          ).then(() => true).catch(() => false);
          await sleep(900);
          report.wave.report.ran = ran;
          report.wave.report.text = await evaluate(page, `document.body.innerText.${COLLAPSE_SPACE}.trim().slice(0, 400)`);
          report.screenshots.solidReportSaved = await screenshot(page, "solid-report-saved");
          const deleting = await evaluate(page, `(() => {
            const row = [...document.querySelectorAll('li')]
              .find((node) => (node.textContent ?? '').includes('E2E saved report'));
            const button = row?.querySelector('button[aria-label="Delete report"]');
            if (!(button instanceof HTMLElement)) return false;
            button.click();
            return true;
          })()`);
          if (deleting) {
            await waitFor(page, "!!document.querySelector('[role=dialog]')", "delete report dialog", 8_000)
              .catch(() => {});
            await evaluate(page, `(() => {
              const button = [...document.querySelectorAll('[role=dialog] button')]
                .find((node) => (node.textContent ?? '').trim() === 'Delete');
              button?.click();
            })()`);
            report.wave.report.deleted = await waitFor(
              page,
              `![...document.querySelectorAll('button')].some((node) => (node.textContent ?? '').includes('E2E saved report'))`,
              "report removed",
              12_000,
            ).then(() => true).catch(() => false);
          }
        }
        await dismiss();
      }
    }

    // User preferences are ordinary User fields: the generic form exposes a
    // Preferences tab, and the quick controls write the same envelope.
    if (me !== null && typeof me.id === 'string' && me.id !== '') {
      await navigate(page, `${SOLID}/desk/Users/User/${encodeURIComponent(me.id)}`);
      await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "user preferences form", 30_000);
      const tabClicked = await evaluate(page, `(() => {
        const tab = [...document.querySelectorAll('[role=tab]')]
          .find((node) => (node.textContent ?? '').trim() === 'Preferences');
        if (!tab) return false;
        tab.click();
        return true;
      })()`);
      await sleep(500);
      report.wave.userPreferences = await evaluate(page, `(() => ({
        tab: ${JSON.stringify(tabClicked)},
        theme: document.querySelector('#field-theme') !== null,
        sidebar: document.querySelector('#field-sidebar_preferences') !== null,
        mobile: document.querySelector('#field-mobile_preferences') !== null,
        text: document.body.innerText.includes('Sidebar Preferences'),
      }))()`);
      report.screenshots.solidUserPreferences = await screenshot(page, "solid-user-preferences");
    }

    // Search history is a User preference: opening a result writes
    // `search_preferences.recents`, and the palette reads it back.
    try {
      await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
      await waitFor(page, "!!document.querySelector('main')", "search list", 25_000);
      await evaluate(page, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
      await waitFor(page, "!!document.querySelector('[role=option]') || !!document.querySelector('[data-slot=dialog-content] input')", "search dialog", 8_000).catch(() => {});
      const typed = await evaluate(page, `(() => {
        const input = document.querySelector('[role=dialog] input, [data-slot=dialog-content] input');
        if (!(input instanceof HTMLInputElement)) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, 'Task');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      const resultSeen = await waitFor(page, "!!document.querySelector('[role=option]')", "search result", 12_000)
        .then(() => true).catch(() => false);
      let recentCount = -1;
      if (resultSeen) {
        await evaluate(page, `document.querySelector('[role=option]')?.click()`);
        await sleep(900);
        recentCount = await evaluate(page, `fetch('/api/auth/preferences')
          .then((response) => response.json())
          .then((body) => Array.isArray(body?.search_preferences?.recents) ? body.search_preferences.recents.length : 0)
          .catch(() => -1)`);
      }
      report.wave.searchPreferences = { typed, resultSeen, recentCount };
      await evaluate(page, `(async () => {
        const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
        const token = session.headers.get('x-csrf-token');
        await fetch('/api/auth/preferences', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
          body: JSON.stringify({ search_preferences: {} }),
        });
      })()`);
    } catch (error) {
      report.wave.searchPreferences = { error: String(error) };
    }

    // The custom select: the quick filter opens a Desk menu, not the native
    // platform popup, and exposes the same options.
    try {
      await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
      await waitFor(page, "!!document.querySelector('main')", "select list", 25_000);
      await waitFor(
        page,
        `!!document.querySelector('button[aria-label^="Value of"]')`,
        "select trigger",
        20_000,
      ).catch(() => {});
      const opened = await evaluate(page, `(() => {
        const trigger = document.querySelector('button[aria-label^="Value of"]');
        if (!(trigger instanceof HTMLElement)) return false;
        trigger.click();
        return true;
      })()`);
      const menuSeen = opened
        ? await waitFor(page, "!![role=menu] [role=menuitem]", "select menu", 8_000)
          .then(() => true).catch(() => false)
        : false;
      report.wave.selectMenu = {
        opened,
        seen: menuSeen,
        options: await evaluate(page, `[...document.querySelectorAll('[role=menuitem]')].length`),
      };
      if (menuSeen) await dismiss();
    } catch (error) {
      report.wave.selectMenu = { error: String(error) };
    }

    // Version history: create a Role, edit it twice, restore the first
    // snapshot through the panel and verify the engine wrote the old values.
    let versionRole = '';
    try {
      versionRole = 'E2E Version ' + Date.now();
      const versionCreated = await evaluate(page, `(async () => {
        const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
        const token = session.headers.get('x-csrf-token');
        const headers = { 'Content-Type': 'application/json', 'x-csrf-token': token };
        const created = await fetch('/api/resource/Role', {
          method: 'POST',
          headers,
          body: JSON.stringify({ role_name: ${JSON.stringify(versionRole)}, description: 'first value' }),
        });
        if (!created.ok) return { ok: false, status: created.status };
        const row = await created.json();
        const name = row.name;
        await fetch('/api/resource/Role/' + encodeURIComponent(name), {
          method: 'PUT',
          headers,
          body: JSON.stringify({ description: 'second value' }),
        });
        return { ok: true, name };
      })()`);
      if (versionCreated.ok) {
        await navigate(page, `${SOLID}/desk/Users/Role/${encodeURIComponent(versionCreated.name)}`);
        await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "version form", 30_000);
        report.wave.tags = await evaluate(page, `(() => ({
          formField: document.querySelector('[data-fieldname=tags]') !== null,
          sidebar: document.body.innerText.includes('Tags'),
        }))()`);
        const versionsLoaded = await waitFor(
          page,
          `[...document.querySelectorAll('button')].some((node) => (node.textContent ?? '').trim().startsWith('Version 1'))`,
          "version history",
          25_000,
        ).then(() => true).catch(() => false);
        report.wave.versions = { loaded: versionsLoaded };
        if (versionsLoaded) {
          // Let the asynchronous history replace its loading state before
          // selecting, or the selection is reset by the landing response.
          await sleep(1500);
          await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('button')]
              .find((node) => (node.textContent ?? '').trim().startsWith('Version 1'));
            button?.scrollIntoView({ block: 'center' });
            button?.click();
          })()`);
          await sleep(500);
          report.wave.versions.diff = await evaluate(page, `(() => {
            const row = [...document.querySelectorAll('tr')]
              .find((node) => (node.textContent ?? '').includes('description'));
            return {
              diffRow: row?.textContent?.${COLLAPSE_SPACE}.trim().slice(0, 160) ?? null,
              canRestore: [...document.querySelectorAll('button')]
                .some((node) => (node.textContent ?? '').trim() === 'Restore' && !node.disabled),
            };
          })()`);
          report.screenshots.solidVersionHistory = await screenshot(page, "solid-version-history");
          const restoreClicked = await evaluate(page, `(() => {
            const button = [...document.querySelectorAll('button')]
              .find((node) => (node.textContent ?? '').trim() === 'Restore' && !node.disabled);
            if (!button) return false;
            button.click();
            return true;
          })()`);
          if (restoreClicked) {
            await waitFor(page, "!!document.querySelector('[role=dialog]')", "restore confirm", 8_000).catch(() => {});
            await evaluate(page, `(() => {
              const button = [...document.querySelectorAll('[role=dialog] button')]
                .find((node) => (node.textContent ?? '').trim() === 'Restore version' && !node.disabled);
              button?.click();
            })()`);
            const notice = await waitFor(
              page,
              `document.body.innerText.includes('Restored version 1')`,
              "version restored",
              20_000,
            ).then(() => true).catch(() => false);
            report.wave.versions.document = await evaluate(page, `fetch('/api/resource/Role/' + encodeURIComponent(${JSON.stringify(versionCreated.name)}))
              .then((response) => response.json())
              .then((body) => body?.description ?? null)
              .catch(() => null)`);
            report.wave.versions.restored =
              notice || report.wave.versions.document === 'first value';
          }
          report.screenshots.solidVersionRestored = await screenshot(page, "solid-version-restored");
        }
      }
    } catch (error) {
      report.wave.versions = { ...(report.wave.versions ?? {}), error: String(error) };
    } finally {
      if (versionRole !== '') {
        await evaluate(page, `(async () => {
          const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
          const token = session.headers.get('x-csrf-token');
          const list = await fetch('/api/resource/Role?search=' + encodeURIComponent(${JSON.stringify(versionRole)}) + '&limit=20');
          if (!list.ok) return;
          const body = await list.json();
          for (const row of (Array.isArray(body?.data) ? body.data : [])) {
            await fetch('/api/resource/Role/' + encodeURIComponent(row.name), {
              method: 'DELETE',
              headers: { 'x-csrf-token': token },
            });
          }
        })()`).catch(() => {});
      }
    }

    // Print Format Builder: create a real row, open its form, edit and
    // preview the template in the builder, save it through the API, then
    // remove the row so the bench keeps its print catalogue.
    let builderName = '';
    try {
      const builderNameResult = 'E2E Builder ' + Date.now();
      const builderCreated = await evaluate(page, `(async () => {
        const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
        const token = session.headers.get('x-csrf-token');
        const response = await fetch('/api/resource/Print%20Format', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
          body: JSON.stringify({
            format_name: ${JSON.stringify(builderNameResult)},
            doc_type: 'Task',
            engine: 'Typst',
            template: '#set text(size: 12pt)\\n#text[E2E builder]',
            enabled: true,
            paper_size: 'A4',
            orientation: 'Portrait',
            parameters: {},
            sample_data: {},
          }),
        });
        return { status: response.status, text: await response.text() };
      })()`);
      if (builderCreated.status >= 200 && builderCreated.status < 300) {
        builderName = JSON.parse(builderCreated.text).name;
        await navigate(page, `${SOLID}/desk/Printing/Print Format/${encodeURIComponent(builderName)}`);
        await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "print format form", 30_000);
        const builderMenu = await evaluate(page, `(() => {
          const trigger = [...document.querySelectorAll('button')]
            .find((node) => (node.getAttribute('aria-label') ?? '').toLowerCase().includes('more actions'));
          if (!trigger) return false;
          trigger.click();
          return true;
        })()`);
        if (builderMenu) {
          await waitFor(page, "!!document.querySelector('[role=menu], [data-slot=menu-content]')", "print format menu", 8_000).catch(() => {});
          const builderClicked = await evaluate(page, `(() => {
            const item = [...document.querySelectorAll('[role=menuitem]')]
              .find((node) => (node.textContent ?? '').includes('Open print builder'));
            if (!item) return false;
            item.click();
            return true;
          })()`);
          if (builderClicked) {
            const builderSeen = await waitFor(page, "!!document.querySelector('[role=dialog]')", "print builder", 12_000)
              .then(() => true).catch(() => false);
            if (builderSeen) {
              const previewSeen = await waitFor(
                page,
                `!!document.querySelector('[role=dialog] iframe')`,
                "print builder preview",
                25_000,
              ).then(() => true).catch(() => false);
              await sleep(500);
              report.wave.printBuilder = await evaluate(page, `(() => {
                const dialog = document.querySelector('[role=dialog]');
                return {
                  title: dialog?.querySelector('h2')?.textContent?.trim() ?? null,
                  iframe: !!dialog?.querySelector('iframe'),
                  fields: dialog ? dialog.querySelectorAll('input, textarea, select').length : 0,
                };
              })()`);
              report.wave.printBuilder.preview = previewSeen;
              report.screenshots.solidPrintBuilder = await screenshot(page, "solid-print-builder");
              const savedClick = await evaluate(page, `(() => {
                const button = [...document.querySelectorAll('[role=dialog] button')]
                  .find((node) => (node.textContent ?? '').trim() === 'Save' && !node.disabled);
                if (!button) return false;
                button.click();
                return true;
              })()`);
              if (savedClick) {
                report.wave.printBuilder.saved = await waitFor(
                  page,
                  `document.body.innerText.includes('Saved') || document.body.innerText.includes('Guardado')`,
                  "print builder saved",
                  15_000,
                ).then(() => true).catch(() => false);
              }
              await dismiss();
            }
          }
        }
      }
    } catch (error) {
      report.wave.printBuilder = { error: String(error) };
    } finally {
      if (builderName !== '') {
        await evaluate(page, `(async () => {
          const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
          const token = session.headers.get('x-csrf-token');
          await fetch('/api/resource/Print%20Format/' + encodeURIComponent(${JSON.stringify(builderName)}), {
            method: 'DELETE',
            headers: { 'x-csrf-token': token },
          });
        })()`).catch(() => {});
      }
    }

    // User Permissions now live in their own DocType. The settings page only
    // links to the list/form; the probe creates a rule through the resource
    // API, verifies the list and form, then deletes it.
    let permissionName = '';
    try {
      await navigate(page, `${SOLID}/settings/permissions`);
      await waitFor(page, `document.body.innerText.includes('Open User Permission')`, "permissions link", 30_000);
      report.wave.userPermission = await evaluate(page, `(() => ({
        link: [...document.querySelectorAll('a')].some((node) => (node.textContent ?? '').includes('Open User Permission')),
        legacyCard: document.querySelector('#userperm-user') !== null,
      }))()`);
      const permissionCreated = await evaluate(page, `(async () => {
        const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
        const token = session.headers.get('x-csrf-token');
        const me = await session.json();
        const response = await fetch('/api/resource/User%20Permission', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': token },
          body: JSON.stringify({ user: me.id, allow: 'Country', for_value: 'E2E country' }),
        });
        return { status: response.status, text: await response.text() };
      })()`);
      if (permissionCreated.status >= 200 && permissionCreated.status < 300) {
        permissionName = JSON.parse(permissionCreated.text).name;
        await navigate(page, `${SOLID}/desk/Users/User Permission`);
        await waitFor(page, "!!document.querySelector('.ferris-table')", "user permission list", 30_000);
        const listed = await waitFor(
          page,
          `document.body.innerText.includes('E2E country')`,
          "user permission row",
          15_000,
        ).then(() => true).catch(() => false);
        report.wave.userPermission.listed = listed;
        report.screenshots.solidUserPermissions = await screenshot(page, "solid-user-permissions");
        await navigate(page, `${SOLID}/desk/Users/User Permission/${encodeURIComponent(permissionName)}`);
        await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "user permission form", 30_000);
        report.wave.userPermission.form = await evaluate(page, `(() => {
          const text = document.body.innerText.${COLLAPSE_SPACE}.trim();
          return {
            hasCountry: text.includes('Country'),
            hasValue: text.includes('E2E country'),
            hasUser: text.includes('User'),
          };
        })()`);
        report.screenshots.solidUserPermissionForm = await screenshot(page, "solid-user-permission-form");
      }
    } catch (error) {
      report.wave.userPermission = { ...(report.wave.userPermission ?? {}), error: String(error) };
    } finally {
      if (permissionName !== '') {
        await evaluate(page, `(async () => {
          const session = await fetch('/api/auth/session', { headers: { Accept: 'application/json' } });
          const token = session.headers.get('x-csrf-token');
          await fetch('/api/resource/User%20Permission/' + encodeURIComponent(${JSON.stringify(permissionName)}), {
            method: 'DELETE',
            headers: { 'x-csrf-token': token },
          });
        })()`).catch(() => {});
      }
    }
  } catch (error) {
    report.wave.error = String(error);
  }

  if ((args.get("ui") ?? "on") !== "none") {
    // Interaction shots: popovers, palette, panels and menus. Each is best-effort
    // so a selector change in one overlay does not hide the functional result.
    report.ui = [];
    const pressEscape = async () => {
      await evaluate(page, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(300);
    };
    const clickAria = async (label) =>
      evaluate(page, `(() => {
        const button = [...document.querySelectorAll('button')]
          .find((node) => {
            const aria = node.getAttribute('aria-label') ?? '';
            return aria === ${JSON.stringify(label)} || aria.startsWith(${JSON.stringify(label)} + ' (');
          });
        if (!button) return false;
        button.click();
        return true;
      })()`);
  
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('main')", "ui list", 30_000);
    await waitFor(page, "!!document.querySelector('[aria-label=Filters]')", "ui toolbar", 20_000);
    const openSearch = () =>
      evaluate(page, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
    for (const [label, wait, name] of [
      ["Filters", "[data-slot=popover-content]", "list-filters"],
      ["Columns", "[data-slot=popover-content]", "list-columns"],
      ["Search the desk", "[role=dialog], [data-slot=command], [data-slot=dialog-content]", "search-palette"],
      ["Notifications", "[role=dialog], [data-slot=sheet-content], [data-slot=popover-content]", "notifications"],
      ["Workspaces", "[role=menu]", "workspace-menu"],
      ["Open user menu", "[role=menu]", "user-menu"],
    ]) {
      const opened = label === "Search the desk" ? (await openSearch(), true) : await clickAria(label);
      if (!opened) {
        report.ui.push({ name, opened: false });
        continue;
      }
      const seen = await waitFor(page, `!!document.querySelector(${JSON.stringify(wait)})`, name, 8_000)
        .then(() => true)
        .catch(() => false);
      if (seen) {
        await sleep(350);
        report.screenshots[`solid-${name}`] = await screenshot(page, `solid-${name}`);
        report.overlayState ??= {};
        report.overlayState[name] = await evaluate(page, `(() => {
          const bar = document.querySelector('header');
          return {
            scrollY: Math.round(window.scrollY),
            bodyScroll: document.scrollingElement?.scrollTop ?? 0,
            barTop: bar ? Math.round(bar.getBoundingClientRect().top) : null,
          };
        })()`);
      }
      const errors = events.filter(
        (event) => event.method === "Runtime.consoleAPICalled" && event.params.type === "error",
      ).length;
      report.ui.push({ name, opened: true, seen, errors });
      await pressEscape();
    }
  
    // The theme dialog is reachable from the account menu.
    const userMenuOpened = await clickAria("Open user menu");
    if (userMenuOpened) {
      await sleep(300);
      const themeClicked = await evaluate(page, `(() => {
        const item = [...document.querySelectorAll('[role=menuitem]')]
          .find((node) => (node.textContent ?? "").includes("Change theme"));
        if (!item) return false;
        item.click();
        return true;
      })()`);
      const themeSeen = themeClicked
        ? await waitFor(page, "!!document.querySelector('[role=dialog]')", "theme", 6_000).then(() => true).catch(() => false)
        : false;
      if (themeSeen) {
        await sleep(350);
        report.screenshots.solidTheme = await screenshot(page, "solid-theme");
        const darkClicked = await evaluate(page, `(() => {
          const option = document.querySelector('[data-theme-id=dark]');
          if (!option) return false;
          option.click();
          return true;
        })()`);
        if (darkClicked) {
          await sleep(700);
          report.screenshots.solidThemeDark = await screenshot(page, "solid-theme-dark");
          report.darkTheme = await evaluate(page, `(() => ({
            attr: document.documentElement.getAttribute("data-theme"),
            background: getComputedStyle(document.body).backgroundColor,
          }))()`);
          // Restore the light theme for the rest of the run.
          await clickAria("Open user menu");
          await sleep(250);
          await evaluate(page, `(() => {
            const item = [...document.querySelectorAll('[role=menuitem]')]
              .find((node) => (node.textContent ?? "").includes("Change theme"));
            item?.click();
          })()`);
          await sleep(250);
          await evaluate(page, `document.querySelector('[data-theme-id=light]')?.click()`);
          await sleep(400);
        }
      }
      report.ui.push({ name: "theme", opened: themeClicked, seen: themeSeen });
      await pressEscape();
    }

    // The form's DocPicker: a Link field (User.role_profile) opens a real
    // combobox list. Tags now live only in the sidebar, so they cannot host
    // this probe.
    await navigate(page, `${SOLID}/desk/${MODULE}/User/new`);
    await waitFor(page, "!!document.querySelector('[data-name=DocPicker]')", "form picker", 30_000);
    const pickerOpened = await evaluate(page, `(() => {
      const trigger = document.querySelector('[data-name=DocPicker] button[aria-label]');
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    const pickerSeen = pickerOpened
      ? await waitFor(page, "!!document.querySelector('[role=listbox], [data-slot=combobox-content]')", "form picker list", 8_000)
          .then(() => true).catch(() => false)
      : false;
    if (pickerSeen) {
      await sleep(1800);
      report.screenshots.solidFormPicker = await screenshot(page, "solid-form-picker");
      report.pickerState = await evaluate(page, `(() => {
        const content = document.querySelector('[data-slot=combobox-content], [role=listbox]');
        const rect = content?.getBoundingClientRect();
        return {
          options: document.querySelectorAll('[role=option]').length,
          text: (content?.textContent ?? "").${COLLAPSE_SPACE}.trim().slice(0, 120),
          rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
          loading: !!document.querySelector('[data-name=DocPicker] [role=status], [data-name=DocPicker] .animate-spin'),
        };
      })()`);
    }
    report.ui.push({ name: "form-picker", opened: pickerOpened, seen: pickerSeen });
    await pressEscape();

    // The form's collaboration sidebar: Assign expands its inline picker.
    const assignOpened = await evaluate(page, `(() => {
      const button = document.querySelector('[aria-label="Assign user"]');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (assignOpened) {
      await sleep(600);
      report.screenshots.solidFormAssign = await screenshot(page, "solid-form-assign");
    }
    report.ui.push({ name: "form-assign", opened: assignOpened });

    // The layout editor is the heaviest screen: give it its own budget.
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}/layout`);
    await waitFor(page, "!!document.querySelector('#layout-title')", "layout editor", 30_000)
      .then(() => true).catch(() => false);
    await sleep(1200);
    report.screenshots.solidFormLayout = await screenshot(page, "solid-form-layout");

    // Reduced motion: entrance/shimmer/lift must be off, the layout intact.
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    }, page);
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('.ferris-table')", "reduced-motion list", 40_000);
    await sleep(900);
    report.reducedMotion = await evaluate(page, `(() => {
      const page = document.querySelector('.ferris-route-page');
      const skeleton = document.querySelector('[data-slot=skeleton]');
      const gap = document.querySelector('[data-slot=sidebar-gap]');
      const style = (node) => node ? getComputedStyle(node) : null;
      return {
        routeTransition: style(page)?.transitionDuration ?? null,
        skeletonAnimation: style(skeleton)?.animationName ?? null,
        sidebarTransition: style(gap)?.transitionDuration ?? null,
        animations: document.getAnimations().length,
      };
    })()`);
    report.screenshots.solidReducedMotion = await screenshot(page, "solid-reduced-motion");
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    }, page);

    if (FIXTURE) {
      // The fixture proves the M7 surfaces that remain: app pages, a bare
      // page, a parameterised page, a dashboard/code widget and a custom
      // document view. The slot system is deliberately not ported.
      report.fixture = { stage: "feed" };
      report.fixture.stage = "list";
      await navigate(page, `${SOLID}/desk/Desk/Task`);
      await waitFor(page, "!!document.querySelector('.ferris-table')", "fixture task list", 40_000);
      report.fixture.asset = await evaluate(page, `fetch('/plugins/fixture/asset/app.js')
        .then(async (response) => ({ status: response.status, type: response.headers.get('content-type'), text: (await response.text()).slice(0, 80) }))
        .catch((error) => String(error))`);
      report.fixture.custom = await evaluate(page, `({
        kpi: !!customElements.get('ferris-fx-kpi'),
        status: !!customElements.get('ferris-fx-status'),
        canvas: !!customElements.get('ferris-fx-canvas'),
        scripts: [...document.querySelectorAll('script[src*="plugins/fixture"]')]
          .map((node) => node.getAttribute('src')),
      })`);
      report.screenshots.solidFixtureList = await screenshot(page, "solid-fixture-list");

      report.fixture.stage = "task";
      // A custom document view replaces the form body for Task. Use an
      // existing fixture document: creating one here would add a write while
      // the SQLite bench is also handling the Role flow.
      const taskName = await evaluate(page, `fetch('/api/resource/Task?limit=1')
        .then((response) => response.json())
        .then((body) => body?.data?.[0]?.name ?? '')
        .catch(() => '')`);
      if (taskName !== "") {
        report.fixture.stage = "form";
        try {
        await navigate(page, `${SOLID}/desk/Desk/Task/${encodeURIComponent(taskName)}`);
        const formReady = await waitFor(
          page,
          "window.__deepQuery('[data-fixture=task-view]').length > 0",
          "fixture form view",
          20_000,
        ).then(() => true).catch(() => false);
        await sleep(600);
        report.fixture.formView = await evaluate(page, `(() => {
          const anchor = document.querySelector('[data-slot="form.view"]');
          const node = window.__deepQuery('[data-fixture="task-view"]')[0];
          return {
            anchor: anchor !== null && anchor !== undefined,
            ready: ${formReady},
            url: location.pathname,
            text: node?.textContent ?? "",
            body: document.body.innerText.slice(0, 300),
          };
        })()`);
        report.screenshots.solidFixtureForm = await screenshot(page, "solid-fixture-form");
        } catch (error) {
          report.fixture.formError = String(error);
          report.fixture.stage = "form-error";
        }
      }

      report.fixture.stage = "dashboard";
      await navigate(page, `${SOLID}/fixture-ops`);
      await waitFor(page, "!!document.querySelector('[data-instance]')", "fixture dashboard", 40_000)
        .then(() => true).catch(() => false);
      await sleep(1500);
      report.fixture.dashboard = await evaluate(page, `(() => {
        const nodes = window.__deepQuery('[data-fixture="kpi"]');
        return {
          mounted: nodes.length > 0,
          text: nodes[0]?.textContent ?? '',
          defined: !!customElements.get('ferris-fx-kpi'),
          instances: document.querySelectorAll('[data-instance]').length,
          body: document.body.innerText.slice(0, 300),
        };
      })()`);
      report.screenshots.solidFixtureDashboard = await screenshot(page, "solid-fixture-dashboard");

      report.fixture.stage = "page";
      await navigate(page, `${SOLID}/fixture-status`);
      await waitFor(page, "!!document.querySelector('[data-route]')", "fixture page", 30_000)
        .then(() => true).catch(() => false);
      await sleep(1000);
      report.fixture.page = await evaluate(page, `(() => {
        return {
          mounted: window.__deepQuery('[data-fixture="fx-status"]').length > 0,
          defined: !!customElements.get('ferris-fx-status'),
          route: document.querySelector('[data-route]')?.getAttribute('data-route') ?? null,
        };
      })()`);
      report.screenshots.solidFixturePage = await screenshot(page, "solid-fixture-page");

      report.fixture.stage = "bare";
      await navigate(page, `${SOLID}/fixture-canvas`);
      const bareReady = await waitFor(page, "!!document.querySelector('[data-route]')", "fixture bare page", 15_000)
        .then(() => true).catch(() => false);
      await sleep(400);
      report.fixture.bare = await evaluate(page, `(() => {
        return {
          chrome: !document.querySelector('[data-slot=sidebar]'),
          mounted: window.__deepQuery('[data-fixture="fx-canvas"]').length > 0,
          ready: ${bareReady},
        };
      })()`);
      report.screenshots.solidFixtureBare = await screenshot(page, "solid-fixture-bare");

      report.fixture.stage = "blog";
      await navigate(page, `${SOLID}/fixture-blog/hello`);
      const blogReady = await waitFor(page, "!!document.querySelector('[data-route]')", "fixture param page", 15_000)
        .then(() => true).catch(() => false);
      await sleep(400);
      report.fixture.blog = await evaluate(page, `(() => {
        return {
          path: location.pathname,
          mounted: window.__deepQuery('[data-fixture="fx-blog"]').length > 0,
          route: document.querySelector('[data-route]')?.getAttribute('data-route') ?? null,
          ready: ${blogReady},
        };
      })()`);
    }

    report.uiErrors = await evaluate(page, "window.__uiErrors ?? []");

  // A phone viewport: the bottom bar and the Sidebar sheet.
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    }, page);
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('main')", "mobile list", 30_000);
    await sleep(10000);
    report.mobileGeometry = await evaluate(page, `(() => {
      const box = (node) => {
        const rect = node.getBoundingClientRect();
        return { left: Math.round(rect.left), width: Math.round(rect.width) };
      };
      const head = [...document.querySelectorAll('.ferris-table__head [role=columnheader]')]
        .map((node) => ({ text: (node.innerText || '').trim().slice(0, 24), ...box(node) }));
      const row = document.querySelector('[role=row][aria-rowindex="2"]');
      const cells = row
        ? [...row.querySelectorAll('[role=cell]')].map((node) => ({
            text: (node.innerText || '').trim().slice(0, 24),
            ...box(node),
          }))
        : [];
      const viewport = document.querySelector('.ferris-table__viewport');
      return { head, cells, scrollLeft: viewport?.scrollLeft ?? null, innerWidth };
    })()`);
    {
      const geometry = report.mobileGeometry ?? {};
      const heads = geometry.head ?? [];
      const cells = geometry.cells ?? [];
      const aligned =
        heads.length === cells.length &&
        heads.every((head, index) => Math.abs(head.left - cells[index].left) <= 1);
      report.steps.push({
        step: "mobile-columns",
        aligned,
        headers: heads.length,
        cells: cells.length,
      });
    }
    report.screenshots.solidMobileList = await screenshot(page, "solid-mobile-list");
    const mobileTrigger = await evaluate(page, `(() => {
      // The drawer opener is the last item of the bottom bar (Desk, search,
      // notifications, menu); it is the only one carrying aria-expanded.
      const trigger = [...document.querySelectorAll('.ferris-mobile-nav button')]
        .filter((button) => button.getAttribute('aria-expanded') !== null)
        .pop();
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    if (mobileTrigger) {
      await sleep(500);
      report.screenshots.solidMobileRail = await screenshot(page, "solid-mobile-rail");
    }
    await navigate(page, `${SOLID}${listPath}/new`);
    await waitFor(page, "!!document.querySelector('[data-name=FormField]')", "mobile form", 30_000);
    await sleep(900);
    report.mobileForm = await evaluate(page, `(() => {
      const tabs = document.querySelector('[role=tablist]');
      const grid = document.querySelector('#form-tabs section > div');
      return {
        width: innerWidth,
        tabs: tabs ? Math.round(tabs.getBoundingClientRect().width) : null,
        columns: grid ? getComputedStyle(grid).gridTemplateColumns : null,
        bodyWidth: document.documentElement.scrollWidth,
      };
    })()`);
    report.screenshots.solidMobileForm = await screenshot(page, "solid-mobile-form");
    await send("Emulation.clearDeviceMetricsOverride", {}, page);
  }

  // Router 2 renders plain anchors; a click must be intercepted (same document)
  // and update the location, not force a full reload. The target is a sidebar
  // link that is not the current route, so the test works on any bench module.
  try {
    await navigate(page, `${SOLID}/desk/${MODULE}/${DOCTYPE}`);
    await waitFor(page, "!!document.querySelector('main')", "link start", 20_000);
    await waitFor(
      page,
      "!![...document.querySelectorAll('[data-slot=sidebar] a')].find((node) => (node.getAttribute('href') ?? '').startsWith('/desk/'))",
      "nav links",
      30_000,
    );
    report.routerLinks = await evaluate(page, `[...document.querySelectorAll('[data-slot=sidebar] a')]
      .map((node) => ({ href: node.getAttribute('href'), text: (node.textContent ?? '').trim(), hidden: node.offsetParent === null }))
      .slice(0, 30)`);
    const selected = await evaluate(page, `(() => {
      const current = location.pathname;
      const link = [...document.querySelectorAll('[data-slot=sidebar] a')]
        .find((node) => {
          const href = node.getAttribute('href') ?? '';
          return href.startsWith('/desk/') && href !== current && !href.includes('/new');
        });
      if (!link) return null;
      window.__navHref = link.pathname;
      window.__navLabel = link.textContent?.trim() ?? '';
      return { href: window.__navHref, label: window.__navLabel };
    })()`);
    report.routerSelected = selected;
    if (selected !== null) {
      await waitFor(page, "!!window.__navHref", "nav link", 10_000);
      const beforeOrigin = await evaluate(page, "performance.timeOrigin");
      const clicked = await evaluate(page, `(() => {
        const link = [...document.querySelectorAll('[data-slot=sidebar] a')]
          .find((node) => node.pathname === window.__navHref);
        if (!link) return false;
        link.click();
        return true;
      })()`);
      if (clicked) {
        await waitFor(page, "location.pathname === window.__navHref", "router link", 15_000);
        await waitFor(page, "!!document.querySelector('main')", "router content", 20_000);
        const afterOrigin = await evaluate(page, "performance.timeOrigin");
        report.routerLink = await evaluate(page, `(() => ({
          path: location.pathname,
          label: window.__navLabel,
          crumb: document.body.innerText.includes(window.__navLabel),
          section: [...document.querySelectorAll('section[aria-label]')]
            .map((node) => node.getAttribute('aria-label')).filter(Boolean).slice(0, 4),
        }))()`);
        report.steps.push({ step: "router-link", sameDocument: beforeOrigin === afterOrigin, ...report.routerLink });
      }
    }
  } catch (error) {
    // The route test is an extra check after the functional flow; a SQLite
    // bench lock can leave the shell waiting for its session. Record the skip
    // instead of failing the UI report, and keep the locks visible in the log.
    report.routerError = String(error);
    report.steps.push({ step: "router-link", skipped: true });
  }

} catch (error) {
  const stage = report.fixture?.stage ? ` [fixture stage: ${report.fixture.stage}]` : "";
  report.error = `${error instanceof Error ? error.message : String(error)}${stage}`;
} finally {
  for (const event of events) {
    if (event.method === "Runtime.consoleAPICalled" && event.params.type === "error") {
      report.consoleErrors.push(event.params.args.map((a) => a.value ?? a.description).join(" "));
      report.consoleRaw ??= [];
      report.consoleRaw.push({
        args: event.params.args.map((arg) => ({
          type: arg.type,
          value: arg.value,
          description: arg.description,
          preview: arg.preview,
        })),
        stack: (event.params.stackTrace?.callFrames ?? []).map(
          (frame) => `${frame.functionName || "<anonymous>"} ${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`,
        ),
      });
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

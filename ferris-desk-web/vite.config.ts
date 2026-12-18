/**
 * Vite configuration for the Desk web shell.
 *
 * Two things here are load-bearing beyond the usual Solid/Tailwind setup:
 *
 * 1. `@bindings` points at the sibling `../bindings/` directory that `ts-rs`
 *    writes. The types are generated, never copied: renaming a Rust field must
 *    fail `tsc` instead of drifting silently.
 * 2. The wasm artifacts live in `../pkg/` (wasm-bindgen `--target web`). They
 *    are built by cargo, not by Vite, and they may legitimately be absent while
 *    the core is being worked on. The dev server serves them at `/pkg/*` and
 *    the build copies them into `dist/pkg/`; both steps are no-ops when the
 *    directory does not exist, so `npm run build` always succeeds.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";
import solid from "@solidjs/vite-plugin";
import type { Plugin, ViteDevServer } from "vite";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
/** wasm-bindgen output directory, resolved from this package. */
const wasmDir = resolve(repoRoot, "pkg");
/** Where the browser expects the artifacts: URL space, not a filesystem path. */
const WASM_ROUTE = "/pkg";

const WASM_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".d.ts": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function contentType(file: string): string {
  return WASM_TYPES[extname(file)] ?? "application/octet-stream";
}

function serveWasmArtifacts(): Plugin {
  return {
    name: "ferris-desk-wasm-artifacts",
    configureServer(server: ViteDevServer) {
      // `use("/pkg")` strips the mount prefix, so `req.url` is `/desk_form.js`.
      server.middlewares.use(WASM_ROUTE, (request, response, next) => {
        const raw = (request.url ?? "/").split("?")[0] ?? "/";
        const relative = decodeURIComponent(raw);
        const file = normalize(join(wasmDir, relative));
        // Refuse traversal outside the artifact directory.
        if (file !== wasmDir && !file.startsWith(wasmDir + sep)) {
          next();
          return;
        }
        if (!existsSync(file) || !statSync(file).isFile()) {
          // Missing artifacts are a documented state, not a server error. Answer
          // 404 explicitly so the browser's dynamic import fails as a missing
          // module instead of parsing the SPA fallback's HTML.
          response.statusCode = 404;
          response.setHeader("Content-Type", "text/plain; charset=utf-8");
          response.end(`wasm artifact not built: ${relative}\n`);
          return;
        }
        response.statusCode = 200;
        response.setHeader("Content-Type", contentType(file));
        response.setHeader("Cache-Control", "no-store");
        response.end(readFileSync(file));
      });
    },
    closeBundle() {
      // Vitest runs a build per environment (client/ssr); copying artifacts and
      // warning three times is noise, not information.
      if (process.env.VITEST === "true" || process.env.VITEST === "1") {
        return;
      }
      if (!existsSync(wasmDir)) {
        this.warn(
          `no wasm artifacts in ${wasmDir}; build the form/list features with cargo + wasm-bindgen before shipping`,
        );
        return;
      }
      const target = resolve(projectRoot, "dist", "pkg");
      mkdirSync(target, { recursive: true });
      cpSync(wasmDir, target, { recursive: true });
    },
  };
}

// The Dashboard talks to the same origin in production. In development the
// backend is usually a separate `ferris serve`; point the proxy at it without
// hardcoding a port in source. `FERRIS_API` overrides the default.
const apiTarget = process.env.FERRIS_API ?? "http://127.0.0.1:8000";
// App-owned routes live at the server root (`/solmec-app`, …), outside the
// `/api` prefix the Desk proxies by default. A Desk app that fetches them
// directly needs them proxied too while this Vite server is the origin.
// `FERRIS_APP_ROUTES` is a comma-separated list of prefixes, e.g.
// `FERRIS_APP_ROUTES=/solmec-app bun run dev`.
const appRoutePrefixes = (process.env.FERRIS_APP_ROUTES ?? "")
  .split(",")
  .map((route) => route.trim())
  .filter((route) => route.startsWith("/") && route !== "/")
  .map((route) => route.replace(/\/+$/, ""));
const proxy: Record<string, { target: string; changeOrigin: boolean }> = {
  // Keep the browser's Host: a site answers only its own `host_name`
  // (a different Host gets 421), so rewriting it to the upstream address
  // makes every API call fail behind a site. The target stays the
  // loopback address the server listens on.
  "/api": { target: apiTarget, changeOrigin: false },
};
for (const route of appRoutePrefixes) {
  proxy[route] = { target: apiTarget, changeOrigin: false };
}

export default defineConfig({
  // `solid()` must come first: it compiles TSX before anything else sees it.
  plugins: [solid(), tailwindcss(), serveWasmArtifacts()],
  resolve: {
    // The Desk is a browser bundle; no target here is ever executed by Node.
    // Naming the condition explicitly is what lets Vitest's module runner pick
    // `@solidjs/web/dist/web.*` instead of the server build (whose client-only
    // primitives throw) when it inlines a dependency that imports it.
    conditions: ["browser"],
    alias: {
      "@bindings": resolve(repoRoot, "bindings"),
      "@": resolve(projectRoot, "src"),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
    // Cloudflare quick tunnels used to test the phone build through HTTPS.
    // Vite rejects unknown Host headers (DNS rebinding protection) and the
    // same list gates the HMR WebSocket handshake.
    allowedHosts: [
      "gig-prominent-solved-screensaver.trycloudflare.com",
      ".trycloudflare.com",
    ],
    fs: {
      // `../bindings` is generated outside this package; `../pkg` is served by
      // the plugin above, not by the fs allow-list.
      allow: [projectRoot, resolve(repoRoot, "bindings")],
    },
    proxy,
  },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        // The framework changes far less often than a screen: keeping it in a
        // named chunk lets a route deploy reuse the vendor bytes instead of
        // invalidating the whole graph. The list virtualizer is first-party
        // (`src/lib/virtual.ts`), so it ships with the route that uses it.
        //
        // Vite 8 (rolldown) requires the callback form; the object form this
        // used to carry is rejected with `manualChunks is not a function`.
        manualChunks(id) {
          if (id.includes("node_modules/solid-js") || id.includes("@solidjs/router")) {
            return "solid";
          }
          return undefined;
        },
      },
    },
  },
  test: {
    // Unit tests of the pure `lib/` modules need no DOM and stay fast in node.
    // Component tests opt into jsdom with a `// @vitest-environment jsdom`
    // docblock at the top of the file (Vitest 4 dropped
    // `environmentMatchGlobs`), so a DOM test never slows the whole suite.
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    server: {
      // Component tests run against the browser build of `@solidjs/web`.
      // Left externalised, Node resolves the `node` condition and the server
      // build throws "Client-only API called on the server side" on the first
      // client-only primitive (`@ui-sdk/solid` imports it transitively).
      deps: {
        inline: [
          "@solidjs/web",
          "@solidjs/testing-library",
          "@ui-sdk/solid",
          "@ui-sdk/core",
        ],
      },
    },
  },
});

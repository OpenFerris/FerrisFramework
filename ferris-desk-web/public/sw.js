/*
 * Ferris Desk service worker.
 *
 * The Desk is an installable app shell: the manifest, icons and the one HTML
 * entry point are cached at install, hashed assets are cached as they are
 * first requested, and every navigation is network-first so a deploy is seen
 * immediately. `/api` is never touched: authentication, documents and the SSE
 * feed must always hit the server.
 *
 * Bump `VERSION` when the shell contract changes; `activate` drops every cache
 * that does not belong to the current version.
 */

const VERSION = "ferris-desk-v4";
const SHELL_CACHE = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
const SHELL_URLS = [
  "/desk",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // A missing optional icon must not abort the install.
      await Promise.allSettled(SHELL_URLS.map((url) => cache.add(url)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  // The API, the worker itself and ranged responses stay on the network.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") {
    return;
  }
  if (request.headers.has("range")) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cached =
            (await caches.match("/desk")) ?? (await caches.match("/index.html"));
          return (
            cached ??
            new Response("Ferris Desk is offline.", {
              status: 503,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            })
          );
        }
      })(),
    );
    return;
  }

  // The manifest carries the install colours; never let a previous install's
  // cached copy pin the status bar to the old theme.
  if (url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(RUNTIME_CACHE);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cached = await caches.match(request);
          return (
            cached ??
            new Response("{}", {
              status: 503,
              headers: { "Content-Type": "application/manifest+json" },
            })
          );
        }
      })(),
    );
    return;
  }

  if (isAsset(url.pathname)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached !== undefined) {
          return cached;
        }
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(RUNTIME_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      })(),
    );
  }
});

function isAsset(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/pkg/") ||
    pathname.startsWith("/icons/") ||
    pathname === "/favicon.svg"
  );
}

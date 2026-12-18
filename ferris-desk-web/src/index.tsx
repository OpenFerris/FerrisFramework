/**
 * Browser entry point. CSR only: the wasm module owns the state and the
 * server's REST API owns the data. Nothing here renders on the server.
 */

import { render } from "@solidjs/web";

import App from "./App";
import "./styles/app.css";

// Apply the stored/OS theme before the first paint. `ThemeProvider` owns the
// palette and the picker; this only avoids a flash for a dark-mode user and
// keeps the storage key (`ferris.theme`) and the `data-theme` attribute the
// same as the Leptos Desk.
const THEME_KEY = "ferris.theme";
const storedTheme = (() => {
  try {
    return window.localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
})();
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
const theme = storedTheme === "light" || storedTheme === "dark"
  ? storedTheme
  : prefersDark
    ? "dark"
    : "light";
document.documentElement.dataset.theme = theme;
document.documentElement.style.colorScheme = theme === "dark" ? "dark" : "light";
// The browser/PWA chrome follows the stored theme, not the OS preference.
const nativeChrome = getComputedStyle(document.documentElement)
  .getPropertyValue("--native-chrome")
  .trim();
document
  .querySelector('meta[name="theme-color"]')
  ?.setAttribute("content", nativeChrome || (theme === "dark" ? "#0d1016" : "#f8f7f4"));

const root = document.getElementById("root");
if (root === null) {
  throw new Error("the #root element is missing from index.html");
}

render(() => <App />, root);

// Installable app shell: the manifest and icons make the Desk an "Add to Home
// Screen" app on iOS and Android; the worker caches the shell and hashed
// assets, never `/api`. Development keeps the plain Vite server (no stale
// cache between edits).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}

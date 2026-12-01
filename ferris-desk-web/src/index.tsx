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

const root = document.getElementById("root");
if (root === null) {
  throw new Error("the #root element is missing from index.html");
}

render(() => <App />, root);

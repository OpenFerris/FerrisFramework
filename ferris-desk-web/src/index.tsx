/**
 * Browser entry point. CSR only: the wasm module owns the state and the
 * server's REST API owns the data. Nothing here renders on the server.
 */

import { render } from "solid-js/web";

import App from "./App";
import "./styles/app.css";

// Apply the stored/OS theme before the first paint. The shell owns the toggle;
// this only avoids a light flash for dark-mode users on a cold load.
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
document.documentElement.classList.toggle("dark", theme === "dark");

const root = document.getElementById("root");
if (root === null) {
  throw new Error("the #root element is missing from index.html");
}

render(() => <App />, root);

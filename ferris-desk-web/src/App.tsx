/**
 * App shell and routes.
 *
 * Routes mirror the contract the core navigates to:
 *   /desk/:module/:doctype        list
 *   /desk/:module/:doctype/new    new form (no stored name yet)
 *   /desk/:module/:doctype/:name  edit form
 *
 * `/new` is a convenience route, not a document called "new": Solid Router
 * ranks the literal segment above `:name`. A DocType whose documents are named
 * `new` would be ambiguous, which is why the server's naming rules never emit
 * a bare `new` as the primary key.
 */

import { A, Route, Router, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, For, onMount, type JSX } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { bootstrapSession, dismissToast, toasts } from "@/lib/effects";
import { ensureCatalogue } from "@/lib/translate";
import FormPage from "@/pages/FormPage";
import ListPage from "@/pages/ListPage";
import NotFound from "@/pages/NotFound";

type Theme = "light" | "dark";

const THEME_KEY = "ferris.theme";

function initialTheme(): Theme {
  if (typeof window === "undefined") {
    return "light";
  }
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
  } catch {
    // Private mode / disabled storage: fall back to the OS.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function Shell(props: { children?: JSX.Element }) {
  const [theme, setTheme] = createSignal<Theme>(initialTheme());

  createEffect(() => {
    const value = theme();
    document.documentElement.dataset.theme = value;
    document.documentElement.classList.toggle("dark", value === "dark");
    try {
      window.localStorage.setItem(THEME_KEY, value);
    } catch {
      // See `initialTheme`.
    }
  });

  onMount(() => {
    // One GET captures the session's CSRF token; the catalogue makes every
    // MessageKey render as prose instead of its identifier.
    void bootstrapSession();
    void ensureCatalogue();
  });

  return (
    <div class="fd-app">
      <a class="fd-skip-link" href="#desk-main">
        Skip to content
      </a>
      <header class="fd-header">
        <A class="fd-header__brand" href="/">
          <span aria-hidden="true">◈</span> Ferris Desk
        </A>
        <span class="fd-header__spacer" />
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={theme() === "dark"}
          aria-label={theme() === "dark" ? "Use the light theme" : "Use the dark theme"}
          onClick={() => setTheme(theme() === "dark" ? "light" : "dark")}
        >
          <span aria-hidden="true">{theme() === "dark" ? "☀" : "☾"}</span>
          {theme() === "dark" ? "Light" : "Dark"}
        </Button>
      </header>

      <main class="fd-main" id="desk-main">
        {props.children}
      </main>

      <div class="fd-toaster" aria-live="polite" aria-relevant="additions">
        <For each={toasts()}>
          {(toast) => (
            <div class="fd-toast" data-level={toast.level}>
              <span class="fd-toast__text">{toast.text}</span>
              <button
                type="button"
                class="fd-toast__close"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(toast.id)}
              >
                ×
              </button>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

function Home() {
  const navigate = useNavigate();
  const [module, setModule] = createSignal("");
  const [doctype, setDoctype] = createSignal("");

  const canOpen = () => module().trim() !== "" && doctype().trim() !== "";

  const open = () => {
    if (!canOpen()) {
      return;
    }
    void navigate(
      `/desk/${encodeURIComponent(module().trim())}/${encodeURIComponent(doctype().trim())}`,
    );
  };

  return (
    <div class="fd-home">
      <h1 class="fd-home__title">Open a DocType</h1>
      <p class="fd-home__body">
        The Desk has no hardcoded catalogue: metadata comes from the server. Name
        the module and the DocType you want to open.
      </p>
      <form
        class="fd-home__form"
        onSubmit={(event) => {
          event.preventDefault();
          open();
        }}
      >
        <div class="fd-field">
          <label class="fd-field__label" for="home-module">
            Module
          </label>
          <Input
            id="home-module"
            name="module"
            value={module()}
            placeholder="Projects"
            autocomplete="off"
            onInput={(event) => setModule(event.currentTarget.value)}
          />
        </div>
        <div class="fd-field">
          <label class="fd-field__label" for="home-doctype">
            DocType
          </label>
          <Input
            id="home-doctype"
            name="doctype"
            value={doctype()}
            placeholder="Task"
            autocomplete="off"
            onInput={(event) => setDoctype(event.currentTarget.value)}
          />
        </div>
        <div>
          <Button type="submit" disabled={!canOpen()}>
            Open
          </Button>
        </div>
      </form>
    </div>
  );
}

export default function App() {
  return (
    <Router root={Shell}>
      <Route path="/" component={Home} />
      <Route path="/desk/:module/:doctype" component={ListPage} />
      <Route path="/desk/:module/:doctype/new" component={FormPage} />
      <Route path="/desk/:module/:doctype/:name" component={FormPage} />
      <Route path="*" component={NotFound} />
    </Router>
  );
}

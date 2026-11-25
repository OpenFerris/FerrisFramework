/**
 * The one screen whose link is wrong: no DocType, no module, no wasm.
 *
 * It offers the two real next steps (the home form, or the browser's back) and
 * nothing that pretends to know the app's catalogue.
 */

import { A, useLocation } from "@solidjs/router";

export default function NotFound() {
  const location = useLocation();
  return (
    <div class="fd-empty" aria-labelledby="not-found-title">
      <p class="fd-empty__title" id="not-found-title">
        Nothing lives at <code>{location.pathname}</code>
      </p>
      <p class="fd-empty__body">
        The Desk route is <code>/desk/&lt;module&gt;/&lt;doctype&gt;</code> for a
        list and <code>/desk/&lt;module&gt;/&lt;doctype&gt;/&lt;name&gt;</code> for
        a form.
      </p>
      <div class="fd-page__actions">
        <A class="fd-button fd-button--md" data-variant="default" href="/">
          Open a DocType
        </A>
      </div>
    </div>
  );
}

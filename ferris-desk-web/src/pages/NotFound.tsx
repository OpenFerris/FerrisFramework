/**
 * The one screen whose link is wrong: no DocType, no module, no wasm.
 *
 * It offers the two real next steps (the home form, or the browser's back) and
 * nothing that pretends to know the app's catalogue.
 */

import { A, useLocation } from "@solidjs/router";

import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from "@/components/ui/empty";

export default function NotFound() {
  const location = useLocation();
  return (
    <div class="mx-auto flex h-full w-full max-w-2xl flex-col justify-center gap-4 p-4">
      <Empty aria-labelledby="not-found-title">
        <EmptyTitle id="not-found-title">
          Nothing lives at <code>{location.pathname}</code>
        </EmptyTitle>
        <EmptyDescription>
          The Desk route is <code>/desk/&lt;module&gt;/&lt;doctype&gt;</code> for a
          list and <code>/desk/&lt;module&gt;/&lt;doctype&gt;/&lt;name&gt;</code> for
          a form.
        </EmptyDescription>
        <EmptyContent>
          <A
            class="inline-flex h-9 max-md:h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            href="/"
          >
            Open a DocType
          </A>
        </EmptyContent>
      </Empty>
    </div>
  );
}

/**
 * The one screen whose link is wrong: no DocType, no module, no wasm.
 *
 * It offers the two real next steps (the home form, or the browser's back) and
 * nothing that pretends to know the app's catalogue.
 */

import { useLocation } from "@solidjs/router";

import { Icon } from "@/app/icons";
import { st } from "@/app/text";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

export default function NotFound() {
  const location = useLocation();
  return (
    <div class="mx-auto flex h-full w-full max-w-2xl flex-col justify-center gap-4 p-4">
      <Empty aria-labelledby="not-found-title">
        <EmptyMedia variant="icon">
          <Icon name="info" class="size-5" />
        </EmptyMedia>
        <EmptyTitle id="not-found-title">
          {st("views.common.not_found_title", [["path", location.pathname]])}
        </EmptyTitle>
        <EmptyDescription>
          {st("views.common.not_found_route_hint")}
        </EmptyDescription>
        <EmptyContent>
          <Button as="a" href="/">
            {st("views.common.open_doctype")}
          </Button>
          <Button as="a" variant="outline" href="/desk">
            {st("views.common.go_to_desk")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

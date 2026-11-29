/**
 * The layout editor's header: title, undo/redo and the DocType-level actions.
 *
 * It is the only action row the route owns; the canvas below never repeats a
 * button the header already offers.
 */

import { Button } from "@/components/ui/button";
import { t } from "@/app/text";

export interface LayoutToolbarProps {
  doctype: string;
  module: string;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  metaLoaded: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onReload: () => void;
  onOpenSettings: () => void;
  onOpenExport: () => void;
}

export function LayoutToolbar(props: LayoutToolbarProps) {
  const exitHref = () =>
    `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(props.doctype)}`;

  return (
    <header class="flex flex-col gap-2 rounded-xl border bg-card px-3 py-2">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <Button as="a" variant="ghost" size="sm" href={exitHref()}>
          <span aria-hidden="true">←</span> {t("components.form.menu.back_to_list")}
        </Button>
        <div class="min-w-0 flex-1">
          <h1 id="layout-title" class="truncate text-base font-semibold">
            {t("components.form.layout.title", [["doctype", props.doctype]])}
          </h1>
          <p class="truncate text-xs text-muted-foreground">
            {t("components.form.layout.subtitle")}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2 sm:justify-end">
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("components.form.layout.undo")}
          disabled={props.saving || !props.canUndo}
          onClick={() => props.onUndo()}
        >
          <span aria-hidden="true">↶</span> {t("components.form.layout.undo_short")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("components.form.layout.redo")}
          disabled={props.saving || !props.canRedo}
          onClick={() => props.onRedo()}
        >
          <span aria-hidden="true">↷</span> {t("components.form.layout.redo_short")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={props.saving}
          onClick={() => props.onReload()}
        >
          {t("components.form.menu.reload")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={props.saving || !props.metaLoaded}
          onClick={() => props.onOpenSettings()}
        >
          {t("components.form.menu.doctype_settings")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={props.saving}
          onClick={() => props.onOpenExport()}
        >
          {t("components.form.menu.export_fixtures")}
        </Button>
        <Button as="a" variant="outline" size="sm" href={exitHref()}>
          {t("components.form.menu.exit_layout")}
        </Button>
      </div>
    </header>
  );
}

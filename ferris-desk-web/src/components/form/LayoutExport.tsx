/**
 * "Export fixtures": write this DocType's customizations into a plugin world.
 *
 * A runtime customization lives in the database and does not travel with the
 * app that needed it. `POST /api/customization/{doctype}/export` copies it to
 * `plugins/<app>/customizations/<doctype>.json`, which `ferris migrate`
 * replays on a fresh deployment.
 *
 * This dialog exports the whole customization (the reference's default scope):
 * a scoped export of ticked fields is a convenience the reference offers, but
 * it is not needed to make a world reproducible and is listed as a remaining
 * gap in the report.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiRequest, errorText } from "@/lib/effects";

export interface LayoutExportProps {
  open: boolean;
  doctype: string;
  onClose: () => void;
  onNotify: (level: "info" | "success" | "warning" | "error", text: string) => void;
}

export function LayoutExport(props: LayoutExportProps) {
  const [app, setApp] = createSignal("");
  const [exporting, setExporting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [written, setWritten] = createSignal<string | null>(null);

  createEffect(() => {
    if (!props.open) {
      setApp("");
      setError(null);
      setWritten(null);
      setExporting(false);
    }
  });

  const run = async () => {
    const target = app().trim();
    if (target === "") {
      setError("Name the app whose world receives the export.");
      return;
    }
    setExporting(true);
    setError(null);
    setWritten(null);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/customization/${encodeURIComponent(props.doctype)}/export`,
      body: { app: target, scope: null },
    });
    setExporting(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setError(errorText(outcome, "Could not export the customization"));
      return;
    }
    const path =
      outcome.body !== null &&
      typeof outcome.body === "object" &&
      !Array.isArray(outcome.body) &&
      typeof (outcome.body as { path?: unknown }).path === "string"
        ? (outcome.body as { path: string }).path
        : `${target}/customizations`;
    setWritten(path);
    props.onNotify("success", `Exported ${props.doctype} to ${path}`);
  };

  return (
    <Dialog
      open={props.open}
      title="Export fixtures"
      description={`Write the customization of ${props.doctype} into an app's plugin world.`}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            Close
          </Button>
          <Button variant="default" disabled={exporting()} onClick={() => void run()}>
            {exporting() ? "Exporting…" : "Export"}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3">
        <label class="flex flex-col gap-1 text-xs font-medium">
          App
          <Input
            type="text"
            value={app()}
            placeholder="mi-app"
            autofocus
            onInput={(event) => setApp(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void run();
              }
            }}
          />
          <span class="font-normal text-muted-foreground">
            Its world receives <code>customizations/{props.doctype}.json</code>.
          </span>
        </label>

        <Show when={error()}>
          {(message) => (
            <p
              class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {message()}
            </p>
          )}
        </Show>
        <Show when={written()}>
          {(path) => (
            <p
              class="rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm text-success"
              role="status"
            >
              Written to <code>{path()}</code>.
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}

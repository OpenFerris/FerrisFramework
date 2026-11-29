/**
 * The print center: choose a layout and page setup, preview it, then render
 * the real document through `ferris-print`.
 *
 * The backend owns every decision that matters: the format list comes from
 * `GET /api/print/formats/{doctype}` (stored rows plus the builtin layout),
 * the preview from `POST /api/print/preview/{doctype}`, and the printable file
 * from `POST /api/print/{doctype}/{name}`. This component only collects the
 * choice and paints loading, empty, error and preview states; it never renders
 * a format itself.
 *
 * The dialog is the Solid UI `AppDialog`, so the focus trap, Escape and the
 * backdrop are the same primitives every other Desk dialog uses.
 */

import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

import { t } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ariaBool } from "@/lib/aria";
import {
  BUILTIN_PRINT_FORMAT,
  builtinPrintFormat,
  defaultFormatName,
  downloadPrintBlob,
  fetchPrintFormats,
  fetchPrintLetterheads,
  invalidStoredFormats,
  isBuiltinFormat,
  openPrintBlob,
  previewPrint,
  printFilename,
  renderPrint,
  sortLetterheads,
  usableStoredFormats,
  type PrintFormatSummary,
  type PrintLetterhead,
  type PrintOrientation,
  type PrintOutput,
  type PrintPaperSize,
  type PrintSelection,
} from "@/lib/print";
import type { JsonValue } from "@/types/bridge";

export interface PrintDialogProps {
  open: boolean;
  doctype: string;
  name: string;
  /** The last saved document, used as the preview's data when it is an object. */
  doc: JsonValue;
  onClose: () => void;
}

type Action = "print" | "download";

interface PreviewKey {
  open: boolean;
  ready: boolean;
  doctype: string;
  name: string;
  format: string;
  output: PrintOutput;
  paper: PrintPaperSize;
  orientation: PrintOrientation;
  watermark: string;
  letterhead: string;
  tick: number;
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export function PrintDialog(props: PrintDialogProps) {
  const [formats, setFormats] = createSignal<PrintFormatSummary[]>([]);
  const [letterheads, setLetterheads] = createSignal<PrintLetterhead[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [ready, setReady] = createSignal(false);
  const [reloadTick, setReloadTick] = createSignal(0);

  const [formatName, setFormatName] = createSignal("");
  const [output, setOutput] = createSignal<PrintOutput>("pdf");
  const [paperSize, setPaperSize] = createSignal<PrintPaperSize>("");
  const [orientation, setOrientation] = createSignal<PrintOrientation>("");
  const [watermark, setWatermark] = createSignal("");
  const [letterhead, setLetterhead] = createSignal("");

  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [previewLoading, setPreviewLoading] = createSignal(false);
  const [previewError, setPreviewError] = createSignal<string | null>(null);
  const [previewTick, setPreviewTick] = createSignal(0);

  const [action, setAction] = createSignal<Action | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);

  let loadSeq = 0;
  let previewSeq = 0;
  let previewObjectUrl: string | null = null;
  let previewTimer: number | undefined;

  const usable = (): PrintFormatSummary[] => usableStoredFormats(formats());
  const invalid = (): PrintFormatSummary[] => invalidStoredFormats(formats());
  const builtin = (): PrintFormatSummary =>
    formats().find(isBuiltinFormat) ?? builtinPrintFormat();
  const formatOptions = (): PrintFormatSummary[] => [...usable(), builtin()];
  const selected = (): PrintFormatSummary | undefined =>
    formatOptions().find((entry) => entry.name === formatName());

  const selectedDescription = (): string => {
    const entry = selected();
    if (entry === undefined) {
      return "";
    }
    return isBuiltinFormat(entry)
      ? t("components.print.dialog.builtin_description")
      : entry.description;
  };

  const selection = (): PrintSelection => ({
    format: output(),
    printFormat: formatName(),
    paperSize: paperSize(),
    orientation: orientation(),
    watermark: watermark(),
    letterhead: letterhead(),
  });

  const canRender = (): boolean =>
    ready() && formatName() !== "" && props.doctype.trim() !== "" && props.name.trim() !== "";

  const revokePreview = (): void => {
    if (previewObjectUrl !== null && typeof URL !== "undefined") {
      URL.revokeObjectURL(previewObjectUrl);
    }
    previewObjectUrl = null;
    setPreviewUrl(null);
  };

  /** The format list for the open document's DocType. */
  const loadFormats = async (doctype: string): Promise<void> => {
    const seq = ++loadSeq;
    setLoading(true);
    setLoadError(null);
    setReady(false);
    setFormats([]);
    setLetterheads([]);
    setFormatName(BUILTIN_PRINT_FORMAT);
    setPreviewError(null);
    setPreviewLoading(false);
    setActionError(null);
    previewSeq += 1;
    revokePreview();

    try {
      const [list, heads] = await Promise.all([
        fetchPrintFormats(doctype),
        fetchPrintLetterheads(),
      ]);
      if (seq !== loadSeq) {
        return;
      }
      setFormats(list);
      setLetterheads(sortLetterheads(heads));
      setFormatName(defaultFormatName(list));
      setReady(true);
    } catch (failure) {
      if (seq !== loadSeq) {
        return;
      }
      // The builtin layout is part of the endpoint's contract, so a failed
      // list still leaves a usable print path instead of a dead dialog.
      setFormats([]);
      setLetterheads([]);
      setFormatName(BUILTIN_PRINT_FORMAT);
      setLoadError(messageOf(failure));
      setReady(true);
    } finally {
      if (seq === loadSeq) {
        setLoading(false);
      }
    }
  };

  createEffect(
    () => [props.open, reloadTick(), props.doctype] as const,
    ([open, , doctype]) => {
      if (!open) {
        loadSeq += 1;
        previewSeq += 1;
        setLoading(false);
        setReady(false);
        setFormats([]);
        setLetterheads([]);
        setFormatName("");
        setLoadError(null);
        setPreviewLoading(false);
        setPreviewError(null);
        setAction(null);
        setActionError(null);
        revokePreview();
        return;
      }

      setOutput("pdf");
      setPaperSize("");
      setOrientation("");
      setWatermark("");
      setLetterhead("");
      setActionError(null);
      if (doctype.trim() === "") {
        setFormats([]);
        setLetterheads([]);
        setFormatName(BUILTIN_PRINT_FORMAT);
        setReady(true);
        return;
      }
      void loadFormats(doctype);
    },
  );

  const runPreview = async (key: PreviewKey): Promise<void> => {
    const seq = ++previewSeq;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const blob = await previewPrint(
        key.doctype,
        {
          format: key.output,
          printFormat: key.format,
          paperSize: key.paper,
          orientation: key.orientation,
          watermark: key.watermark,
          letterhead: key.letterhead,
        },
        previewData(props.doc),
      );
      if (seq !== previewSeq) {
        return;
      }
      revokePreview();
      if (typeof URL === "undefined") {
        return;
      }
      previewObjectUrl = URL.createObjectURL(blob);
      setPreviewUrl(previewObjectUrl);
    } catch (failure) {
      if (seq !== previewSeq) {
        return;
      }
      setPreviewError(messageOf(failure));
    } finally {
      if (seq === previewSeq) {
        setPreviewLoading(false);
      }
    }
  };

  // Every option change re-renders the preview. The server is the only
  // renderer, and the dialog never compiles a format in the browser. The
  // watermark is free text, so changes are debounced instead of posting one
  // render per keystroke.
  createEffect(
    () => ({
      open: props.open,
      ready: ready(),
      doctype: props.doctype,
      name: props.name,
      format: formatName(),
      output: output(),
      paper: paperSize(),
      orientation: orientation(),
      watermark: watermark(),
      letterhead: letterhead(),
      tick: previewTick(),
    }),
    (key) => {
      if (previewTimer !== undefined) {
        window.clearTimeout(previewTimer);
        previewTimer = undefined;
      }
      if (!key.open || !key.ready || key.doctype.trim() === "" || key.name.trim() === "") {
        return;
      }
      if (key.format === "") {
        return;
      }
      previewTimer = window.setTimeout(() => {
        previewTimer = undefined;
        void runPreview(key);
      }, 300);
    },
  );

  onCleanup(() => {
    loadSeq += 1;
    previewSeq += 1;
    if (previewTimer !== undefined) {
      window.clearTimeout(previewTimer);
    }
    revokePreview();
  });

  const runAction = async (mode: Action): Promise<void> => {
    if (action() !== null || !canRender()) {
      return;
    }
    setAction(mode);
    setActionError(null);
    try {
      const blob = await renderPrint(props.doctype, props.name, selection());
      const filename = printFilename(props.doctype, props.name, output());
      if (mode === "print") {
        openPrintBlob(blob, filename);
      } else {
        downloadPrintBlob(blob, filename);
      }
    } catch (failure) {
      setActionError(messageOf(failure));
    } finally {
      setAction(null);
    }
  };

  const formatsNote = (): string | null => {
    if (loading() || loadError() !== null) {
      return null;
    }
    const invalidCount = invalid().length;
    if (usable().length === 0) {
      return invalidCount === 0
        ? t("components.print.dialog.empty")
        : t("components.print.dialog.no_usable", [["count", String(invalidCount)]]);
    }
    return invalidCount === 0
      ? null
      : t("components.print.dialog.invalid_some", [["count", String(invalidCount)]]);
  };

  return (
    <Dialog
      open={props.open}
      title={t("components.print.dialog.title")}
      description={t("components.print.dialog.description")}
      onClose={props.onClose}
      class="max-h-[90vh] overflow-y-auto sm:max-w-4xl"
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="outline"
            disabled={action() !== null || !canRender()}
            onClick={() => void runAction("download")}
          >
            {action() === "download"
              ? t("components.print.dialog.rendering")
              : t("components.print.dialog.download")}
          </Button>
          <Button
            variant="default"
            disabled={action() !== null || !canRender()}
            onClick={() => void runAction("print")}
          >
            {action() === "print"
              ? t("components.print.dialog.rendering")
              : t("components.print.dialog.print")}
          </Button>
        </>
      }
    >
      <div class="grid min-w-0 gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div class="flex min-w-0 flex-col gap-4">
          <Show when={loading()}>
            <p
              class="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner class="size-4" />
              {t("components.print.dialog.loading")}
            </p>
          </Show>

          <Show when={loadError()}>
            {(message) => (
              <div
                class="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                role="alert"
              >
                <span class="min-w-0 break-words">
                  {t("components.print.dialog.load_failed", [["message", message()]])}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setReloadTick((value) => value + 1)}
                >
                  {t("components.print.dialog.retry")}
                </Button>
              </div>
            )}
          </Show>

          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">{t("components.print.dialog.format")}</span>
            <Select
              value={formatName()}
              disabled={loading() || formatName() === ""}
              onChange={(event) => setFormatName(event.currentTarget.value)}
            >
              <For each={formatOptions()}>
                {(entry) => (
                  <option value={entry.name}>
                    {isBuiltinFormat(entry)
                      ? t("components.print.dialog.builtin")
                      : entry.formatName}
                  </option>
                )}
              </For>
            </Select>
          </label>

          <Show when={selectedDescription() !== ""}>
            <p class="text-xs text-muted-foreground">{selectedDescription()}</p>
          </Show>

          <Show when={formatsNote()}>
            {(note) => (
              <p
                class="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                role="status"
              >
                {note()}
              </p>
            )}
          </Show>

          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium">{t("components.print.dialog.output")}</span>
              <Select
                value={output()}
                onChange={(event) => setOutput(event.currentTarget.value as PrintOutput)}
              >
                <option value="pdf">{t("components.print.dialog.output_pdf")}</option>
                <option value="html">{t("components.print.dialog.output_html")}</option>
              </Select>
            </label>

            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium">{t("components.print.dialog.paper_size")}</span>
              <Select
                value={paperSize()}
                onChange={(event) =>
                  setPaperSize(event.currentTarget.value as PrintPaperSize)
                }
              >
                <option value="">{t("components.print.dialog.paper_default")}</option>
                <option value="a3">{t("components.print.dialog.paper_a3")}</option>
                <option value="a4">{t("components.print.dialog.paper_a4")}</option>
                <option value="a5">{t("components.print.dialog.paper_a5")}</option>
                <option value="letter">{t("components.print.dialog.paper_letter")}</option>
                <option value="legal">{t("components.print.dialog.paper_legal")}</option>
                <option value="tabloid">{t("components.print.dialog.paper_tabloid")}</option>
              </Select>
            </label>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium">{t("components.print.dialog.orientation")}</span>
              <Select
                value={orientation()}
                onChange={(event) =>
                  setOrientation(event.currentTarget.value as PrintOrientation)
                }
              >
                <option value="">{t("components.print.dialog.orientation_default")}</option>
                <option value="portrait">
                  {t("components.print.dialog.orientation_portrait")}
                </option>
                <option value="landscape">
                  {t("components.print.dialog.orientation_landscape")}
                </option>
              </Select>
            </label>

            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium">{t("components.print.dialog.letterhead")}</span>
              <Select
                value={letterhead()}
                onChange={(event) => setLetterhead(event.currentTarget.value)}
              >
                <option value="">
                  {t("components.print.dialog.letterhead_default")}
                </option>
                <For each={letterheads()}>
                  {(head) => (
                    <option value={head.name}>
                      {head.isDefault
                        ? t("components.print.dialog.letterhead_default_named", [
                            ["name", head.label],
                          ])
                        : head.label}
                    </option>
                  )}
                </For>
              </Select>
            </label>
          </div>

          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">{t("components.print.dialog.watermark")}</span>
            <Input
              value={watermark()}
              autocomplete="off"
              placeholder={t("components.print.dialog.watermark_placeholder")}
              onInput={(event) => setWatermark(event.currentTarget.value)}
            />
          </label>
        </div>

        <div class="flex min-w-0 flex-col gap-2">
          <div
            class="relative min-h-80 overflow-hidden rounded-lg border border-border bg-muted"
            aria-busy={ariaBool(previewLoading())}
          >
            <Show
              when={previewUrl()}
              fallback={
                <div class="flex h-[60vh] min-h-80 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                  <Show
                    when={previewLoading()}
                    fallback={<span>{t("components.print.dialog.preview_empty")}</span>}
                  >
                    <Spinner />
                    <span>{t("components.print.dialog.preview_loading")}</span>
                  </Show>
                </div>
              }
            >
              {(url) => (
                <iframe
                  src={url()}
                  title={t("components.print.dialog.preview_title")}
                  class="h-[60vh] min-h-80 w-full bg-background"
                  sandbox={output() === "html" ? "" : undefined}
                />
              )}
            </Show>

            <Show when={previewLoading() && previewUrl() !== null}>
              <p class="absolute right-2 top-2 flex items-center gap-1.5 rounded-md border border-border bg-background/90 px-2 py-1 text-xs text-muted-foreground">
                <Spinner class="size-3" />
                {t("components.print.dialog.preview_loading")}
              </p>
            </Show>
          </div>

          <Show when={previewError()}>
            {(message) => (
              <div
                class="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                role="alert"
              >
                <span class="min-w-0 break-words">
                  {t("components.print.dialog.preview_failed", [["message", message()]])}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPreviewTick((value) => value + 1)}
                >
                  {t("components.print.dialog.retry")}
                </Button>
              </div>
            )}
          </Show>
        </div>
      </div>

      <Show when={actionError()}>
        {(message) => (
          <p
            class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {t("components.print.dialog.render_failed", [["message", message()]])}
          </p>
        )}
      </Show>
    </Dialog>
  );
}

/** A real JSON object is sample data; anything else leaves the format's own. */
function previewData(doc: JsonValue): JsonValue | undefined {
  return doc !== null && typeof doc === "object" && !Array.isArray(doc) ? doc : undefined;
}

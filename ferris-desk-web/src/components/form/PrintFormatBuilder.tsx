/**
 * The Print Format builder: a full-screen dialog over one stored row.
 *
 * The row is an ordinary `Print Format` document, so the builder is a view over
 * the same API the form uses: it reads the stored document the form already
 * loaded, saves through `PUT /api/resource/Print Format/{name}`, and asks
 * `POST /api/print/preview/{doctype}` to render both the draft (an inline
 * `template`/`engine`/`data` pair) and the saved format (`print_format`) for
 * comparison. It never compiles a template in the browser.
 *
 * The dependency-free rules (reading, validation, both wire bodies, change
 * detection) live in `lib/print-format-builder.ts`; the two halves of the
 * surface live in `PrintFormatBuilderFields` and `PrintFormatBuilderPreview`.
 * This file owns the dialog, the debounce, the blob URL and the two requests.
 */

import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import {
  applyPrintPreset,
  buildPrintFormatPreviewPayload,
  buildPrintFormatSavePayload,
  buildStoredPrintFormatPreviewPayload,
  hasPrintFormatChanges,
  readPrintFormatDraft,
  validatePrintFormatDraft,
  type PrintFormatDraft,
  type PrintFormatField,
  type PrintFormatIssue,
} from "@/lib/print-format-builder";
import {
  fetchPrintLetterheads,
  fetchPrintPresets,
  previewPrintInline,
  savePrintFormatDocument,
  sortLetterheads,
  type PrintLetterhead,
  type PrintOutput,
  type PrintPreset,
} from "@/lib/print";
import type { JsonValue } from "@/types/bridge";

import { PrintFormatBuilderFields } from "./PrintFormatBuilderFields";
import {
  PrintFormatBuilderPreview,
  type PrintFormatPreviewSource,
} from "./PrintFormatBuilderPreview";

export interface PrintFormatBuilderProps {
  open: boolean;
  /** The stored document's name (`/api/resource/Print Format/{name}`). */
  name: string;
  /** The stored document the form already loaded. */
  doc: JsonValue;
  onClose: () => void;
  /** The row changed; the caller should reload the form's document. */
  onSaved: () => void;
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export function PrintFormatBuilder(props: PrintFormatBuilderProps) {
  const [draft, setDraft] = createSignal<PrintFormatDraft>(
    readPrintFormatDraft(null),
  );
  const [baseline, setBaseline] = createSignal<PrintFormatDraft>(
    readPrintFormatDraft(null),
  );
  const [previewSource, setPreviewSource] =
    createSignal<PrintFormatPreviewSource>("draft");
  const [previewOutput, setPreviewOutput] = createSignal<PrintOutput>("pdf");
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [previewLoading, setPreviewLoading] = createSignal(false);
  const [previewError, setPreviewError] = createSignal<string | null>(null);
  const [previewTick, setPreviewTick] = createSignal(0);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [saved, setSaved] = createSignal(false);
  const [saveAttempted, setSaveAttempted] = createSignal(false);
  const [letterheads, setLetterheads] = createSignal<PrintLetterhead[]>([]);
  const [presets, setPresets] = createSignal<PrintPreset[]>([]);

  let previewSeq = 0;
  let previewTimer: number | undefined;
  let previewObjectUrl: string | null = null;
  /** A save happened during this open; the caller reloads on close. */
  let persisted = false;

  const hasDocument = (): boolean =>
    props.doc !== null &&
    typeof props.doc === "object" &&
    !Array.isArray(props.doc);

  const issues = createMemo(() => validatePrintFormatDraft(draft()));
  const issueFields = createMemo(
    () => new Set<PrintFormatField>(issues().map((issue) => issue.field)),
  );
  const dirty = createMemo(() => hasPrintFormatChanges(draft(), baseline()));
  const invalid = (field: PrintFormatField): boolean => issueFields().has(field);

  const update = <K extends keyof PrintFormatDraft,>(
    field: K,
    value: PrintFormatDraft[K],
  ): void => {
    setDraft((current) => ({ ...current, [field]: value }));
    setSaved(false);
  };

  /** Copy a builtin style into the draft's template and engine. */
  const applyPreset = (preset: PrintPreset): void => {
    setDraft((current) => applyPrintPreset(current, preset));
    setSaved(false);
  };

  const revokePreview = (): void => {
    if (previewObjectUrl !== null && typeof URL !== "undefined") {
      URL.revokeObjectURL(previewObjectUrl);
    }
    previewObjectUrl = null;
    setPreviewUrl(null);
  };

  const runPreview = async (
    doctype: string,
    body: Record<string, JsonValue>,
  ): Promise<void> => {
    const seq = ++previewSeq;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const blob = await previewPrintInline(doctype, body);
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
      revokePreview();
      setPreviewError(messageOf(failure));
    } finally {
      if (seq === previewSeq) {
        setPreviewLoading(false);
      }
    }
  };

  // Opening (or switching to another stored row) starts from the server's
  // document. The form is clean when the builder opens, so there is no live
  // form edit to merge here.
  createEffect(
    () => ({ open: props.open, name: props.name, doc: props.doc }),
    (state) => {
      previewSeq += 1;
      if (previewTimer !== undefined) {
        window.clearTimeout(previewTimer);
        previewTimer = undefined;
      }
      revokePreview();
      setPreviewLoading(false);
      setPreviewError(null);
      setSaveError(null);
      setSaving(false);
      setSaved(false);
      setSaveAttempted(false);
      setPreviewSource("draft");
      setPreviewOutput("pdf");
      persisted = false;
      const initial = readPrintFormatDraft(state.doc);
      setDraft(initial);
      setBaseline(initial);
      // The two catalogues are metadata: a failed request leaves the selects
      // empty and the format still saves with its own values.
      if (state.open) {
        void fetchPrintLetterheads().then((list) =>
          setLetterheads(sortLetterheads(list)),
        );
        void fetchPrintPresets().then((list) => setPresets(list));
      }
    },
  );

  // Every draft edit, mode change or output change re-renders after a short
  // debounce. The server is the only renderer; this effect only schedules.
  createEffect(
    () => {
      const source = previewSource();
      const built =
        source === "stored"
          ? {
              body: buildStoredPrintFormatPreviewPayload(
                props.name,
                previewOutput(),
              ),
              issues: [] as PrintFormatIssue[],
            }
          : buildPrintFormatPreviewPayload(draft(), previewOutput());
      return {
        open: props.open,
        document: hasDocument(),
        source,
        name: props.name,
        // A draft preview targets the document type being edited; the stored
        // comparison must target the type the saved row actually has.
        doctype:
          source === "stored"
            ? baseline().docType.trim()
            : draft().docType.trim(),
        body: built.body,
        issues: built.issues,
        tick: previewTick(),
      };
    },
    (state) => {
      if (previewTimer !== undefined) {
        window.clearTimeout(previewTimer);
        previewTimer = undefined;
      }
      if (!state.open || !state.document) {
        return;
      }
      if (state.source === "stored" && state.name.trim() === "") {
        return;
      }
      if (state.doctype === "") {
        previewSeq += 1;
        revokePreview();
        setPreviewLoading(false);
        setPreviewError(
          tOr(
            "components.print.builder.preview.missing_doctype",
            "Set the document type before previewing.",
          ),
        );
        return;
      }
      const blocked = state.issues.some(
        (issue) => issue.field === "parameters" || issue.field === "sampleData",
      );
      if (blocked) {
        previewSeq += 1;
        revokePreview();
        setPreviewLoading(false);
        setPreviewError(
          tOr(
            "components.print.builder.preview.invalid_json",
            "Fix the JSON fields before previewing.",
          ),
        );
        return;
      }
      previewTimer = window.setTimeout(() => {
        previewTimer = undefined;
        void runPreview(state.doctype, state.body);
      }, 450);
    },
  );

  onCleanup(() => {
    previewSeq += 1;
    if (previewTimer !== undefined) {
      window.clearTimeout(previewTimer);
    }
    revokePreview();
  });

  const save = async (): Promise<void> => {
    if (saving() || !hasDocument() || props.name.trim() === "") {
      return;
    }
    setSaveAttempted(true);
    setSaveError(null);
    const built = buildPrintFormatSavePayload(draft());
    if (!built.ok) {
      return;
    }
    setSaving(true);
    try {
      await savePrintFormatDocument(props.name, built.payload);
      persisted = true;
      setSaved(true);
      setSaveAttempted(false);
      // The server may normalise a value (a trimmed name); the canonical draft
      // is the payload it accepted, so the dirty comparison survives a save.
      setBaseline(readPrintFormatDraft(built.payload));
      setPreviewTick((value) => value + 1);
    } catch (failure) {
      setSaveError(messageOf(failure));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = (): void => {
    if (persisted) {
      persisted = false;
      props.onSaved();
    }
    props.onClose();
  };

  const canSave = (): boolean =>
    hasDocument() && props.name.trim() !== "" && !saving();

  return (
    <Dialog
      open={props.open}
      title={tOr("components.print.builder.title", "Print format builder")}
      description={tOr(
        "components.print.builder.description",
        "Edit the stored Print Format and preview it. Every preview is rendered by the server.",
      )}
      onClose={requestClose}
      class="max-h-[92vh] overflow-y-auto sm:max-w-6xl"
      footer={
        <>
          <span class="text-xs text-muted-foreground sm:mr-auto" role="status">
            {dirty()
              ? tOr("components.print.builder.unsaved", "Unsaved changes")
              : saved()
                ? tOr("components.print.builder.saved", "Saved")
                : ""}
          </span>
          <Button variant="outline" onClick={requestClose}>
            {tOr("components.print.builder.close", "Close")}
          </Button>
          <Button
            variant="default"
            disabled={!canSave()}
            onClick={() => void save()}
          >
            {saving()
              ? tOr("components.print.builder.saving", "Saving…")
              : tOr("components.print.builder.save", "Save")}
          </Button>
        </>
      }
    >
      <Show
        when={hasDocument()}
        fallback={
          <p
            class="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
            role="status"
          >
            {tOr(
              "components.print.builder.no_document",
              "Open a saved Print Format to use the builder.",
            )}
          </p>
        }
      >
        <div class="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          <PrintFormatBuilderFields
            draft={draft()}
            invalid={invalid}
            issues={issues()}
            saveAttempted={saveAttempted()}
            saveError={saveError()}
            letterheads={letterheads()}
            presets={presets()}
            onUpdate={update}
            onPreset={applyPreset}
          />
          <PrintFormatBuilderPreview
            source={previewSource()}
            output={previewOutput()}
            url={previewUrl()}
            loading={previewLoading()}
            error={previewError()}
            onSource={setPreviewSource}
            onOutput={setPreviewOutput}
            onRetry={() => setPreviewTick((value) => value + 1)}
          />
        </div>
      </Show>
    </Dialog>
  );
}

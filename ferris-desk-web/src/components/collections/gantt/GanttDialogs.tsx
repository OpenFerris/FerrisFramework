/**
 * The Gantt date dialog: the keyboard path to the same write the drag performs.
 *
 * The board's pointer drags are an enhancement (a mouse can move and resize a
 * bar); this dialog is what makes editing reachable without one, and it is the
 * place a reader can type an exact day. It collects two `YYYY-MM-DD` values and
 * hands them back as a validated range: the order is checked here, so an
 * inverted pair never reaches the write.
 */

import { on } from "@/lib/solid-compat";

import { createSignal, createTrackedEffect, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatDay, parseDay, type DayNumber, type GanttRange } from "@/lib/gantt";

export interface GanttDatesDialogProps {
  open: boolean;
  label: string;
  /** Absolute day the bar starts on; `null` while no bar is being edited. */
  start: DayNumber | null;
  end: DayNumber | null;
  busy: boolean;
  onClose: () => void;
  onSave: (range: GanttRange) => void;
}

export function GanttDatesDialog(props: GanttDatesDialogProps) {
  const [start, setStart] = createSignal("");
  const [end, setEnd] = createSignal("");

  // Every opening starts from the document's current dates, so the dialog
  // never shows the previous bar's range.
  createTrackedEffect(
    on(
      () => [props.open, props.start, props.end] as const,
      ([open, first, last]) => {
        if (!open) {
          return;
        }
        setStart(first === null ? "" : formatDay(first));
        setEnd(last === null ? "" : formatDay(last));
      },
    ),
  );

  const startDay = () => parseDay(start());
  const endDay = () => parseDay(end());
  const invalid = () => {
    const first = startDay();
    const last = endDay();
    return first === null || last === null || last < first;
  };
  const incomplete = () => start().trim() === "" || end().trim() === "";

  const save = () => {
    const first = startDay();
    const last = endDay();
    if (first === null || last === null || last < first) {
      return;
    }
    props.onSave({ start: first, end: last });
  };

  return (
    <Dialog
      open={props.open}
      title={tOr("views.gantt.dates_title", "Dates of “{label}”", [["label", props.label]])}
      description={tOr(
        "views.gantt.dates_description",
        "Drag the bar to move it, or an edge to change the start or the end. Pick the days here instead when using the keyboard.",
      )}
      onClose={props.onClose}
      footer={
        <div class="flex justify-end gap-2">
          <Button variant="outline" onClick={props.onClose}>
            {tOr("common.cancel", "Cancel")}
          </Button>
          <Button disabled={props.busy || invalid()} onClick={save}>
            {tOr("views.gantt.dates_save", "Save dates")}
          </Button>
        </div>
      }
    >
      <div class="flex flex-col gap-4">
        <Field>
          <FieldLabel for="gantt-date-start">
            {tOr("views.gantt.dates_start", "Start date")}
          </FieldLabel>
          <Input
            id="gantt-date-start"
            type="date"
            value={start()}
            disabled={props.busy}
            onInput={(event) => setStart(event.currentTarget.value)}
          />
        </Field>
        <Field>
          <FieldLabel for="gantt-date-end">{tOr("views.gantt.dates_end", "End date")}</FieldLabel>
          <Input
            id="gantt-date-end"
            type="date"
            value={end()}
            disabled={props.busy}
            onInput={(event) => setEnd(event.currentTarget.value)}
          />
        </Field>
        <Show when={!incomplete() && invalid()}>
          <p role="alert" class="text-sm text-destructive">
            {tOr("views.gantt.dates_invalid", "The end date must be on or after the start date.")}
          </p>
        </Show>
      </div>
    </Dialog>
  );
}

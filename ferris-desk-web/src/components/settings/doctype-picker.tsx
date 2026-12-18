/**
 * Settings -> DocTypes: the search row that opens an already saved `DocType`.
 *
 * Presentational and controlled: the container owns the catalogue, the loaded
 * draft and the load itself; this component paints the two pickers, the two
 * buttons that ask for a read and the warnings of a catalogue that could not
 * be fetched. The catalogue select and the free-text lookup stay separate on
 * purpose: a name the catalogue does not list can still be typed and loaded.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { DocTypeSelect, Feedback, SettingsField } from "./Section";

export interface DocTypePickerProps {
  /** The names the Desk catalogue publishes. */
  catalogue: string[];
  /** Why the catalogue is missing, when that read failed. */
  catalogueError: string | null;
  /** Why the field/module catalogues are missing, when that read failed. */
  metadataCatalogueError: string | null;
  /** The typed or picked name; the container also rewrites it after a save. */
  value: string;
  /** A read, save or delete is in flight. */
  busy: boolean;
  onValueChange: (value: string) => void;
  onLoad: () => void;
  onNew: () => void;
}

export function DocTypePicker(props: DocTypePickerProps) {
  return (
    <>
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,18rem)_auto] lg:items-start">
        <SettingsField
          id="doctype-catalogue"
          class="w-full lg:w-56"
          label={tOr("views.doctype_builder.catalogue_label", "Available DocTypes")}
        >
          <DocTypeSelect
            id="doctype-catalogue"
            value={props.catalogue.includes(props.value) ? props.value : ""}
            options={props.catalogue}
            disabled={props.busy}
            onChange={(value) => props.onValueChange(value)}
          />
        </SettingsField>

        <SettingsField
          id="doctype-lookup"
          class="w-full lg:w-64"
          label={tOr("views.doctype_builder.lookup_label", "Load an existing DocType")}
          hint={tOr(
            "views.doctype_builder.lookup_hint",
            "A name the catalogue does not list can still be typed here.",
          )}
        >
          <Input
            id="doctype-lookup"
            class="h-8"
            value={props.value}
            placeholder={tOr("views.doctype_builder.lookup_placeholder", "e.g. Sales Invoice")}
            aria-describedby="doctype-lookup-hint"
            onInput={(event) => props.onValueChange(event.currentTarget.value)}
          />
        </SettingsField>

        <div class="flex flex-wrap items-center gap-2 lg:pt-6">
          <Button variant="default" size="sm" disabled={props.busy} onClick={() => props.onLoad()}>
            {tOr("views.doctype_builder.load", "Load")}
          </Button>
          <Button variant="outline" size="sm" disabled={props.busy} onClick={() => props.onNew()}>
            {tOr("views.doctype_builder.new", "New DocType")}
          </Button>
        </div>
      </div>

      <Show when={props.catalogueError}>
        {(message) => <Feedback kind="warning" message={message()} />}
      </Show>
      <Show when={props.metadataCatalogueError}>
        {(message) => <Feedback kind="warning" message={message()} />}
      </Show>
    </>
  );
}

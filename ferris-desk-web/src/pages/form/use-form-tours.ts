/**
 * The DocType's guided tours: fetch once per DocType, keep only tours with
 * steps, and run one step at a time.
 *
 * Tours are metadata (`Form Tour`/`Form Tour Step`), never hardcoded: the page
 * only decides when to ask and which one is open. `includeNameField` prepends
 * the name row when the declaration asks for it, and a tour that completes with
 * `saveOnCompletion` saves only when the core says the document can be saved.
 */

import { createSignal, createTrackedEffect, type Accessor } from "solid-js";

import { t } from "@/app/text";
import { on } from "@/lib/solid-compat";
import { fetchFormTours, type FormTour } from "@/lib/form-tours";
import type { FormCommand, FormView } from "@/types/bridge";

export interface FormToursDeps {
  view: Accessor<FormView | null>;
  doctype: Accessor<string>;
  send: (command: FormCommand) => void;
}

export function useFormTours(deps: FormToursDeps) {
  const [tours, setTours] = createSignal<FormTour[]>([]);
  const [activeTour, setActiveTour] = createSignal<FormTour | null>(null);

  // Tours belong to the DocType, not to one document. Fetch once per doctype
  // and keep only tours that actually have steps.
  createTrackedEffect(
    on(
      () => deps.view()?.doctype ?? deps.doctype(),
      (name) => {
        let live = true;
        setActiveTour(null);
        if (name === "") {
          setTours([]);
          return;
        }
        void fetchFormTours(name).then((list) => {
          if (live) {
            setTours(list.filter((tour) => tour.steps.length > 0));
          }
        });
        return () => {
          live = false;
        };
      },
    ),
  );

  const startTour = (tour: FormTour): void => {
    const steps = [...tour.steps];
    if (tour.includeNameField && !steps.some((step) => step.fieldname === "name")) {
      steps.unshift({
        fieldname: "name",
        title: t("components.form.tour.name_title"),
        description: t("components.form.tour.name_description"),
        position: "bottom",
        nextCondition: "",
        isTableField: false,
        parentField: "",
      });
    }
    setActiveTour({ ...tour, steps });
  };

  const finishTour = (): void => {
    const tour = activeTour();
    setActiveTour(null);
    if (tour?.saveOnCompletion && (deps.view()?.actions.can_save ?? false)) {
      deps.send("Save");
    }
  };

  return { tours, activeTour, setActiveTour, startTour, finishTour };
}

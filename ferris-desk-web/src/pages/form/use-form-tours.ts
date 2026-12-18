/**
 * The DocType's guided tours: fetch once per DocType, keep only tours with
 * steps, and run one step at a time.
 *
 * Tours are metadata (`Form Tour`/`Form Tour Step`), never hardcoded: the page
 * only decides when to ask and which one is open. The stored `enabled`, `route`
 * and `reference_name` flags narrow the list to what applies to the open route
 * and document. `includeNameField` prepends the name row when the declaration
 * asks for it, and a tour that completes with `saveOnCompletion` saves only when
 * the core says the document can be saved.
 *
 * The caller supplies the current pathname (`route`), so this module stays free
 * of router hooks and remains testable with plain accessors.
 */

import {
  createEffect,
  createMemo,
  createSignal,
  createTrackedEffect,
  type Accessor,
} from "solid-js";

import { usePreferencesOptional } from "@/app/preferences";
import { t } from "@/app/text";
import { on } from "@/lib/solid-compat";
import { fetchFormTours, tourApplies, type FormTour } from "@/lib/form-tours";
import type { FormCommand, FormView } from "@/types/bridge";

/** The `view_preferences` key that stores `{ [tourName]: true }`. */
const SEEN_KEY = "form_tours";

export interface FormToursDeps {
  view: Accessor<FormView | null>;
  doctype: Accessor<string>;
  /** The current Desk pathname, supplied by the page (no router hook here). */
  route: Accessor<string>;
  send: (command: FormCommand) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function useFormTours(deps: FormToursDeps) {
  const preferences = usePreferencesOptional();
  // Fetch every tour of the DocType; `tours` is the route/document-filtered
  // view the bar and auto-start read.
  const [allTours, setAllTours] = createSignal<FormTour[]>([]);
  // Solid 2's createSignal setter does not apply object values reliably, so use
  // a store for the active tour.
  const [activeTourName, setActiveTourName] = createSignal<string | null>(null);
  const activeTour = createMemo(() => {
    const name = activeTourName();
    if (name === null) return null;
    return tours().find((tour) => tour.name === name) ?? null;
  });
  // The local Set is the fallback outside a provider and the immediate memory
  // of a just-seen tour; `seenVersion` makes `isSeen` reactive for both.
  const [seenVersion, setSeenVersion] = createSignal(0);
  const locallySeen = new Set<string>();
  // A tour is auto-offered at most once per mount, even when the view reloads.
  const attempted = new Set<string>();

  const isSeen = (name: string): boolean => {
    seenVersion();
    if (locallySeen.has(name)) {
      return true;
    }
    if (preferences === null) {
      return false;
    }
    const stored = preferences.preferences().view_preferences[SEEN_KEY];
    return isRecord(stored) && stored[name] === true;
  };

  const markSeen = (name: string): void => {
    if (name === "") {
      return;
    }
    if (!locallySeen.has(name)) {
      locallySeen.add(name);
      setSeenVersion((value) => value + 1);
    }
    if (preferences === null) {
      return;
    }
    const current = preferences.preferences().view_preferences;
    const stored = current[SEEN_KEY];
    const seen: Record<string, unknown> = isRecord(stored) ? { ...stored } : {};
    if (seen[name] === true) {
      return;
    }
    seen[name] = true;
    preferences.setViewPrefs({ ...current, [SEEN_KEY]: seen });
  };

  // Tours belong to the DocType, not to one document. Fetch once per doctype
  // and keep only tours that actually have steps.
  // Track only the doctype name, not the whole view, so the active tour is
  // not cleared when the document data loads.
  const doctypeName = createMemo(() => deps.view()?.doctype ?? deps.doctype());
  createTrackedEffect(
    on(
      () => doctypeName(),
      (name) => {
        let live = true;
        if (name === "") {
          setAllTours([]);
          return;
        }
        void fetchFormTours(name).then((list) => {
          if (live) {
            setAllTours(list.filter((tour) => tour.steps.length > 0));
          }
        });
        return () => {
          live = false;
        };
      },
    ),
  );

  const tours = createMemo(() => {
    const current = deps.view();
    const name = current?.name ?? "";
    const isNew = current?.is_new ?? true;
    const pathname = deps.route();
    return allTours()
      .filter((tour) => tourApplies(tour, pathname, { name, isNew }))
      .sort((a, b) => {
        if (a.isStandard !== b.isStandard) {
          return a.isStandard ? -1 : 1;
        }
        return a.title.localeCompare(b.title);
      });
  });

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
        hideButtons: false,
      });
    }
    const next = { ...tour, steps };
    // Store only the name: Solid 2's createSignal setter applies string values
    // reliably, unlike object values.
    setActiveTourName(next.name);
  };

  // An existing document can offer the first-document tour once: start it, then
  // mark it seen so navigating away does not nag.
  // Auto-start: use the tracked bridge so the effect re-runs when tours() resolves.
  createTrackedEffect(() => {
    const current = deps.view();
    if (current === null || current.is_new || current.name.trim() === "") {
      return;
    }
    const candidate = tours().find(
      (tour) =>
        tour.showFirstDocumentTour && !attempted.has(tour.name) && !isSeen(tour.name),
    );
    if (candidate === undefined) {
      return;
    }
    attempted.add(candidate.name);
    markSeen(candidate.name);
    startTour(candidate);
  });

  const closeTour = (): void => {
    const tour = activeTour();
    if (tour !== null) {
      markSeen(tour.name);
    }
    setActiveTourName(null);
  };

  const finishTour = (): void => {
    const tour = activeTour();
    if (tour !== null) {
      markSeen(tour.name);
    }
    setActiveTourName(null);
    if (tour?.saveOnCompletion && (deps.view()?.actions.can_save ?? false)) {
      deps.send("Save");
    }
  };

  return {
    tours,
    activeTour,
    startTour,
    closeTour,
    finishTour,
    isSeen,
    markSeen,
  };
}

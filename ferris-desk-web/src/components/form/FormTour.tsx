/**
 * The guided Form Tour overlay.
 *
 * Frappe renders a tour with a spotlight over one field and a small card with
 * the step copy. This is the same shape without a dependency: four fixed
 * panels surround the target (so the target stays uncovered and the rest of the
 * page is inert), a card anchored to it, and Back/Next/Skip plus Escape/arrow
 * keys. A step whose target is not currently visible still renders its copy;
 * the card centers instead of pointing at nothing.
 */

import { Portal } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onSettled, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { tourTarget, type FormTour } from "@/lib/form-tours";

export interface FormTourProps {
  tour: FormTour;
  onClose: () => void;
  /** The last step was completed (the parent may save the document). */
  onFinish: () => void;
  /** Reveal a field before measuring: the parent switches to its tab. */
  onReveal?: (fieldname: string) => void;
  /**
   * Evaluate a step's `next_condition` against the current document.
   * `null` means the expression is not a valid rule; the tour then stays on
   * the step and shows the warning instead of advancing.
   */
  canAdvance?: (nextCondition: string) => boolean | null;
}

export function FormTour(props: FormTourProps) {
  const titleId = createUniqueId();
  const [index, setIndex] = createSignal(0);
  const [rect, setRect] = createSignal<DOMRect | null>(null);
  // A single backdrop clipped to a rounded hole: the hole's radius is the
  // same as the target's outline, so the two line up exactly.
  const clipPath = createMemo(() => {
    const b = rect();
    if (b === null) {
      return "none";
    }
    const r = 12;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const top = Math.max(0, b.top - r);
    const bottom = Math.min(h, b.bottom + r);
    const left = Math.max(0, b.left - r);
    const right = Math.min(w, b.right + r);
    return `path(evenodd, "M 0 0 H ${w} V ${h} H 0 Z M ${left + r} ${top} H ${right - r} A ${r} ${r} 0 0 1 ${right} ${top + r} V ${bottom - r} A ${r} ${r} 0 0 1 ${right - r} ${bottom} H ${left + r} A ${r} ${r} 0 0 1 ${left} ${bottom - r} V ${top + r} A ${r} ${r} 0 0 1 ${left + r} ${top} Z")`;
  });
  const [warning, setWarning] = createSignal<string | null>(null);
  let panel: HTMLDivElement | undefined;
  let highlighted: HTMLElement | null = null;
  let syncToken = 0;

  const steps = () => props.tour.steps;
  const current = () => steps()[index()];
  const last = () => index() >= steps().length - 1;

  const clearHighlight = (): void => {
    highlighted?.classList.remove("ferris-tour-target");
    highlighted = null;
  };

  const sync = (): void => {
    const step = current();
    const token = (syncToken += 1);
    if (step === undefined) {
      setRect(null);
      return;
    }
    // A child-table step points at the table field so the parent can switch to
    // the tab that owns it; the target lookup then runs inside that container.
    const reveal =
      step.isTableField && step.parentField !== "" ? step.parentField : step.fieldname;
    props.onReveal?.(reveal);

    // Clear the hole immediately so a stale rectangle never survives a step
    // change while the next measurement is pending.
    setRect(null);
    const apply = (): void => {
      if (token !== syncToken) {
        return;
      }
      const target = tourTarget(step);
      if (highlighted !== target) {
        clearHighlight();
        highlighted = target;
        target?.classList.add("ferris-tour-target");
        // Make the target focusable so Tab can reach it.
        if (target !== null) {
          (target as HTMLElement).tabIndex = 1;
        }
        // Disable tabbing on every other focusable element so Tab cycles
        // between the target and the panel buttons.
        const allowed = new Set<HTMLElement>();
        if (target !== null) {
          allowed.add(target);
          for (const el of target.querySelectorAll<HTMLElement>("input, button, select, textarea, a, [tabindex]:not([tabindex=\"-1\"])") ) {
            allowed.add(el);
          }
        }
        if (panel !== undefined) {
          for (const el of panel.querySelectorAll<HTMLElement>("button:not([disabled]), [href], [tabindex]:not([tabindex=\"-1\"])") ) {
            allowed.add(el);
          }
        }
        for (const el of document.querySelectorAll<HTMLElement>("a, button, input, select, textarea, [tabindex]:not([tabindex=\"-1\"])") ) {
          if (!allowed.has(el) && el.tabIndex >= 0) {
            el.setAttribute("data-tour-tabindex", String(el.tabIndex));
            el.tabIndex = -1;
            inerted.push(el);
          }
        }
      }
      if (target !== null) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        const next = target.getBoundingClientRect();
        // A zero-size target (hidden/collapsed) would paint a full-screen
        // hole; fall back to the centered card so the field is not blocked.
        if (next.width > 0 && next.height > 0) {
          setRect(next);
        } else {
          setRect(null);
        }
      } else {
        setRect(null);
      }
    };

    // Let a tab switch (triggered by `onReveal`) paint before measuring. Two
    // frames are needed because the first one only schedules the DOM update.
    // Without a frame scheduler (a bare test environment) measure immediately.
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(apply));
    } else {
      apply();
    }
  };

  const measure = (): void => {
    if (highlighted !== null) {
      setRect(highlighted.getBoundingClientRect());
    }
  };

  createEffect(
    () => [index(), props.tour.name] as const,
    () => {
      setWarning(null);
      sync();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const first = panel?.querySelector<HTMLElement>("button");
          if (first) {
            first.focus();
          } else {
            panel?.focus();
          }
        });
      });
    },
  );

  let previousOverflow = "";
  let inerted: HTMLElement[] = [];
  let closeHandler: ((event: MouseEvent) => void) | null = null;
  let keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  // Defer setup to the next macrotask so the DOM (including overlayRoot ref)
  // is fully painted before we apply inert and register listeners.
  setTimeout(() => {
    // The tour owns the screen: the page behind the overlay must not scroll,
    // and its focusable elements must not be reachable, so Tab stays inside.
    previousOverflow = document.body.style.overflow;
    document.body.setAttribute("tabindex", "-1");
    document.body.style.overflow = "hidden";
    // Block interaction with everything except the portal (which holds the
    // card) and, after measurement, the path to the highlighted field.
    // (tabIndex manipulation moved to apply())
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);

    // Close when the user clicks outside the highlighted field. The backdrop's
    // clip-path may not clip hit-testing in every browser, so the check is
    // coordinate-based and does not rely on it.
    const handler = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      if (target !== null && panel?.contains(target)) {
        return;
      }
      // External clicks are ignored: only Skip/Back/Next/Finish/Escape close
      // the tour. Clicking the highlighted field is allowed (the hole is
      // uncovered); everything else is a no-op so the user cannot lose the
      // tour by clicking around.
      const box = rect();
      if (box === null) {
        return;
      }
      const pad = 12;
      const inHole =
        event.clientX >= box.left - pad &&
        event.clientX <= box.right + pad &&
        event.clientY >= box.top - pad &&
        event.clientY <= box.bottom + pad;
      if (!inHole && target !== null && !panel?.contains(target)) {
        // Click landed on the backdrop outside the hole: swallow it.
        event.preventDefault();
        event.stopPropagation();
      }
    };
    closeHandler = handler;
    document.addEventListener("mousedown", handler, true);

    // Trap Tab: cycle between the highlighted field and the tour card buttons.
    const keyHandler = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") {
        return;
      }
      const focusable: HTMLElement[] = [];
      if (highlighted !== null) {
        focusable.push(highlighted);
      }
      if (panel !== undefined) {
        for (const btn of Array.from(panel.querySelectorAll<HTMLElement>("button:not([disabled])"))) {
          if (btn.offsetParent !== null) {
            focusable.push(btn);
          }
        }
      }
      if (focusable.length === 0) {
        return;
      }
      const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
      let nextIndex: number;
      if (event.shiftKey) {
        nextIndex = currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1;
      } else {
        nextIndex = currentIndex >= focusable.length - 1 ? 0 : currentIndex + 1;
      }
      event.preventDefault();
      focusable[nextIndex]?.focus();
    };
    keydownHandler = keyHandler;
    document.addEventListener("keydown", keyHandler as EventListener, true);
  }, 0);
  onCleanup(() => {
    syncToken += 1;
    window.removeEventListener("resize", measure);
    window.removeEventListener("scroll", measure, true);
    document.body.style.overflow = previousOverflow;
    document.body.removeAttribute("tabindex");
    for (const child of inerted) {
      const saved = child.getAttribute("data-tour-tabindex");
      if (saved !== null) {
        child.tabIndex = Number(saved);
        child.removeAttribute("data-tour-tabindex");
      } else {
        child.removeAttribute("inert");
      }
    }
    inerted = [];
    if (keydownHandler !== null) {
      document.removeEventListener("keydown", keydownHandler as EventListener, true);
      keydownHandler = null;
    }
    if (closeHandler !== null) {
      document.removeEventListener("mousedown", closeHandler, true);
      closeHandler = null;
    }
    clearHighlight();
  });
  const close = (): void => {
    clearHighlight();
    props.onClose();
  };

  /**
   * Advance only when the step's `next_condition` (metadata) holds.
   *
   * The expression is evaluated by the pure rules engine, never by
   * `eval`/`new Function`. A false condition keeps the user on the step; a
   * condition the parser rejects does the same and explains why, so a broken
   * tour is visible instead of silently walking through the form.
   */
  const next = (): void => {
    const condition = current()?.nextCondition.trim() ?? "";
    if (condition !== "" && props.canAdvance !== undefined) {
      const allowed = props.canAdvance(condition);
      if (allowed === null) {
        console.warn("Form Tour next_condition is not a valid rule:", condition);
        setWarning(t("components.form.tour.condition_invalid"));
        return;
      }
      if (!allowed) {
        setWarning(t("components.form.tour.condition_unmet"));
        return;
      }
    }
    setWarning(null);
    if (last()) {
      clearHighlight();
      props.onFinish();
      return;
    }
    setIndex((value) => value + 1);
  };

  const previous = (): void => {
    setIndex((value) => Math.max(0, value - 1));
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      previous();
    } else if (event.key === "Tab" && panel !== undefined) {
      const focusable = [
        ...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((node) => node.offsetParent !== null);
      if (focusable.length === 0) {
        return;
      }
      const first = focusable[0];
      const end = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        end?.focus();
      } else if (!event.shiftKey && document.activeElement === end) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  const cardStyle = (): Record<string, string> => {
    const box = rect();
    if (box === null) {
      return { left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(22rem, calc(100vw - 2rem))" };
    }
    const width = Math.min(360, window.innerWidth - 16);
    const height = panel?.offsetHeight || 240;
    const gap = 12;
    const clampX = (value: number): number =>
      Math.min(Math.max(8, value), Math.max(8, window.innerWidth - width - 8));
    const clampY = (value: number): number =>
      Math.min(Math.max(8, value), Math.max(8, window.innerHeight - height - 8));
    const centeredX = clampX(box.left + box.width / 2 - width / 2);
    const centeredY = clampY(box.top + box.height / 2 - height / 2);
    const position = (current()?.position ?? "bottom").trim().toLowerCase();

    if (position === "top") {
      const fits = box.top - gap - height >= 8;
      const top = fits ? box.top - gap - height : clampY(box.bottom + gap);
      return { left: `${centeredX}px`, top: `${top}px`, width: `${width}px` };
    }
    if (position === "left") {
      const fits = box.left - gap - width >= 8;
      const left = fits ? box.left - gap - width : clampX(box.right + gap);
      return { left: `${left}px`, top: `${centeredY}px`, width: `${width}px` };
    }
    if (position === "right") {
      const fits = box.right + gap + width <= window.innerWidth - 8;
      const left = fits ? box.right + gap : clampX(box.left - gap - width);
      return { left: `${left}px`, top: `${centeredY}px`, width: `${width}px` };
    }
    // Default: below the target, flipped above when the viewport is short.
    const fits = box.bottom + gap + height <= window.innerHeight - 8;
    const top = fits ? box.bottom + gap : clampY(box.top - gap - height);
    return { left: `${centeredX}px`, top: `${top}px`, width: `${width}px` };
  };

  let overlayRoot: HTMLDivElement | undefined;

  return (
    <Portal>
      <div
        ref={(element) => (overlayRoot = element)}
        class="fixed inset-0 z-[89] pointer-events-none"
        aria-hidden="true"
      >
        <div
          class="absolute inset-0 bg-foreground/40 transition-all duration-[var(--motion-base)] ease-[var(--motion-ease-out)]"
          style={{ "clip-path": clipPath() }}
        />
      </div>

      <div
        ref={(element) => (panel = element)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabindex="-1"
        class="fixed z-[100] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-2xl outline-none transition-all duration-[var(--motion-base)] ease-[var(--motion-ease-out)]"
        style={cardStyle()}
        onKeyDown={onKeyDown}
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 flex-col gap-1">
            <p class="text-xs font-medium text-muted-foreground">
              {tOr("components.form.tour.step", "Step {current} of {total}", [
                ["current", String(index() + 1)],
                ["total", String(steps().length)],
              ])}
            </p>
            <h2 id={titleId} class="min-w-0 text-base font-semibold text-foreground">
              {current()?.title ?? props.tour.title}
            </h2>
          </div>
          <Show when={!current()?.hideButtons}>
            <Button variant="ghost" size="icon-sm" aria-label={t("components.form.tour.close")} onClick={close}>
              <Icon name="x" class="size-4" />
            </Button>
          </Show>
        </div>

        <Show when={current()?.description}>
          {(description) => (
            <p class="mt-3 whitespace-pre-line text-sm leading-6 text-muted-foreground">
              {description()}
            </p>
          )}
        </Show>

        <Show when={warning()}>
          {(message) => (
            <p role="alert" class="mt-3 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-sm text-warning-foreground">
              {message()}
            </p>
          )}
        </Show>

        <Show when={!current()?.hideButtons}>
          <div class="mt-4 flex items-center justify-between gap-2">
            <div class="flex items-center gap-1" aria-hidden="true">
              <For each={steps()}>
                {(_, stepIndex) => (
                  <span
                    class={
                      stepIndex() === index()
                        ? "size-1.5 rounded-full bg-primary"
                        : "size-1.5 rounded-full bg-muted-foreground/30"
                    }
                  />
                )}
              </For>
            </div>
            <div class="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={close}>
                {t("components.form.tour.skip")}
              </Button>
              <Show when={index() > 0}>
                <Button variant="outline" size="sm" onClick={previous}>
                  {t("components.form.tour.back")}
                </Button>
              </Show>
              <Button variant="default" size="sm" onClick={next}>
                {last() ? t("components.form.tour.finish") : t("components.form.tour.next")}
              </Button>
            </div>
          </div>
        </Show>
      </div>
    </Portal>
  );
}

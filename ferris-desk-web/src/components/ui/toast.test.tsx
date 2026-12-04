// @vitest-environment jsdom
/**
 * The toast region must always offer a way out. Errors have no timer, so the
 * close button is not decoration: it is the only dismissal path a keyboard or
 * screen-reader user has.
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { pushToast } from "@/lib/effects/toast";
import { installCatalogue } from "@/lib/translate";

import { Toaster, toast } from "./toast";

/** jsdom has no Web Animations API; the SDK's presence helper reads it. */
beforeAll(() => {
  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
});

afterAll(() => {
  Reflect.deleteProperty(Element.prototype, "getAnimations");
});

beforeEach(() => {
  installCatalogue({ "common.close": "Close" }, "en");
});

afterEach(() => {
  // The error toast has no timer; drop whatever is still queued between tests.
  toast.dismiss();
  cleanup();
  installCatalogue({}, "en");
});

describe("Toaster", () => {
  it("closes an error toast from its visible close button", async () => {
    render(() => <Toaster />);
    pushToast("error", "Saving failed");

    const message = await screen.findByText("Saving failed");
    expect(message).toBeTruthy();

    const close = screen.getByRole("button", { name: "Close" });
    fireEvent.click(close);

    await waitFor(() => expect(screen.queryByText("Saving failed")).toBeNull());
  });

  it("keeps a custom cancel label but still closes the toast", async () => {
    render(() => <Toaster />);
    toast({ title: "Unsaved changes", cancel: { label: "Discard" } });

    const close = await screen.findByRole("button", { name: "Discard" });
    fireEvent.click(close);

    await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull());
  });
});

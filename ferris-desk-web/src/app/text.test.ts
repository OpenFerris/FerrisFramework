import { afterEach, describe, expect, it } from "vitest";

import { installCatalogue } from "@/lib/translate";
import { st, tOr } from "./text";

afterEach(() => installCatalogue({}, "en"));

describe("st (chrome labels)", () => {
  it("reads the catalogue, not a second English copy", () => {
    installCatalogue({ "desk.nav.search": "Buscar" }, "es");
    expect(st("desk.nav.search")).toBe("Buscar");
  });

  it("returns the key when the catalogue has not loaded it", () => {
    installCatalogue({}, "en");
    expect(st("desk.nav.search")).toBe("desk.nav.search");
  });

  it("interpolates catalogue arguments", () => {
    installCatalogue({
      "desk.notifications.label_unread": "Avisos ({count} sin leer)",
    });
    expect(
      st("desk.notifications.label_unread", [["count", "3"]]),
    ).toBe("Avisos (3 sin leer)");
  });
});

describe("tOr (optional values)", () => {
  it("uses the declared fallback only while the key is missing", () => {
    installCatalogue({}, "en");
    expect(tOr("theme.forest.label", "Forest")).toBe("Forest");

    installCatalogue({ "theme.forest.label": "Bosque" }, "es");
    expect(tOr("theme.forest.label", "Forest")).toBe("Bosque");
  });
});

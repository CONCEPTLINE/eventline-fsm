import { describe, expect, it } from "vitest";
import { QUALIFIKATIONS_GRUPPEN, istQualifikation, naechsteStufe } from "./qualifikationen";

describe("Qualifikationen", () => {
  it("hat neun Qualifikationen in drei Gruppen, mit eindeutigen Schlüsseln", () => {
    const alle = QUALIFIKATIONS_GRUPPEN.flatMap((g) => g.qualifikationen.map((q) => q.key));
    expect(QUALIFIKATIONS_GRUPPEN.map((g) => g.label)).toEqual(["Rolle", "Technik", "Fahren"]);
    expect(alle).toHaveLength(9);
    expect(new Set(alle).size).toBe(9);
    expect(alle.every((k) => k.length <= 40)).toBe(true);
  });

  it("lässt nur bekannte Schlüssel zu", () => {
    expect(istQualifikation("ton_konzert")).toBe(true);
    expect(istQualifikation("stapler")).toBe(false);
    expect(istQualifikation(null)).toBe(false);
  });

  it("klickt die Stufen im Kreis durch", () => {
    expect(naechsteStufe(0)).toBe(1);
    expect(naechsteStufe(1)).toBe(2);
    expect(naechsteStufe(2)).toBe(0);
  });
});

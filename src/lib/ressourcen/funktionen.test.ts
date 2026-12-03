import { describe, expect, it } from "vitest";
import { funktionLabel, funktionenVon, hatKoordination, istFunktion } from "./funktionen";

describe("Funktionen im Planungsbrett", () => {
  it("erkennt die Häuser mit Koordination am Namen", () => {
    expect(hatKoordination("Barakuba")).toBe(true);
    expect(hatKoordination("Theater BAU3")).toBe(true);
    expect(hatKoordination("Theater Bau 3")).toBe(true);
    expect(hatKoordination("Palazzo Liestal")).toBe(false);
    expect(hatKoordination("Trafohalle Bottmingen")).toBe(false);
  });

  it("zeigt bei Koordination eine Leitung statt zwei, Springer immer zuletzt", () => {
    expect(funktionenVon(true)).toEqual(["betriebsleitung", "personal", "springer"]);
    expect(funktionenVon(false)).toEqual(["geschaeftsleitung", "betriebsleitung", "personal", "springer"]);
  });

  it("benennt die Leitung in Koordinations-Häusern um, Personal bleibt", () => {
    expect(funktionLabel("betriebsleitung", true)).toBe("Koordination");
    expect(funktionLabel("geschaeftsleitung", true)).toBe("Koordination");
    expect(funktionLabel("personal", true)).toBe("Personal");
    expect(funktionLabel("springer", true)).toBe("Springer");
    expect(funktionLabel("springer", false)).toBe("Springer");
    expect(funktionLabel("betriebsleitung", false)).toBe("Betriebsleitung");
    expect(funktionLabel("geschaeftsleitung", false)).toBe("Geschäftsleitung");
  });

  it("lässt nur bekannte Funktionen zu", () => {
    expect(istFunktion("personal")).toBe(true);
    expect(istFunktion("springer")).toBe(true);
    expect(istFunktion("koordination")).toBe(false);
    expect(istFunktion(null)).toBe(false);
  });
});

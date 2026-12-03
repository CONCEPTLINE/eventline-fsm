import { describe, expect, it } from "vitest";
import { abschnittVon, brauchtMigration403, funktionLabel, funktionenVon, hatKoordination, istFunktion } from "./funktionen";

describe("Funktionen im Planungsbrett", () => {
  it("erkennt die Häuser mit alter Speicherung der Koordination am Namen", () => {
    expect(hatKoordination("Barakuba")).toBe(true);
    expect(hatKoordination("Theater BAU3")).toBe(true);
    expect(hatKoordination("Theater Bau 3")).toBe(true);
    expect(hatKoordination("Palazzo Liestal")).toBe(false);
    expect(hatKoordination("Trafohalle Bottmingen")).toBe(false);
  });

  it("zeigt in jedem Haus dieselben fünf Abschnitte in derselben Reihenfolge", () => {
    const titel = (alt: boolean) => funktionenVon(alt).map((f) => funktionLabel(f, alt));
    const soll = ["Büro", "Koordination", "Teamleiter vor Ort", "Personal", "Springer"];
    expect(titel(false)).toEqual(soll);
    expect(titel(true)).toEqual(soll);
  });

  it("speichert Koordination und Teamleiter je nach Haus unter anderen Werten", () => {
    expect(funktionenVon(false)).toEqual(["geschaeftsleitung", "koordination", "betriebsleitung", "personal", "springer"]);
    expect(funktionenVon(true)).toEqual(["geschaeftsleitung", "betriebsleitung", "teamleiter", "personal", "springer"]);
    expect(funktionLabel("betriebsleitung", false)).toBe("Teamleiter vor Ort");
    expect(funktionLabel("betriebsleitung", true)).toBe("Koordination");
    expect(funktionLabel("geschaeftsleitung", true)).toBe("Büro");
  });

  it("lässt keinen Eintrag ohne Abschnitt verschwinden", () => {
    for (const alt of [true, false]) {
      for (const f of ["geschaeftsleitung", "koordination", "betriebsleitung", "teamleiter", "personal", "springer"] as const) {
        expect(funktionenVon(alt)).toContain(abschnittVon(f, alt));
      }
    }
    expect(funktionLabel(abschnittVon("koordination", true), true)).toBe("Koordination");
    expect(funktionLabel(abschnittVon("teamleiter", false), false)).toBe("Teamleiter vor Ort");
    expect(abschnittVon("geschaeftsleitung", true)).toBe("geschaeftsleitung");
  });

  it("lässt nur bekannte Funktionen zu", () => {
    expect(istFunktion("personal")).toBe(true);
    expect(istFunktion("springer")).toBe(true);
    expect(istFunktion("teamleiter")).toBe(true);
    expect(istFunktion("koordination")).toBe(true);
    expect(istFunktion("leitung")).toBe(false);
    expect(istFunktion(null)).toBe(false);
    expect(brauchtMigration403("springer")).toBe(true);
    expect(brauchtMigration403("teamleiter")).toBe(true);
    expect(brauchtMigration403("koordination")).toBe(true);
    expect(brauchtMigration403("personal")).toBe(false);
    expect(brauchtMigration403("geschaeftsleitung")).toBe(false);
  });
});

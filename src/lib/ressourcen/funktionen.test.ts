import { describe, expect, it } from "vitest";
import { abschnittVon, brauchtMigration402, funktionLabel, funktionenVon, hatKoordination, hatTeamleiter, istFunktion } from "./funktionen";

describe("Funktionen im Planungsbrett", () => {
  it("erkennt die Häuser mit Koordination am Namen", () => {
    expect(hatKoordination("Barakuba")).toBe(true);
    expect(hatKoordination("Theater BAU3")).toBe(true);
    expect(hatKoordination("Theater Bau 3")).toBe(true);
    expect(hatKoordination("Palazzo Liestal")).toBe(false);
    expect(hatKoordination("Trafohalle Bottmingen")).toBe(false);
  });

  it("gibt nur Theater BAU3 zusätzlich einen Teamleiter vor Ort", () => {
    expect(hatTeamleiter("Theater BAU3")).toBe(true);
    expect(hatTeamleiter("Theater Bau 3")).toBe(true);
    expect(hatTeamleiter("Barakuba")).toBe(false);
    expect(hatTeamleiter("Palazzo Liestal")).toBe(false);
  });

  it("zeigt die Abschnitte je Art des Hauses, Springer immer zuletzt", () => {
    expect(funktionenVon(false)).toEqual(["geschaeftsleitung", "betriebsleitung", "personal", "springer"]);
    expect(funktionenVon(true)).toEqual(["betriebsleitung", "personal", "springer"]);
    expect(funktionenVon(true, true)).toEqual(["betriebsleitung", "teamleiter", "personal", "springer"]);
  });

  it("benennt die Abschnitte: Büro, Teamleiter vor Ort, Koordination", () => {
    expect(funktionLabel("geschaeftsleitung", false)).toBe("Büro");
    expect(funktionLabel("betriebsleitung", false)).toBe("Teamleiter vor Ort");
    expect(funktionLabel("betriebsleitung", true)).toBe("Koordination");
    expect(funktionLabel("geschaeftsleitung", true)).toBe("Koordination");
    expect(funktionLabel("teamleiter", true)).toBe("Teamleiter vor Ort");
    expect(funktionLabel("personal", true)).toBe("Personal");
    expect(funktionLabel("springer", true)).toBe("Springer");
    expect(funktionLabel("springer", false)).toBe("Springer");
  });

  it("lässt keinen Eintrag ohne Abschnitt verschwinden", () => {
    expect(abschnittVon("geschaeftsleitung", true)).toBe("betriebsleitung");
    expect(abschnittVon("teamleiter", true)).toBe("betriebsleitung");
    expect(abschnittVon("teamleiter", false)).toBe("betriebsleitung");
    expect(abschnittVon("teamleiter", true, true)).toBe("teamleiter");
    expect(abschnittVon("springer", true, true)).toBe("springer");
    expect(abschnittVon("geschaeftsleitung", false)).toBe("geschaeftsleitung");
  });

  it("lässt nur bekannte Funktionen zu", () => {
    expect(istFunktion("personal")).toBe(true);
    expect(istFunktion("springer")).toBe(true);
    expect(istFunktion("teamleiter")).toBe(true);
    expect(istFunktion("koordination")).toBe(false);
    expect(istFunktion(null)).toBe(false);
    expect(brauchtMigration402("springer")).toBe(true);
    expect(brauchtMigration402("teamleiter")).toBe(true);
    expect(brauchtMigration402("personal")).toBe(false);
  });
});

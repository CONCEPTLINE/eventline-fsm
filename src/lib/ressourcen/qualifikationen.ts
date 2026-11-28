// Qualifikationen der Mitarbeitenden (Ressourcen › Qualifikationen, Leo
// 28.11.2026). Die Liste lebt hier im Code; gespeichert wird je Person der
// Schlüssel mit einer Stufe (Tabelle mitarbeiter_qualifikationen, Migration
// 394). Neue Qualifikation = hier einen Eintrag ergänzen, keine Migration.
// Bewusst ohne Sicherheit und Gastro, unter «Fahren» nur das Auto (Leo).

export type Qualifikation = { key: string; label: string };
export type QualifikationsGruppe = { key: string; label: string; qualifikationen: readonly Qualifikation[] };

export const QUALIFIKATIONS_GRUPPEN: readonly QualifikationsGruppe[] = [
  {
    key: "rolle",
    label: "Rolle",
    qualifikationen: [
      { key: "betriebsleitung", label: "Betriebsleitung" },
      { key: "uebergabe", label: "Übergabe" },
    ],
  },
  {
    key: "technik",
    label: "Technik",
    qualifikationen: [
      { key: "ton_einfach", label: "Ton einfach" },
      { key: "ton_konzert", label: "Ton Konzert" },
      { key: "licht_einfach", label: "Licht einfach" },
      { key: "licht_pult", label: "Licht Pult" },
      { key: "video", label: "Video" },
      { key: "buehne_strom", label: "Bühne und Strom" },
    ],
  },
  {
    key: "fahren",
    label: "Fahren",
    qualifikationen: [{ key: "auto", label: "Auto" }],
  },
];

/** 1 = kann es mit Anleitung, 2 = kann es selbständig. */
export type Stufe = 1 | 2;
export const STUFE_LABEL: Record<Stufe, string> = { 1: "mit Anleitung", 2: "selbständig" };

const SCHLUESSEL = new Set(QUALIFIKATIONS_GRUPPEN.flatMap((g) => g.qualifikationen.map((q) => q.key)));

export function istQualifikation(x: unknown): x is string {
  return typeof x === "string" && SCHLUESSEL.has(x);
}

/** Nächste Stufe beim Durchklicken: leer → mit Anleitung → selbständig → leer. */
export function naechsteStufe(stufe: Stufe | 0): Stufe | 0 {
  return stufe === 0 ? 1 : stufe === 1 ? 2 : 0;
}

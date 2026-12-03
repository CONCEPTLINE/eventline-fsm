// Funktionen einer Einteilung an einer Location (Ressourcen › Planungsbrett).
// Werte wie in der Datenbank (standort_mitarbeiter.funktion,
// standort_planstellen.funktion, Migrationen 392 und 401–403).
//
// Jede Location hat dieselben fünf Abschnitte (Leo, 03.12.2026):
//   Büro · Koordination · Teamleiter vor Ort · Personal · Springer
//
// Gespeichert wird so:
//   Büro               = geschaeftsleitung
//   Koordination       = koordination
//   Teamleiter vor Ort = betriebsleitung
//   Personal           = personal
//   Springer           = springer (wer an dieser Location einspringen kann)
//
// Ausnahme Barakuba und Theater BAU3 (ALT_KOORDINATION): dort steht die
// Koordination seit dem 28.11.2026 als «betriebsleitung» in der Datenbank.
// Damit niemand umgeteilt werden muss, bleibt das so; der Teamleiter vor Ort
// wird in diesen beiden Häusern als «teamleiter» gespeichert. Die Anzeige
// ist in allen Häusern gleich. Aufräumen wäre eine eigene Migration
// (betriebsleitung → koordination, teamleiter → betriebsleitung für diese
// zwei Häuser), danach fällt die Ausnahme weg.

export const FUNKTIONEN = ["geschaeftsleitung", "koordination", "betriebsleitung", "teamleiter", "personal", "springer"] as const;
export type Funktion = (typeof FUNKTIONEN)[number];

export const FUNKTION_LABEL: Record<Funktion, string> = {
  geschaeftsleitung: "Büro",
  koordination: "Koordination",
  betriebsleitung: "Teamleiter vor Ort",
  teamleiter: "Teamleiter vor Ort",
  personal: "Personal",
  springer: "Springer",
};

/** Häuser, in denen die Koordination als «betriebsleitung» gespeichert ist (Namensteil, kleingeschrieben). */
export const KOORDINATION_HAEUSER = ["barakuba", "bau3", "bau 3"] as const;

/** Haus mit der alten Speicherung der Koordination (Barakuba, Theater BAU3). */
export function hatKoordination(hausName: string): boolean {
  const n = hausName.toLowerCase();
  return KOORDINATION_HAEUSER.some((m) => n.includes(m));
}

/**
 * Abschnitte eines Hauses im Planungsbrett, in Anzeige-Reihenfolge — als
 * Datenbank-Werte. `alt` = Haus mit alter Speicherung (hatKoordination).
 */
export function funktionenVon(alt: boolean): readonly Funktion[] {
  return alt
    ? ["geschaeftsleitung", "betriebsleitung", "teamleiter", "personal", "springer"]
    : ["geschaeftsleitung", "koordination", "betriebsleitung", "personal", "springer"];
}

/**
 * Abschnitt, in dem ein Eintrag erscheint. Fängt Werte auf, für die das Haus
 * keinen eigenen Abschnitt hat, damit kein Eintrag unsichtbar wird:
 * «koordination» in einem Haus mit alter Speicherung → dessen Koordination
 * («betriebsleitung»); «teamleiter» in einem üblichen Haus → dessen
 * Teamleiter («betriebsleitung»).
 */
export function abschnittVon(eintrag: Funktion, alt: boolean): Funktion {
  if (funktionenVon(alt).includes(eintrag)) return eintrag;
  return "betriebsleitung";
}

/** Bezeichnung einer Funktion, je nach Speicherung des Hauses. */
export function funktionLabel(funktion: Funktion, alt: boolean): string {
  return alt && funktion === "betriebsleitung" ? "Koordination" : FUNKTION_LABEL[funktion];
}

export function istFunktion(x: unknown): x is Funktion {
  return typeof x === "string" && (FUNKTIONEN as readonly string[]).includes(x);
}

/** Werte, die erst Migration 403 erlaubt (CHECK lehnt sie vorher ab). */
export function brauchtMigration403(x: unknown): boolean {
  return x === "springer" || x === "teamleiter" || x === "koordination";
}

/** Meldung der Serverwege, solange Migration 403 fehlt. */
export const MIGRATION_403_FEHLT =
  "Dieser Abschnitt braucht die Datenbank-Migration 403, sie ist noch nicht eingespielt";

// Funktionen einer Einteilung an einer Location (Ressourcen › Planungsbrett).
// Werte wie in der Datenbank (standort_mitarbeiter.funktion,
// standort_planstellen.funktion, Migrationen 392, 401 und 402).
//
// Anzeige (Leo, 03.12.2026) — die Werte in der Datenbank bleiben:
//   geschaeftsleitung → «Büro»
//   betriebsleitung   → «Teamleiter vor Ort»
//   personal          → «Personal»
//   springer          → «Springer»: Leute, die an dieser Location einspringen
//                       können; eigener Abschnitt unter «Personal».
//   teamleiter        → «Teamleiter vor Ort» in Häusern MIT Koordination
//                       (dort ist «betriebsleitung» schon die Koordination).
//                       Heute nur Theater BAU3.

export const FUNKTIONEN = ["geschaeftsleitung", "betriebsleitung", "teamleiter", "personal", "springer"] as const;
export type Funktion = (typeof FUNKTIONEN)[number];

export const FUNKTION_LABEL: Record<Funktion, string> = {
  geschaeftsleitung: "Büro",
  betriebsleitung: "Teamleiter vor Ort",
  teamleiter: "Teamleiter vor Ort",
  personal: "Personal",
  springer: "Springer",
};

/**
 * Häuser mit «Koordination» statt Büro und Teamleiter vor Ort (Leo,
 * 28.11.2026): dort führen wir das Haus nicht, wir koordinieren nur die
 * Einsätze. Erkannt am Namensteil (kleingeschrieben). In der Datenbank steht
 * die Koordination als «betriebsleitung»; die Anzeige macht daraus
 * «Koordination», «geschaeftsleitung» gibt es in diesen Häusern nicht.
 * Soll das je Haus einstellbar werden, braucht es ein Feld an der Location.
 */
export const KOORDINATION_HAEUSER = ["barakuba", "bau3", "bau 3"] as const;

/**
 * Koordinations-Häuser, die zusätzlich einen «Teamleiter vor Ort» haben
 * (Leo, 03.12.2026: Theater BAU3). Gespeichert als «teamleiter».
 */
export const TEAMLEITER_HAEUSER = ["bau3", "bau 3"] as const;

export function hatKoordination(hausName: string): boolean {
  const n = hausName.toLowerCase();
  return KOORDINATION_HAEUSER.some((m) => n.includes(m));
}

/** Koordinations-Haus mit eigenem Abschnitt «Teamleiter vor Ort». */
export function hatTeamleiter(hausName: string): boolean {
  const n = hausName.toLowerCase();
  return hatKoordination(hausName) && TEAMLEITER_HAEUSER.some((m) => n.includes(m));
}

/** Abschnitte eines Hauses im Planungsbrett, in Anzeige-Reihenfolge. */
export function funktionenVon(koordination: boolean, teamleiter = false): readonly Funktion[] {
  if (!koordination) return ["geschaeftsleitung", "betriebsleitung", "personal", "springer"];
  return teamleiter ? ["betriebsleitung", "teamleiter", "personal", "springer"] : ["betriebsleitung", "personal", "springer"];
}

/**
 * Abschnitt, in dem ein Eintrag erscheint. Fängt Werte auf, für die das Haus
 * keinen eigenen Abschnitt hat, damit kein Eintrag unsichtbar wird:
 * «geschaeftsleitung» in Koordinations-Häusern → Koordination;
 * «teamleiter» ohne Teamleiter-Abschnitt → «betriebsleitung».
 */
export function abschnittVon(eintrag: Funktion, koordination: boolean, teamleiter = false): Funktion {
  const abschnitte = funktionenVon(koordination, teamleiter);
  if (abschnitte.includes(eintrag)) return eintrag;
  return eintrag === "geschaeftsleitung" || eintrag === "teamleiter" ? "betriebsleitung" : "personal";
}

/** Bezeichnung einer Funktion, je nach Art des Hauses. */
export function funktionLabel(funktion: Funktion, koordination: boolean): string {
  const leitung = funktion === "geschaeftsleitung" || funktion === "betriebsleitung";
  return koordination && leitung ? "Koordination" : FUNKTION_LABEL[funktion];
}

export function istFunktion(x: unknown): x is Funktion {
  return typeof x === "string" && (FUNKTIONEN as readonly string[]).includes(x);
}

/** Werte, die erst die Migrationen 401/402 erlauben (CHECK lehnt sie vorher ab). */
export function brauchtMigration402(x: unknown): boolean {
  return x === "springer" || x === "teamleiter";
}

/** Meldung der Serverwege, solange diese Migrationen fehlen. */
export const MIGRATION_402_FEHLT =
  "Springer und der Teamleiter vor Ort bei Theater BAU3 brauchen die Datenbank-Migration 402, sie ist noch nicht eingespielt";

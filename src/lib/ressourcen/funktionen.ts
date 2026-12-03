// Funktionen einer Einteilung an einer Location (Ressourcen › Planungsbrett).
// Werte wie in der Datenbank (standort_mitarbeiter.funktion,
// standort_planstellen.funktion, Migrationen 392 und 401).
// «springer» (Leo, 03.12.2026): Leute, die an dieser Location einspringen
// können; eigener Abschnitt unter «Personal», gleich bedienbar.

export const FUNKTIONEN = ["geschaeftsleitung", "betriebsleitung", "personal", "springer"] as const;
export type Funktion = (typeof FUNKTIONEN)[number];

export const FUNKTION_LABEL: Record<Funktion, string> = {
  geschaeftsleitung: "Geschäftsleitung",
  betriebsleitung: "Betriebsleitung",
  personal: "Personal",
  springer: "Springer",
};

/**
 * Häuser mit «Koordination» statt Geschäfts- und Betriebsleitung (Leo,
 * 28.11.2026): dort führen wir das Haus nicht, wir koordinieren nur die
 * Einsätze. Erkannt am Namensteil (kleingeschrieben). In der Datenbank steht
 * die Koordination als «betriebsleitung»; die Anzeige macht daraus
 * «Koordination», «geschaeftsleitung» gibt es in diesen Häusern nicht.
 * Soll das je Haus einstellbar werden, braucht es ein Feld an der Location.
 */
export const KOORDINATION_HAEUSER = ["barakuba", "bau3", "bau 3"] as const;

export function hatKoordination(hausName: string): boolean {
  const n = hausName.toLowerCase();
  return KOORDINATION_HAEUSER.some((m) => n.includes(m));
}

/** Abschnitte eines Hauses im Planungsbrett, in Anzeige-Reihenfolge. */
export function funktionenVon(koordination: boolean): readonly Funktion[] {
  return koordination ? ["betriebsleitung", "personal", "springer"] : FUNKTIONEN;
}

/** Bezeichnung einer Funktion, je nach Art des Hauses. */
export function funktionLabel(funktion: Funktion, koordination: boolean): string {
  const leitung = funktion === "geschaeftsleitung" || funktion === "betriebsleitung";
  return koordination && leitung ? "Koordination" : FUNKTION_LABEL[funktion];
}

export function istFunktion(x: unknown): x is Funktion {
  return typeof x === "string" && (FUNKTIONEN as readonly string[]).includes(x);
}

/** Meldung der Serverwege, solange Migration 401 fehlt (CHECK lehnt «springer» ab). */
export const SPRINGER_MIGRATION_FEHLT =
  "Springer brauchen die Datenbank-Migration 401, sie ist noch nicht eingespielt";

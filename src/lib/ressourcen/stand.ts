// Stand eines Hauses im Planungsbrett — geteilt von Brett (Client) und
// PDF (Server), damit beide dieselbe Regel zeigen.

import type { Funktion } from "./funktionen";

export type Belegt = { art: "person" | "fiktiv" | "offen"; id: string; funktion: Funktion };

/**
 * Stand eines Hauses: rot = Lücke, gelb = fiktiv besetzt, beides null = besetzt.
 * Inaktive Konten (`inaktiv`) zählen nicht als Besetzung. Springer auch
 * nicht: sie springen ein, gehören aber nicht zum Stammteam — ein Haus nur
 * mit Springern soll nicht als «Besetzt» durchgehen. Eine offene
 * Springer-Stelle zählt wie jede offene Stelle.
 */
export function stand(belegt: readonly Belegt[], inaktiv?: ReadonlySet<string>): { rot: string | null; gelb: string | null } {
  const offen = belegt.filter((b) => b.art === "offen").length;
  const fiktiv = belegt.filter((b) => b.art === "fiktiv").length;
  const stamm = belegt.filter((b) => b.funktion !== "springer");
  const besetzt = stamm.filter((b) => b.art === "fiktiv" || (b.art === "person" && !inaktiv?.has(b.id))).length;
  const rot = offen > 0
    ? `${offen} offene ${offen === 1 ? "Stelle" : "Stellen"}`
    : besetzt === 0 ? "Niemand eingeteilt" : besetzt < 2 ? "Keine Stellvertretung" : null;
  return { rot, gelb: fiktiv > 0 ? `${fiktiv} fiktiv` : null };
}

/** Die sechs Häuser der ersten Skizze zuerst (Namensteil, kleingeschrieben), weitere danach nach Name. */
export const HAUS_REIHENFOLGE = ["barakuba", "bau3", "trafohalle", "querfeld", "gemeinschaftsbank", "palazzo"] as const;

export function nachHausReihenfolge(a: { name: string }, b: { name: string }): number {
  const rang = (n: string) => { const i = HAUS_REIHENFOLGE.findIndex((m) => n.toLowerCase().includes(m)); return i < 0 ? HAUS_REIHENFOLGE.length : i; };
  return rang(a.name) - rang(b.name) || a.name.localeCompare(b.name, "de-CH");
}

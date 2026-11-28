"use client";

/**
 * Ressourcen › Qualifikationen (Leo 28.11.2026, gewählte «Variante B»): je
 * Mitarbeiter:in eine Karte mit den Qualifikationen nach Gruppe (Rolle,
 * Technik, Fahren). Gefüllt = kann es selbständig, gestrichelt = kann es mit
 * Anleitung, nicht aufgeführt = kann es nicht.
 *
 * Bearbeiten (locations:edit, wie das Planungsbrett): Stift an der Karte
 * zeigt alle Qualifikationen; ein Klick wechselt leer → mit Anleitung →
 * selbständig → leer und speichert sofort
 * (POST /api/ressourcen/qualifikation).
 *
 * Daten über den RLS-Client (locations:view): profiles (aktive interne
 * Konten), mitarbeiter_qualifikationen (Migration 394). Fehlt die Tabelle
 * noch, steht ein Hinweis und Bearbeiten ist gesperrt. Die Liste der
 * Qualifikationen: src/lib/ressourcen/qualifikationen.ts.
 * Suche (Name oder Qualifikation) in localStorage (§10). Laptop-Seite.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, Pencil, Search } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { usePermissions } from "@/lib/use-permissions";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { TOAST } from "@/lib/messages";
import { PORTAL_ROLLEN_IN } from "@/lib/roles";
import { QUALIFIKATIONS_GRUPPEN, STUFE_LABEL, istQualifikation, naechsteStufe, type Stufe } from "@/lib/ressourcen/qualifikationen";

type Person = { id: string; name: string };
const RAND = "color-mix(in srgb, currentColor 14%, transparent)";
const SUCHE_SPEICHER = "ressourcen-qualifikationen-suche";

/** Chip einer Qualifikation: gefüllt = selbständig, gestrichelt = mit Anleitung, blass = nicht vorhanden (nur beim Bearbeiten). */
export function chipStil(stufe: Stufe | 0, hover: boolean): React.CSSProperties {
  if (stufe === 2) return { background: "var(--foreground)", color: "var(--background)", border: "1px solid var(--foreground)" };
  if (stufe === 1) return { background: hover ? "color-mix(in srgb, currentColor 8%, transparent)" : "transparent", border: "1px dashed currentColor" };
  return { background: hover ? "color-mix(in srgb, currentColor 8%, transparent)" : "transparent", border: `1px solid ${RAND}`, opacity: 0.6 };
}

export function RessourcenQualifikationen() {
  const [personen, setPersonen] = useState<Person[] | null>(null);
  /** profile_id → (qualifikation → stufe). */
  const [stand, setStand] = useState<Map<string, Map<string, Stufe>>>(new Map());
  /** Tabelle vorhanden und sicher geladen? Sonst kein Bearbeiten. */
  const [bereit, setBereit] = useState(false);
  const [migrationFehlt, setMigrationFehlt] = useState(false);
  const [suche, setSuche] = useState(() => {
    try { return typeof window !== "undefined" ? localStorage.getItem(SUCHE_SPEICHER) ?? "" : ""; } catch { return ""; }
  });
  const [bearbeitet, setBearbeitet] = useState<string | null>(null);
  const [speichert, setSpeichert] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const { can } = usePermissions();
  const darfAendern = can("locations:edit") && bereit;

  useEffect(() => { try { localStorage.setItem(SUCHE_SPEICHER, suche); } catch { /* privat-Modus */ } }, [suche]);

  useEffect(() => {
    let aktiv = true;
    const supabase = createClient();
    void (async () => {
      const [prof, qual] = await Promise.all([
        supabase.from("profiles").select("id, full_name").not("role", "in", PORTAL_ROLLEN_IN).eq("is_active", true).order("full_name"),
        supabase.from("mitarbeiter_qualifikationen").select("profile_id, qualifikation, stufe"),
      ]);
      if (!aktiv) return;
      const fehlt = !!qual.error && (qual.error.code === "PGRST205" || qual.error.code === "42P01");
      setMigrationFehlt(fehlt);
      if (prof.error) toast.error(`Mitarbeitende laden fehlgeschlagen: ${prof.error.message}`);
      if (qual.error && !fehlt) toast.error(`Qualifikationen laden fehlgeschlagen: ${qual.error.message}`);
      setPersonen(((prof.data ?? []) as { id: string; full_name: string | null }[]).filter((p) => p.full_name?.trim()).map((p) => ({ id: p.id, name: p.full_name!.trim() })));
      const m = new Map<string, Map<string, Stufe>>();
      for (const z of (qual.data ?? []) as { profile_id: string; qualifikation: string; stufe: number }[]) {
        if (!istQualifikation(z.qualifikation) || (z.stufe !== 1 && z.stufe !== 2)) continue;
        if (!m.has(z.profile_id)) m.set(z.profile_id, new Map());
        m.get(z.profile_id)!.set(z.qualifikation, z.stufe);
      }
      setStand(m);
      setBereit(!qual.error);
    })();
    return () => { aktiv = false; };
  }, []);

  async function umschalten(person: Person, key: string, label: string) {
    if (speichert) return;
    const bisher: Stufe | 0 = stand.get(person.id)?.get(key) ?? 0;
    const neu = naechsteStufe(bisher);
    const feld = `${person.id}:${key}`;
    setSpeichert(feld);
    try {
      const res = await fetch("/api/ressourcen/qualifikation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: person.id, qualifikation: key, stufe: neu }),
      });
      const j = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
      if (!res.ok || !j?.success) { TOAST.errorOr(j?.error, `${label} konnte nicht gespeichert werden`); return; }
      setStand((alt) => {
        const eigene = new Map(alt.get(person.id) ?? []);
        if (neu === 0) eigene.delete(key); else eigene.set(key, neu);
        return new Map(alt).set(person.id, eigene);
      });
    } catch {
      toast.error(`${label} konnte nicht gespeichert werden`);
    } finally {
      setSpeichert(null);
    }
  }

  const q = suche.trim().toLowerCase();
  const gezeigt = (personen ?? []).filter((p) => {
    if (!q) return true;
    if (p.name.toLowerCase().includes(q)) return true;
    const eigene = stand.get(p.id);
    return QUALIFIKATIONS_GRUPPEN.some((g) => g.qualifikationen.some((x) => eigene?.has(x.key) && x.label.toLowerCase().includes(q)));
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative w-72 max-w-full">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={suche} onChange={(e) => setSuche(e.target.value)} placeholder="Name oder Qualifikation, z. B. Ton" className="h-9 bg-muted/40 pl-8" aria-label="Mitarbeitende oder Qualifikation suchen" />
        </div>
        <span className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><span className="rounded-full px-2 py-0.5 text-[12px]" style={chipStil(2, false)}>Beispiel</span>kann es selbständig</span>
          <span className="inline-flex items-center gap-1.5"><span className="rounded-full px-2 py-0.5 text-[12px] text-foreground" style={chipStil(1, false)}>Beispiel</span>kann es mit Anleitung</span>
        </span>
      </div>

      {migrationFehlt && (
        <p className="rounded-lg border border-dashed px-3 py-2 text-sm">
          Qualifikationen lassen sich erfassen, sobald die Datenbank erweitert ist (Migration 394).
        </p>
      )}

      {personen === null ? (
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(16rem, 1fr))" }}>
          {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}
        </div>
      ) : personen.length === 0 ? (
        <EmptyState icon={Search} title="Keine Mitarbeitenden" description="Es gibt keine aktiven internen Konten." />
      ) : gezeigt.length === 0 ? (
        <EmptyState icon={Search} title="Niemand gefunden" description="Kein Name und keine erfasste Qualifikation passt zur Suche." />
      ) : (
        <div className="grid items-start gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(16rem, 1fr))" }}>
          {gezeigt.map((p) => {
            const eigene = stand.get(p.id) ?? new Map<string, Stufe>();
            const offen = bearbeitet === p.id && darfAendern;
            return (
              <div key={p.id} className="flex flex-col gap-2 rounded-xl bg-card p-3" style={{ border: `2px solid ${offen ? "currentColor" : RAND}` }}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[0.9375rem] font-semibold leading-tight">{p.name}</h3>
                  {darfAendern && (
                    <button
                      type="button"
                      aria-label={offen ? `Bearbeiten von ${p.name} beenden` : `Qualifikationen von ${p.name} bearbeiten`}
                      data-tooltip={offen ? "Fertig" : "Bearbeiten"}
                      aria-pressed={offen}
                      onClick={() => setBearbeitet(offen ? null : p.id)}
                      onMouseEnter={() => setHover(`stift:${p.id}`)}
                      onMouseLeave={() => setHover(null)}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                      style={{ border: `1px solid ${RAND}`, background: hover === `stift:${p.id}` || offen ? "color-mix(in srgb, currentColor 10%, transparent)" : undefined }}
                    >
                      {offen ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>
                {QUALIFIKATIONS_GRUPPEN.map((g) => {
                  const liste = offen ? g.qualifikationen : g.qualifikationen.filter((x) => eigene.has(x.key));
                  return (
                    <div key={g.key} className="grid grid-cols-[3.75rem_minmax(0,1fr)] items-start gap-2">
                      <span className="pt-1 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">{g.label}</span>
                      {liste.length === 0 ? (
                        <span className="pt-0.5 text-xs text-muted-foreground">nichts erfasst</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {liste.map((x) => {
                            const stufe: Stufe | 0 = eigene.get(x.key) ?? 0;
                            const feld = `${p.id}:${x.key}`;
                            if (!offen) {
                              return (
                                <span key={x.key} className="rounded-full px-2 py-0.5 text-[12px] font-medium" style={chipStil(stufe, false)} data-tooltip={stufe ? STUFE_LABEL[stufe] : undefined}>
                                  {x.label}
                                </span>
                              );
                            }
                            return (
                              <button
                                key={x.key}
                                type="button"
                                disabled={speichert !== null}
                                onClick={() => void umschalten(p, x.key, x.label)}
                                onMouseEnter={() => setHover(feld)}
                                onMouseLeave={() => setHover(null)}
                                aria-label={`${x.label}: ${stufe ? STUFE_LABEL[stufe] : "nicht vorhanden"}. Klicken zum Ändern`}
                                data-tooltip={stufe ? STUFE_LABEL[stufe] : "nicht vorhanden"}
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium"
                                style={chipStil(stufe, hover === feld)}
                              >
                                {speichert === feld && <Loader2 className="h-3 w-3 animate-spin" />}
                                {x.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
                {offen && <p className="text-xs text-muted-foreground">Klick wechselt: leer, mit Anleitung, selbständig.</p>}
              </div>
            );
          })}
        </div>
      )}
      {personen !== null && !can("locations:edit") && <p className="text-xs text-muted-foreground">Bearbeiten kann, wer Locations bearbeiten darf.</p>}
    </div>
  );
}

"use client";

/**
 * Ressourcen › Kooperationen (Leo 06.12.2026): jedes Haus, mit dem der Verein
 * KULTURLINE und die EVENTLINE GmbH zusammenarbeiten wollen, als Karte mit
 * Modell, Stand, Empfehlung und den abgelegten Dokumenten (Konzept,
 * Bedarfsanalyse, Audit, Vertrag). Gruppiert nach Stand: laufend, sinnvoll,
 * zurückstellen, nicht anschreiben.
 *
 * Daten über den RLS-Client (locations:view): kooperationen und
 * kooperation_dokumente (Migration 405). Dokumente öffnet
 * GET /api/ressourcen/kooperationen/datei (signierter Link, nichts
 * öffentlich). Gefüllt wird die Rubrik von Admin; hier nur Lesen.
 * Suche in localStorage (§10). Laptop-Seite.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FileText, Search } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";

type Stand = "laufend" | "sinnvoll" | "zurueckstellen" | "nicht_anschreiben";
type Kategorie = "konzept" | "bedarfsanalyse" | "audit" | "vertrag" | "sonstiges";
type Koop = {
  id: string;
  name: string;
  ort: string | null;
  modell: "standard" | "kulturfenster";
  stand: Stand;
  empfehlung: string | null;
  notiz: string | null;
  sort_order: number;
};
type Dok = { id: string; kooperation_id: string; kategorie: Kategorie; name: string };

const RAND = "color-mix(in srgb, currentColor 18%, transparent)";
const SUCHE_SPEICHER = "ressourcen-kooperationen-suche";
const GRUPPEN: { key: Stand; label: string; hinweis: string }[] = [
  { key: "laufend", label: "Laufende Zusammenarbeit", hinweis: "Gespräche laufen oder sind zugesagt, nichts unterschrieben" },
  { key: "sinnvoll", label: "Sinnvoll", hinweis: "Konzept liegt vor, Versand frühestens im Januar, einzeln" },
  { key: "zurueckstellen", label: "Zurückstellen", hinweis: "Bedarf nicht belegt, erst bei einem Signal" },
  { key: "nicht_anschreiben", label: "Nicht anschreiben", hinweis: "Absage oder ausgeschlossen" },
];
const KATEGORIEN: { key: Kategorie; label: string }[] = [
  { key: "konzept", label: "Konzept" },
  { key: "bedarfsanalyse", label: "Bedarfsanalyse" },
  { key: "audit", label: "Audit" },
  { key: "vertrag", label: "Vertrag" },
  { key: "sonstiges", label: "Sonstiges" },
];
const MODELL_LABEL: Record<Koop["modell"], string> = { standard: "Standard", kulturfenster: "Kulturfenster" };

export function RessourcenKooperationen() {
  const [koops, setKoops] = useState<Koop[] | null>(null);
  const [dokus, setDokus] = useState<Dok[]>([]);
  const [migrationFehlt, setMigrationFehlt] = useState(false);
  const [suche, setSuche] = useState(() => {
    try { return typeof window !== "undefined" ? localStorage.getItem(SUCHE_SPEICHER) ?? "" : ""; } catch { return ""; }
  });
  useEffect(() => { try { localStorage.setItem(SUCHE_SPEICHER, suche); } catch { /* privat-Modus */ } }, [suche]);

  useEffect(() => {
    let aktiv = true;
    const supabase = createClient();
    void (async () => {
      const [k, d] = await Promise.all([
        supabase.from("kooperationen").select("id, name, ort, modell, stand, empfehlung, notiz, sort_order").order("sort_order").order("name"),
        supabase.from("kooperation_dokumente").select("id, kooperation_id, kategorie, name").order("name"),
      ]);
      if (!aktiv) return;
      const fehlt = !!k.error && (k.error.code === "PGRST205" || k.error.code === "42P01");
      setMigrationFehlt(fehlt);
      if (k.error && !fehlt) toast.error(`Kooperationen laden fehlgeschlagen: ${k.error.message}`);
      setKoops(fehlt ? [] : ((k.data ?? []) as Koop[]));
      setDokus((d.data ?? []) as Dok[]);
    })();
    return () => { aktiv = false; };
  }, []);

  const q = suche.trim().toLowerCase();
  const gezeigt = (koops ?? []).filter((k) => !q || `${k.name} ${k.ort ?? ""} ${k.empfehlung ?? ""}`.toLowerCase().includes(q));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative w-72 max-w-full">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={suche} onChange={(e) => setSuche(e.target.value)} placeholder="Haus oder Ort suchen" className="h-9 bg-muted/40 pl-8" aria-label="Kooperationen suchen" />
        </div>
        <span className="text-xs text-muted-foreground">Alle Konzepte sind Entwürfe. Versand erst nach Vorstandsentscheid, einzeln und ab Januar.</span>
      </div>

      {migrationFehlt && (
        <p className="rounded-lg border border-dashed px-3 py-2 text-sm">Die Rubrik füllt sich, sobald die Datenbank erweitert ist (Migration 405).</p>
      )}

      {koops === null ? (
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(20rem, 1fr))" }}>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40 rounded-xl" />)}
        </div>
      ) : gezeigt.length === 0 ? (
        <EmptyState icon={Search} title="Keine Kooperationen" description={q ? "Kein Haus passt zur Suche." : "Noch nichts abgelegt."} />
      ) : (
        GRUPPEN.map((g) => {
          const liste = gezeigt.filter((k) => k.stand === g.key);
          if (liste.length === 0) return null;
          return (
            <section key={g.key} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h2 className="text-base font-semibold">{g.label} <span className="font-normal text-muted-foreground">({liste.length})</span></h2>
                <span className="text-xs text-muted-foreground">{g.hinweis}</span>
              </div>
              <div className="grid items-start gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(20rem, 1fr))" }}>
                {liste.map((k) => {
                  const eigene = dokus.filter((x) => x.kooperation_id === k.id);
                  return (
                    <div key={k.id} className="flex flex-col gap-2 rounded-xl bg-card p-3" style={{ border: `2px solid ${RAND}` }}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-[0.9375rem] font-semibold leading-tight">{k.name}</h3>
                          {k.ort && <span className="text-xs text-muted-foreground">{k.ort}</span>}
                        </div>
                        <span className="shrink-0 rounded-full px-2 py-0.5 text-[12px] font-medium" style={{ border: `1px solid ${RAND}` }}>{MODELL_LABEL[k.modell]}</span>
                      </div>
                      {k.empfehlung && <p className="text-sm leading-snug">{k.empfehlung}</p>}
                      {k.notiz && <p className="text-xs leading-snug text-muted-foreground">{k.notiz}</p>}
                      {KATEGORIEN.map((kat) => {
                        const doks = eigene.filter((x) => x.kategorie === kat.key);
                        if (doks.length === 0) return null;
                        return (
                          <div key={kat.key} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-2">
                            <span className="pt-0.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">{kat.label}</span>
                            <div className="flex flex-col gap-0.5">
                              {doks.map((x) => (
                                <a key={x.id} href={`/api/ressourcen/kooperationen/datei?id=${x.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm underline-offset-2 hover:underline">
                                  <FileText className="h-3.5 w-3.5 shrink-0" />
                                  <span className="min-w-0 truncate">{x.name}</span>
                                </a>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                      {eigene.length === 0 && <span className="text-xs text-muted-foreground">Noch keine Dokumente abgelegt.</span>}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}

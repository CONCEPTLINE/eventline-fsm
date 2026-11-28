"use client";

/**
 * Ressourcen › Planung: Klick auf einen Namen zeigt, was die Person kann
 * (Leo 28.11.2026). Nur lesen — erfasst wird im Reiter «Qualifikationen».
 * Geladen wird beim Öffnen über den RLS-Client (locations:view), Tabelle
 * mitarbeiter_qualifikationen (Migration 394).
 */

import { useEffect, useState } from "react";
import { GraduationCap } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Modal } from "@/components/ui/modal";
import { Skeleton } from "@/components/ui/skeleton";
import { QUALIFIKATIONS_GRUPPEN, STUFE_LABEL, istQualifikation, type Stufe } from "@/lib/ressourcen/qualifikationen";
import { chipStil } from "@/components/ressourcen/ressourcen-qualifikationen";

type Geladen = { id: string; stand: Map<string, Stufe>; fehler: string | null };

export function PersonQualifikationenModal({ person, onClose }: { person: { id: string; name: string } | null; onClose: () => void }) {
  const [geladen, setGeladen] = useState<Geladen | null>(null);
  const id = person?.id ?? null;

  useEffect(() => {
    if (!id) return;
    let aktiv = true;
    void (async () => {
      const { data, error } = await createClient().from("mitarbeiter_qualifikationen").select("qualifikation, stufe").eq("profile_id", id);
      if (!aktiv) return;
      const stand = new Map<string, Stufe>();
      for (const z of (data ?? []) as { qualifikation: string; stufe: number }[]) {
        if (istQualifikation(z.qualifikation) && (z.stufe === 1 || z.stufe === 2)) stand.set(z.qualifikation, z.stufe);
      }
      const fehlt = !!error && (error.code === "PGRST205" || error.code === "42P01");
      setGeladen({
        id,
        stand,
        fehler: !error ? null : fehlt ? "Qualifikationen sind noch nicht eingerichtet (Migration 394)." : `Qualifikationen laden fehlgeschlagen: ${error.message}`,
      });
    })();
    return () => { aktiv = false; };
  }, [id]);

  const daten = geladen && geladen.id === id ? geladen : null;
  const gruppen = QUALIFIKATIONS_GRUPPEN
    .map((g) => ({ ...g, eigene: g.qualifikationen.filter((q) => daten?.stand.has(q.key)) }))
    .filter((g) => g.eigene.length > 0);

  return (
    <Modal open={!!person} onClose={onClose} title={person?.name ?? ""} icon={<GraduationCap className="h-5 w-5" />} size="md">
      {!daten ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-2/3" />
        </div>
      ) : daten.fehler ? (
        <p className="text-sm">{daten.fehler}</p>
      ) : gruppen.length === 0 ? (
        <p className="text-sm text-muted-foreground">Noch keine Qualifikationen erfasst.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {gruppen.map((g) => (
            <div key={g.key} className="flex flex-col gap-1">
              <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">{g.label}</span>
              <div className="flex flex-wrap gap-1">
                {g.eigene.map((q) => {
                  const stufe = daten.stand.get(q.key)!;
                  return (
                    <span key={q.key} className="rounded-full px-2 py-0.5 text-[12px] font-medium" style={chipStil(stufe, false)} data-tooltip={STUFE_LABEL[stufe]}>
                      {q.label}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
          <p className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="rounded-full px-2 py-0.5 text-[12px]" style={chipStil(2, false)}>Beispiel</span>{STUFE_LABEL[2]}</span>
            <span className="inline-flex items-center gap-1.5"><span className="rounded-full px-2 py-0.5 text-[12px] text-foreground" style={chipStil(1, false)}>Beispiel</span>{STUFE_LABEL[1]}</span>
          </p>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Erfassen und ändern im Reiter «Qualifikationen».</p>
    </Modal>
  );
}

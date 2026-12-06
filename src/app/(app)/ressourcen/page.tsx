"use client";

/**
 * /ressourcen — Ressourcen der Firma (Leo 26.–28.11.2026):
 *   Planung          — Stammteam je Location: Büro, Koordination,
 *                      Teamleiter vor Ort, Personal und Springer,
 *                      fiktives Personal, offene Stellen
 *   Qualifikationen  — je Mitarbeiter:in eine Karte mit dem, was sie kann
 * Inhalte: components/ressourcen/.
 *
 * Eigener Sidebar-Eintrag «Ressourcen» (ersetzt dort «Vertrieb»). Der
 * Vertrieb selbst (Heute, Pipeline, Haus-Profil, Auswertung) bleibt
 * unverändert unter /vertrieb, ohne Menüeintrag: erreichbar über die Suche
 * (⌘K «Vertrieb») und über Links aus Kalender und Büro-Bildschirm.
 * Wer: vertrieb:view (Seite) und locations:view (Daten). Laptop-Seite.
 * Kooperationen — Häuser mit Modell, Stand und abgelegten Dokumenten
 *                      (Leo 06.12.2026, Migration 405)
 * Zustand in der URL (§10): ?tab=planung|qualifikationen|kooperationen.
 */

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { GraduationCap, Handshake, LayoutGrid } from "lucide-react";
import { TabsNav } from "@/components/ui/tabs-nav";
import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import { RessourcenAnsicht } from "@/components/ressourcen/ressourcen-ansicht";
import { RessourcenQualifikationen } from "@/components/ressourcen/ressourcen-qualifikationen";
import { RessourcenKooperationen } from "@/components/ressourcen/ressourcen-kooperationen";

type Tab = "kooperationen" | "planung" | "qualifikationen";

export default function RessourcenPage() {
  useBreadcrumbs([{ label: "Ressourcen" }]);
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => { const t = searchParams.get("tab"); return t === "qualifikationen" || t === "kooperationen" ? t : "planung"; });

  // URL nachführen (§10).
  useEffect(() => {
    const url = new URL(window.location.href);
    if (tab === "planung") url.searchParams.delete("tab"); else url.searchParams.set("tab", tab);
    window.history.replaceState({}, "", url.toString());
  }, [tab]);

  const tabs = [
    { key: "kooperationen", label: "Kooperationen", icon: <Handshake className="h-4 w-4" /> },
    { key: "planung", label: "Planung", icon: <LayoutGrid className="h-4 w-4" /> },
    { key: "qualifikationen", label: "Qualifikationen", icon: <GraduationCap className="h-4 w-4" /> },
  ];

  return (
    <div className="page-enter flex flex-col gap-3">
      <h1 className="shrink-0 text-2xl font-bold tracking-tight">Ressourcen</h1>
      <TabsNav tabs={tabs} active={tab} onChange={(k) => setTab(k as Tab)} className="shrink-0" ariaLabel="Ressourcen" />
      {tab === "kooperationen" && <RessourcenKooperationen />}
      {tab === "planung" && <RessourcenAnsicht />}
      {tab === "qualifikationen" && <RessourcenQualifikationen />}
    </div>
  );
}

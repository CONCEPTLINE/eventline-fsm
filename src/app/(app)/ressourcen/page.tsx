"use client";

/**
 * /ressourcen — Planung des Stammteams je Location (Leo 26.–28.11.2026):
 * je Haus Geschäftsleitung, Betriebsleitung und Personal, fiktives Personal
 * und offene Stellen. Inhalt: components/ressourcen/ressourcen-ansicht.tsx.
 *
 * Eigener Sidebar-Eintrag «Ressourcen» (ersetzt dort «Vertrieb»). Der
 * Vertrieb selbst (Heute, Pipeline, Haus-Profil, Auswertung) bleibt
 * unverändert unter /vertrieb, ohne Menüeintrag: erreichbar über die Suche
 * (⌘K «Vertrieb») und über Links aus Kalender und Büro-Bildschirm.
 * Wer: vertrieb:view (Seite) und locations:view (Daten). Laptop-Seite.
 */

import { useBreadcrumbs } from "@/components/shell/breadcrumbs";
import { RessourcenAnsicht } from "@/components/ressourcen/ressourcen-ansicht";

export default function RessourcenPage() {
  useBreadcrumbs([{ label: "Ressourcen" }]);
  return (
    <div className="page-enter flex flex-col gap-3">
      <h1 className="shrink-0 text-2xl font-bold tracking-tight">Ressourcen</h1>
      <RessourcenAnsicht />
    </div>
  );
}

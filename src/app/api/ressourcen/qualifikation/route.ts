// POST /api/ressourcen/qualifikation
//   { profileId, qualifikation, stufe: 0 | 1 | 2 } → { success }
//   Setzt EINE Qualifikation einer Person: 1 = mit Anleitung, 2 = selbständig,
//   0 = entfernen. Ressourcen › Qualifikationen.
//
// Wer: locations:edit (Admin immer), wie das Planungsbrett. Schreiben nach der
// Rechte-Prüfung über den Admin-Client (die Tabelle mitarbeiter_qualifikationen
// lässt direktes Schreiben nur Admins zu, Migration 394). Nur Schlüssel aus
// src/lib/ressourcen/qualifikationen.ts, nur interne Konten.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/search-escape";
import { istPortalRolle } from "@/lib/portals";
import { istQualifikation } from "@/lib/ressourcen/qualifikationen";
import { logError } from "@/lib/log";

function fehler(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission("locations:edit");
  if (auth.error) return auth.error;

  const b = (await req.json().catch(() => null)) as { profileId?: unknown; qualifikation?: unknown; stufe?: unknown } | null;
  const profileId = typeof b?.profileId === "string" ? b.profileId.toLowerCase() : "";
  const qualifikation = b?.qualifikation;
  const stufe = b?.stufe;
  if (!isUuid(profileId)) return fehler("Ungültige ID", 400);
  if (!istQualifikation(qualifikation)) return fehler("Unbekannte Qualifikation", 400);
  if (stufe !== 0 && stufe !== 1 && stufe !== 2) return fehler("Ungültige Stufe", 400);

  const admin = createAdminClient();
  try {
    if (stufe === 0) {
      const { error } = await admin.from("mitarbeiter_qualifikationen").delete().eq("profile_id", profileId).eq("qualifikation", qualifikation);
      if (error?.code === "PGRST205" || error?.code === "42P01") return fehler("Qualifikationen brauchen die Datenbank-Migration 394, sie ist noch nicht eingespielt", 409);
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    const { data: person, error: pErr } = await admin.from("profiles").select("id, role").eq("id", profileId).maybeSingle();
    if (pErr) throw pErr;
    if (!person || istPortalRolle(person.role as string | null)) return fehler("Person nicht gefunden", 404);

    const { error } = await admin
      .from("mitarbeiter_qualifikationen")
      .upsert(
        { profile_id: profileId, qualifikation, stufe, updated_at: new Date().toISOString(), geaendert_von: auth.user.id },
        { onConflict: "profile_id,qualifikation" },
      );
    if (error?.code === "PGRST205" || error?.code === "42P01") return fehler("Qualifikationen brauchen die Datenbank-Migration 394, sie ist noch nicht eingespielt", 409);
    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (e) {
    logError("api.ressourcen.qualifikation", e, { profileId, qualifikation });
    return fehler("Die Qualifikation konnte nicht gespeichert werden", 500);
  }
}

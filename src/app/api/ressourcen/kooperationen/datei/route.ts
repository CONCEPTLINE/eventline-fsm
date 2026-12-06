// GET /api/ressourcen/kooperationen/datei?id=<dokument-id> — ein abgelegtes
// Dokument der Rubrik Ressourcen › Kooperationen öffnen (Leo, 06.12.2026).
// Wer: locations:view (Admin immer), wie die Seite /ressourcen. Die Datei liegt
// im Bucket «documents»; nach der Rechteprüfung gibt es einen kurzlebigen
// signierten Link (Weiterleitung), nichts wird öffentlich.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { logError } from "@/lib/log";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const auth = await requirePermission("locations:view");
  if (auth.error) return auth.error;

  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!UUID.test(id)) return NextResponse.json({ success: false, error: "Ungültige Anfrage" }, { status: 400 });

  try {
    const admin = createAdminClient();
    const { data: dok } = await admin.from("kooperation_dokumente").select("storage_path, name").eq("id", id).maybeSingle();
    if (!dok) return NextResponse.json({ success: false, error: "Dokument nicht gefunden" }, { status: 404 });
    const { data, error } = await admin.storage.from("documents").createSignedUrl(dok.storage_path, 120, { download: false });
    if (error || !data?.signedUrl) {
      logError("api.ressourcen.kooperationen.datei", error ?? new Error("kein Link"));
      return NextResponse.json({ success: false, error: "Das Dokument konnte nicht geöffnet werden" }, { status: 500 });
    }
    return NextResponse.redirect(data.signedUrl, 302);
  } catch (e) {
    logError("api.ressourcen.kooperationen.datei", e);
    return NextResponse.json({ success: false, error: "Das Dokument konnte nicht geöffnet werden" }, { status: 500 });
  }
}

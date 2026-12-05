// GET /api/ressourcen/planung/pdf — die ganze Ressourcenplanung als PDF
// (Leo, 05.12.2026): alle aktiven Locations mit ihren fünf Abschnitten,
// danach «Wer ist wo». Aufbau: lib/ressourcen/planung-pdf.ts.
//
// Wer: locations:view (Admin immer) — dasselbe Recht wie die Daten der
// Seite /ressourcen. Laden nach der Rechteprüfung über den Admin-Client.

import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { logError } from "@/lib/log";
import { ZRH_TZ, todayLocalIso } from "@/lib/swiss-time";
import { ladePlanung } from "@/lib/ressourcen/planung-daten";
import { planungPdf } from "@/lib/ressourcen/planung-pdf";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requirePermission("locations:view");
  if (auth.error) return auth.error;

  try {
    const daten = await ladePlanung(createAdminClient());
    const standText = new Intl.DateTimeFormat("de-CH", { timeZone: ZRH_TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
    const bytes = await planungPdf({ ...daten, standText });
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="Ressourcenplanung_EVENTLINE_${todayLocalIso()}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    logError("api.ressourcen.planung.pdf", e);
    return NextResponse.json({ success: false, error: "Das PDF konnte nicht erstellt werden" }, { status: 500 });
  }
}

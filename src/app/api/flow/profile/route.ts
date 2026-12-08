// POST /api/flow/profile — interne ERP-Profile für die Verknüpfung in LINERA flow
// («Mit ERP verknüpfen»: Namen abgleichen, ein Mensch bestätigt). aud «erp-profile», Migration 406.
//
// Körper: nur der Ausweis (kompaktes JWS, Content-Type application/jose), keine weiteren Claims nötig.
// Prüfung, Einmal-Schutz (jti), Höchstzahl (Gruppe «abruf», 10/Min.), Wartung «lohn», Protokoll in
// flow_abrufe: src/lib/flow/ (wie /api/flow/stempel).
//
// Antwort 200: { profile: [{ erp_profil_id, name, geburtsdatum: "YYYY-MM-DD" | null, aktiv }] }
// Nur interne Personen (keine Partner-/Lieferanten-Zugänge), auch deaktivierte (aktiv=false =
// archiviert), sortiert nach Nachname. Keine weiteren Personendaten. Jede ID gibt es genau einmal
// und für immer (Migration 406): Personen mit Stempeln/Lohn werden nie gelöscht, nur deaktiviert.
// Fehler: 401 ausweis_ungueltig, 409 ausweis_verwendet, 413 zu_gross, 429 zu_viele (Retry-After),
// 503 nicht_eingerichtet | wartung, 500 fehler.

import { flowAbruf } from "@/lib/flow/server";
import { profileAntwort } from "@/lib/flow/daten";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return flowAbruf(
    request,
    "erp-profile",
    () => ({ ok: true, anfrage: null }),
    (admin) => profileAntwort(admin),
  );
}

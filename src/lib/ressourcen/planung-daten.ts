// Ressourcen › Planung: Daten für das PDF serverseitig laden — dieselben
// Tabellen und Filter wie die Ansicht (components/ressourcen/
// ressourcen-ansicht.tsx), nur über den Admin-Client NACH der Rechteprüfung
// in der Route (locations:view).

import type { SupabaseClient } from "@supabase/supabase-js";
import { PORTAL_ROLLEN_IN } from "@/lib/roles";
import { logError } from "@/lib/log";
import { ladeBuero, ladeFahrzeiten, type Punkt } from "./fahrt";
import { hatKoordination, istFunktion } from "./funktionen";
import { nachHausReihenfolge, type Belegt } from "./stand";
import type { PdfHaus, PdfPerson } from "./planung-pdf";

export async function ladePlanung(admin: SupabaseClient): Promise<{ haeuser: PdfHaus[]; personen: PdfPerson[]; fiktive: PdfPerson[] }> {
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString();
  const [loc, ein, prof, fik, stellen, jobs] = await Promise.all([
    admin.from("locations").select("id, name, address_zip, address_city, capacity, latitude, longitude").eq("is_active", true).is("archived_at", null),
    admin.from("standort_mitarbeiter").select("location_id, profile_id, funktion"),
    admin.from("profiles").select("id, full_name, is_active").not("role", "in", PORTAL_ROLLEN_IN),
    admin.from("planung_fiktives_personal").select("id, name"),
    admin.from("standort_planstellen").select("id, location_id, funktion, fiktiv_id"),
    // Offene Aufträge der nächsten 30 Tage, wie in der Ansicht.
    admin.from("jobs").select("location_id").eq("status", "offen").eq("is_deleted", false).not("location_id", "is", null)
      .gte("start_date", new Date().toISOString()).lt("start_date", in30),
  ]);
  for (const r of [loc, ein, prof, fik, stellen, jobs]) if (r.error) throw r.error;

  const anlaesse = new Map<string, number>();
  for (const j of (jobs.data ?? []) as { location_id: string }[]) anlaesse.set(j.location_id, (anlaesse.get(j.location_id) ?? 0) + 1);

  const belegt = new Map<string, Belegt[]>();
  const dazu = (ort: string, b: Belegt) => belegt.set(ort, [...(belegt.get(ort) ?? []), b]);
  for (const z of (ein.data ?? []) as { location_id: string; profile_id: string; funktion: string | null }[]) {
    dazu(z.location_id, { art: "person", id: z.profile_id, funktion: istFunktion(z.funktion) ? z.funktion : "personal" });
  }
  for (const z of (stellen.data ?? []) as { id: string; location_id: string; funktion: string; fiktiv_id: string | null }[]) {
    const funktion = istFunktion(z.funktion) ? z.funktion : "personal";
    dazu(z.location_id, z.fiktiv_id ? { art: "fiktiv", id: z.fiktiv_id, funktion } : { art: "offen", id: z.id, funktion });
  }

  type Ort = { id: string; name: string; address_zip: string | null; address_city: string | null; capacity: number | null; latitude: number | string | null; longitude: number | string | null };
  const orte = (loc.data ?? []) as Ort[];

  // Fahrzeit ab Büro (Zwischenspeicher in lib/ressourcen/fahrt.ts). Fällt der
  // Routendienst aus, erscheint das PDF ohne Fahrzeiten.
  let fahrten = new Map<string, { minuten: number }>();
  try {
    const buero = await ladeBuero();
    const ziele: (Punkt & { id: string })[] = [];
    for (const o of [...orte].sort((a, b) => a.id.localeCompare(b.id))) {
      const lat = Number(o.latitude), lng = Number(o.longitude);
      if (o.latitude != null && o.longitude != null && Number.isFinite(lat) && Number.isFinite(lng)) ziele.push({ id: o.id, lat, lng });
    }
    if (buero && ziele.length > 0) fahrten = await ladeFahrzeiten(buero, ziele);
  } catch (e) {
    logError("ressourcen.planung-daten.fahrt", e);
  }

  const haeuser = orte
    .sort(nachHausReihenfolge)
    .map((o) => ({
      id: o.id,
      name: o.name,
      ort: [o.address_zip, o.address_city].filter(Boolean).join(" "),
      alt: hatKoordination(o.name),
      belegt: belegt.get(o.id) ?? [],
      capacity: o.capacity,
      anlaesse: anlaesse.get(o.id) ?? 0,
      fahrtMin: fahrten.get(o.id)?.minuten ?? null,
    }));
  const personen = ((prof.data ?? []) as { id: string; full_name: string | null; is_active: boolean | null }[])
    .filter((x) => x.full_name?.trim())
    .map((x) => ({ id: x.id, name: x.full_name!.trim(), inaktiv: x.is_active !== true }));
  const fiktive = (fik.data ?? []) as PdfPerson[];
  return { haeuser, personen, fiktive };
}

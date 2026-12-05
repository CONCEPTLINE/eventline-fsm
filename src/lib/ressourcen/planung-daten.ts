// Ressourcen › Planung: Daten für das PDF serverseitig laden — dieselben
// Tabellen und Filter wie die Ansicht (components/ressourcen/
// ressourcen-ansicht.tsx), nur über den Admin-Client NACH der Rechteprüfung
// in der Route (locations:view).

import type { SupabaseClient } from "@supabase/supabase-js";
import { PORTAL_ROLLEN_IN } from "@/lib/roles";
import { hatKoordination, istFunktion } from "./funktionen";
import { nachHausReihenfolge, type Belegt } from "./stand";
import type { PdfHaus, PdfPerson } from "./planung-pdf";

export async function ladePlanung(admin: SupabaseClient): Promise<{ haeuser: PdfHaus[]; personen: PdfPerson[]; fiktive: PdfPerson[] }> {
  const [loc, ein, prof, fik, stellen] = await Promise.all([
    admin.from("locations").select("id, name, address_zip, address_city").eq("is_active", true).is("archived_at", null),
    admin.from("standort_mitarbeiter").select("location_id, profile_id, funktion"),
    admin.from("profiles").select("id, full_name, is_active").not("role", "in", PORTAL_ROLLEN_IN),
    admin.from("planung_fiktives_personal").select("id, name"),
    admin.from("standort_planstellen").select("id, location_id, funktion, fiktiv_id"),
  ]);
  for (const r of [loc, ein, prof, fik, stellen]) if (r.error) throw r.error;

  const belegt = new Map<string, Belegt[]>();
  const dazu = (ort: string, b: Belegt) => belegt.set(ort, [...(belegt.get(ort) ?? []), b]);
  for (const z of (ein.data ?? []) as { location_id: string; profile_id: string; funktion: string | null }[]) {
    dazu(z.location_id, { art: "person", id: z.profile_id, funktion: istFunktion(z.funktion) ? z.funktion : "personal" });
  }
  for (const z of (stellen.data ?? []) as { id: string; location_id: string; funktion: string; fiktiv_id: string | null }[]) {
    const funktion = istFunktion(z.funktion) ? z.funktion : "personal";
    dazu(z.location_id, z.fiktiv_id ? { art: "fiktiv", id: z.fiktiv_id, funktion } : { art: "offen", id: z.id, funktion });
  }

  const haeuser = ((loc.data ?? []) as { id: string; name: string; address_zip: string | null; address_city: string | null }[])
    .sort(nachHausReihenfolge)
    .map((o) => ({
      id: o.id,
      name: o.name,
      ort: [o.address_zip, o.address_city].filter(Boolean).join(" "),
      alt: hatKoordination(o.name),
      belegt: belegt.get(o.id) ?? [],
    }));
  const personen = ((prof.data ?? []) as { id: string; full_name: string | null; is_active: boolean | null }[])
    .filter((x) => x.full_name?.trim())
    .map((x) => ({ id: x.id, name: x.full_name!.trim(), inaktiv: x.is_active !== true }));
  const fiktive = (fik.data ?? []) as PdfPerson[];
  return { haeuser, personen, fiktive };
}

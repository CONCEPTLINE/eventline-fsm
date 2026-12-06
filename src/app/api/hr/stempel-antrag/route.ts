// Stempel ändern über die Änderungsstelle der Lohndaten (Lohn-Umbau Phase 4).
//
// POST /api/hr/stempel-antrag
//   { op: "insert"|"update"|"delete", id?, user_id?, clock_in?, clock_out?,
//     lang_begruendung?, description?, begruendung }
//   → { success, mode: "direkt"|"nachtrag"|"begruendung_noetig", meldung?, id? }
//
// Offene Monate: direkt (lohn_aenderung_direkt). Abgerechnete Monate (Sperre
// 5. des Folgemonats, Migration 214/367): NACHTRAG mit Begründung (≥ 10
// Zeichen), direkt und protokolliert (Migration 404, Mischa 06.12.2026) —
// LINERA flow zahlt den Unterschied mit dem nächsten Lohn aus. Ohne
// Begründung: 409 mode «begruendung_noetig» (Klartext in meldung/error).
//
// Wer: Lohnrecht (lohn:manage) + vertrautes Gerät. Stempel einer anderen
// Person mit Lohnrecht ändert nur ein Admin oder die Vertretung (wie der Lohn).
// Genutzt von: Stempelzeiten-Ansicht (Desktop, Dialog) und der Statusspalte
// des Monatsabschlusses.
//
// Prüft vorab (gilt auch vor Migration 368): keine Überschneidung mit einem
// anderen Stempel der Person, Stempel über 16 h nur mit lang_begruendung,
// Ende nach Beginn und nicht in der Zukunft.

import { NextResponse } from "next/server";
import { requireTrustedDevice } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/search-escape";
import { LOHN_RECHT, pruefeLohnAenderung } from "@/lib/lohn/zugriff";
import { ladeName } from "@/lib/lohn/rechte-antraege";
import { aendereLohndaten, NACHTRAG_HINWEIS, type Operation } from "@/lib/lohn/aenderungen";
import { istLangerStempel, STEMPEL_LANG_STUNDEN } from "@/lib/lohn/stempel-pruefung";
import { findeUeberlappung, stempelMeldung, ueberlappungsMeldung } from "@/lib/stempel-meldungen";
import { logError } from "@/lib/log";

interface Stempel {
  id: string;
  user_id: string | null;
  clock_in: string;
  clock_out: string | null;
  lang_begruendung: string | null;
  description: string | null;
  job_id: string | null;
  project_id: string | null;
}

function zeitpunkt(v: unknown): string | null | undefined {
  if (v === null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

const fehler = (status: number, error: string, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ success: false, error, ...extra }, { status });

export async function POST(req: Request) {
  const auth = await requireTrustedDevice(LOHN_RECHT);
  if (auth.error) return auth.error;
  if (auth.isImpersonating) return fehler(403, "In «Ansicht als» nicht möglich.");
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return fehler(400, "Body fehlt");
  const op = b.op;
  if (op !== "insert" && op !== "update" && op !== "delete") return fehler(400, "op muss insert, update oder delete sein");
  const admin = createAdminClient();

  // Bestehender Stempel (update/delete)
  let alt: Stempel | null = null;
  if (op !== "insert") {
    const id = typeof b.id === "string" && isUuid(b.id) ? b.id : null;
    if (!id) return fehler(400, "id fehlt");
    const { data, error } = await admin
      .from("time_entries")
      .select("id, user_id, clock_in, clock_out, lang_begruendung, description, job_id, project_id")
      .eq("id", id)
      .maybeSingle();
    if (error) return fehler(500, error.message);
    if (!data) return fehler(404, "Stempel nicht gefunden (inzwischen gelöscht?)");
    alt = data as Stempel;
  }
  const userId = alt?.user_id ?? (typeof b.user_id === "string" && isUuid(b.user_id) ? b.user_id : null);
  if (!userId) return fehler(400, "user_id fehlt");
  if (userId !== auth.user.id) {
    const verbot = await pruefeLohnAenderung(admin, auth.user.id, userId).catch((e: Error) => e.message);
    if (verbot) return fehler(403, verbot.replace("Den Lohn", "Stempel"));
  }

  // Werte prüfen
  const werte: Record<string, unknown> = {};
  if (op !== "delete") {
    for (const k of ["clock_in", "clock_out"] as const) {
      if (!(k in b)) continue;
      const z = zeitpunkt(b[k]);
      if (z === undefined) return fehler(400, `${k === "clock_in" ? "Beginn" : "Ende"} ungültig`);
      if (k === "clock_in" && z === null) return fehler(400, "Beginn fehlt");
      werte[k] = z;
    }
    if ("lang_begruendung" in b) werte.lang_begruendung = text(b.lang_begruendung, 500);
    if ("description" in b) werte.description = text(b.description, 500);
    if (op === "insert") {
      if (!werte.clock_in) return fehler(400, "Beginn fehlt");
      if (!werte.clock_out) return fehler(400, "Ende fehlt");
      if (!werte.description) return fehler(400, "Beschreibung fehlt (was wurde gearbeitet?)");
      werte.user_id = userId;
    } else if (Object.keys(werte).length === 0) {
      return fehler(400, "Keine Änderung angegeben");
    }
  }

  const neuVon = (werte.clock_in as string | undefined) ?? alt?.clock_in ?? null;
  const neuBis = "clock_out" in werte ? (werte.clock_out as string | null) : (alt?.clock_out ?? null);
  if (op !== "delete" && neuVon) {
    if (neuBis && Date.parse(neuBis) < Date.parse(neuVon)) return fehler(400, "Das Ende liegt vor dem Beginn.");
    if (neuBis && Date.parse(neuBis) > Date.now() + 60_000) return fehler(400, "Das Ende liegt in der Zukunft.");
    const langText = "lang_begruendung" in werte ? (werte.lang_begruendung as string | null) : (alt?.lang_begruendung ?? null);
    if (istLangerStempel(neuVon, neuBis) && !langText) {
      return fehler(400, `Der Stempel dauert über ${STEMPEL_LANG_STUNDEN} Stunden — bitte die Endzeit prüfen. Stimmt sie, braucht es eine Begründung.`, { code: "lang_begruendung_noetig" });
    }
  }

  const [akteurName, zielName] = await Promise.all([ladeName(admin, auth.user.id), ladeName(admin, userId)]);

  // Überschneidung vorab (Klartext; die Datenbank-Regel 368 hält es ohnehin)
  if (op !== "delete" && neuVon) {
    const ueb = await findeUeberlappung(admin, { userId, von: neuVon, bis: neuBis, ohneId: alt?.id ?? null });
    if (ueb) return fehler(409, ueberlappungsMeldung(ueb, { person: zielName ?? "der Person" }), { code: "ueberlappung" });
  }

  const operationen: Operation[] = [
    op === "insert"
      ? { op: "insert", tabelle: "time_entries", werte }
      : op === "update"
        ? { op: "update", tabelle: "time_entries", id: alt!.id, werte }
        : { op: "delete", tabelle: "time_entries", id: alt!.id },
  ];
  const wer = zielName ?? userId;
  const begruendung = typeof b.begruendung === "string" ? b.begruendung : null;

  try {
    const r = await aendereLohndaten(admin, { operationen, begruendung, akteurId: auth.user.id, akteurName });
    if (r.modus === "begruendung_noetig") {
      return NextResponse.json({ success: false, mode: "begruendung_noetig", code: "begruendung_noetig", meldung: r.meldung, error: r.meldung, betrifft_ab: r.betrifftAb }, { status: 409 });
    }
    if (r.modus === "nachtrag") {
      return NextResponse.json({ success: true, mode: "nachtrag", id: r.ids[0] ?? alt?.id ?? null, meldung: NACHTRAG_HINWEIS });
    }
    return NextResponse.json({ success: true, mode: "direkt", id: r.ids[0] ?? alt?.id ?? null });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    logError("hr.stempel-antrag", e, { op, userId });
    return fehler(400, stempelMeldung({ message: m }, { person: wer, sonst: m }));
  }
}

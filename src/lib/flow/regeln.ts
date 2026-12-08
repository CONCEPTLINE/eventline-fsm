// Regeln der Trust-flow-Schnittstelle je Route (rein, ohne Datenbank).
//
//   pruefeMonatsClaims     Stempel/Vergleich: jahr, monat, profile (≤ 50), Stempel-Bereich
//   pruefeAblageClaims     Ablage: erp_profil_id, art (lohnabrechnung: jahr+monat ab 12/2026 |
//                          lohnausweis: jahr ab 2026, ohne monat), fassung, sha256
//   pruefeSaetzeClaims     Personal-Sätze: saetze [{ erp_profil_id, gueltig_ab, kosten_chf_h, netto_chf_h }] (1–50)
//   pruefeAbwesenheitenClaims  Abwesenheiten (380): jahr, monat, profile (≤ 50)
//   pruefeArztzeugnisClaims    Arztzeugnis (380): time_off_id
//   abwesenheitFuerFlow, arztzeugnisPfadPasst
//   pruefeAntwortenClaims  Antworten («Fragen an dich», 381): profil_ids (1–500), fragen (Katalog)
//   lokalerMonat, monateDesStempels, zaehleUeberlappungen, nachtraeglichGeaendert
//   vergleichAusMomentaufnahme
//   pruefeAblageKoerper, dekodierePdf
//
// Vertrag: _backoffice-uebergabe/10_Schnittstelle_Stunden.md (A1), 07_Rueckfragen.md (A5).
// Unit-Tests: regeln.test.ts.

import { createHash } from "node:crypto";
import { lokalesDatum, stempelBereich, summeChf } from "@/lib/lohn/kern";
import { istIntern } from "@/lib/roles";
import { FRAGEN, istFrageSchluessel, neuesteAntworten, type Frage } from "@/lib/fragen/katalog";
import { istUuid } from "./ausweis";

/** Höchstens so viele ERP-Profil-IDs je Ausweis. */
export const PROFILE_MAX = 50;
/** Antworten: höchstens so viele ERP-Profil-IDs je Ausweis. */
export const ANTWORTEN_PROFILE_MAX = 500;
/** Antworten: höchstens so viele Fragen je Ausweis. */
export const ANTWORTEN_FRAGEN_MAX = 20;
/** Vergleich nur bis und mit diesem Lohnmonat — der letzte, den das ERP gerechnet hat (ab November 2026 rechnet Trust flow, Mischa 11.11.2026). */
export const VERGLEICH_BIS = { jahr: 2026, monat: 10 } as const;
/** Lohnabrechnungen aus Trust flow ab diesem Lohnmonat (und nur nach lohn_einstellungen.lauf_bis). */
export const BEXIO_AB = { jahr: 2026, monat: 11 } as const;
/** Grösste PDF aus Bexio (dekodiert). */
export const PDF_MAX_BYTES = 2 * 1024 * 1024;
/** Grösster Körper der Ablage-Route (Base64 der PDF + Ausweis + JSON). */
export const ABLAGE_MAX_ZEICHEN = 3_000_000;

export interface RegelFehler {
  ok: false;
  status: number;
  code: string;
  meldung: string;
  /** Zusätzliche Felder im Fehler-Körper (z. B. an_flow_at bei 410 arztzeugnis_geloescht). */
  daten?: Record<string, string>;
}
const fehler = (code: string, meldung: string, status = 400): RegelFehler => ({ ok: false, status, code, meldung });

const vor = (a: { jahr: number; monat: number }, b: { jahr: number; monat: number }) =>
  a.jahr < b.jahr || (a.jahr === b.jahr && a.monat < b.monat);

export const monatText = (jahr: number, monat: number) => `${jahr}-${String(monat).padStart(2, "0")}`;

function jahrMonat(c: Record<string, unknown>): { jahr: number; monat: number } | null {
  const { jahr, monat } = c;
  if (!Number.isInteger(jahr) || !Number.isInteger(monat)) return null;
  if ((jahr as number) < 2020 || (jahr as number) > 2100 || (monat as number) < 1 || (monat as number) > 12) return null;
  return { jahr: jahr as number, monat: monat as number };
}

/** Kennzahlen fürs Protokoll, bevor die Route die Claims streng prüft (nie Wurf).
 *  Lohnausweis: nur jahr (monat leer); Sätze: angefragt = Anzahl Einträge; Arztzeugnis: 1. */
export function protokollKennzahlen(c: Record<string, unknown>): { jahr: number | null; monat: number | null; angefragt: number | null } {
  const jm = jahrMonat(c);
  const nurJahr = !jm && c.monat === undefined && Number.isInteger(c.jahr) && (c.jahr as number) >= 2020 && (c.jahr as number) <= 2100
    ? (c.jahr as number) : null;
  const angefragt = Array.isArray(c.profile) ? c.profile.length
    : Array.isArray(c.saetze) ? c.saetze.length
    : Array.isArray(c.profil_ids) ? c.profil_ids.length
    : istUuid(c.erp_profil_id) || istUuid(c.time_off_id) ? 1 : null;
  return { jahr: jm?.jahr ?? nurJahr, monat: jm?.monat ?? null, angefragt };
}

export interface MonatsAnfrage {
  jahr: number;
  monat: number;
  /** ERP-Profil-IDs (klein geschrieben, eindeutig). */
  profile: string[];
  /** Stempel-Bereich des Kerns (lokale Tage). */
  von: string;
  bis: string;
}

/**
 * Claims für Stempel und Vergleich. `bereich`: von/bis müssen dem
 * stempelBereich() des ERP-Kerns entsprechen (gleicher Kern auf beiden Seiten —
 * weicht er ab, rechnet Trust flow mit anderen Stempeln; laut statt still).
 * `bis`: letzter erlaubter Lohnmonat (Vergleich).
 */
export function pruefeMonatsClaims(
  c: Record<string, unknown>,
  opts: { bereich: boolean; bis?: { jahr: number; monat: number } },
): { ok: true; anfrage: MonatsAnfrage } | RegelFehler {
  const jm = jahrMonat(c);
  if (!jm) return fehler("monat_ungueltig", "jahr/monat fehlen oder sind ungültig.");
  if (opts.bis && vor(opts.bis, jm)) {
    return fehler("monat_nicht_erlaubt", `Nur Lohnmonate bis ${monatText(opts.bis.jahr, opts.bis.monat)} (danach rechnet das ERP nicht mehr).`, 422);
  }
  const p = pruefeProfilListe(c);
  if (!p.ok) return p;
  const b = stempelBereich(jm.jahr, jm.monat);
  if (opts.bereich && (c.von !== b.von || c.bis !== b.bis)) {
    return fehler("bereich_abweichend", `von/bis passen nicht zum Stempel-Bereich des Kerns (${b.von} bis ${b.bis}).`);
  }
  return { ok: true, anfrage: { ...jm, profile: p.profile, von: b.von, bis: b.bis } };
}

/** Claim `profile`: 1–50 ERP-Profil-IDs (UUID), ohne Doppel; klein geschrieben, in Anfrage-Reihenfolge. */
function pruefeProfilListe(c: Record<string, unknown>): { ok: true; profile: string[] } | RegelFehler {
  if (!Array.isArray(c.profile) || c.profile.length === 0) return fehler("profile_fehlen", "profile (ERP-Profil-IDs) fehlt oder ist leer.");
  if (c.profile.length > PROFILE_MAX) return fehler("profile_zu_viele", `Höchstens ${PROFILE_MAX} Profil-IDs je Abruf.`);
  if (!c.profile.every(istUuid)) return fehler("profile_ungueltig", "profile enthält eine ungültige ID.");
  const profile = (c.profile as string[]).map((x) => x.toLowerCase());
  if (new Set(profile).size !== profile.length) return fehler("profile_doppelt", "profile enthält eine ID doppelt.");
  return { ok: true, profile };
}

/** Was abgelegt wird: Lohnabrechnung (je Lohnmonat) oder Lohnausweis (je Jahr). */
export type AblageArt = "lohnabrechnung" | "lohnausweis";
/** Lohnausweise aus Bexio ab diesem Jahr. */
export const AUSWEIS_AB_JAHR = 2026;

export interface AblageAnfrage {
  profileId: string;
  art: AblageArt;
  jahr: number;
  /** Lohnmonat; null beim Lohnausweis. */
  monat: number | null;
  /** Fassung laut Trust flow/Bexio (1 = erste Fassung der Periode). */
  fassung: number;
  sha256: string;
}

/** Claims der Ablage (A5): Lohnabrechnung (art fehlt oder «lohnabrechnung») oder Lohnausweis. */
export function pruefeAblageClaims(c: Record<string, unknown>): { ok: true; anfrage: AblageAnfrage } | RegelFehler {
  if (!istUuid(c.erp_profil_id)) return fehler("person_ungueltig", "erp_profil_id fehlt oder ist ungültig.");
  if (c.art !== undefined && c.art !== "lohnabrechnung" && c.art !== "lohnausweis") {
    return fehler("art_ungueltig", "art muss «lohnabrechnung» oder «lohnausweis» sein.");
  }
  const art: AblageArt = c.art === "lohnausweis" ? "lohnausweis" : "lohnabrechnung";
  let jahr: number;
  let monat: number | null;
  if (art === "lohnausweis") {
    if (c.monat !== undefined) return fehler("monat_nicht_erlaubt", "Lohnausweis: monat darf nicht gesetzt sein.");
    if (!Number.isInteger(c.jahr) || (c.jahr as number) < 2020 || (c.jahr as number) > 2100) {
      return fehler("jahr_ungueltig", "jahr fehlt oder ist ungültig.");
    }
    jahr = c.jahr as number;
    if (jahr < AUSWEIS_AB_JAHR) return fehler("erp_jahr", `Lohnausweise aus Bexio erst ab Jahr ${AUSWEIS_AB_JAHR}.`, 422);
    monat = null;
  } else {
    const jm = jahrMonat(c);
    if (!jm) return fehler("monat_ungueltig", "jahr/monat fehlen oder sind ungültig.");
    if (vor(jm, BEXIO_AB)) {
      return fehler("erp_monat", `Lohnabrechnungen aus Bexio erst ab Lohnmonat ${monatText(BEXIO_AB.jahr, BEXIO_AB.monat)}.`, 422);
    }
    jahr = jm.jahr;
    monat = jm.monat;
  }
  if (!Number.isInteger(c.fassung) || (c.fassung as number) < 1 || (c.fassung as number) > 99) {
    return fehler("fassung_ungueltig", "fassung (1–99) fehlt oder ist ungültig.");
  }
  if (typeof c.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(c.sha256)) {
    return fehler("sha256_ungueltig", "sha256 (64 Zeichen hex, klein) fehlt oder ist ungültig.");
  }
  return {
    ok: true,
    anfrage: { profileId: (c.erp_profil_id as string).toLowerCase(), art, jahr, monat, fassung: c.fassung as number, sha256: c.sha256 },
  };
}

export interface AntwortenAnfrage {
  /** ERP-Profil-IDs (klein geschrieben, eindeutig, in Anfrage-Reihenfolge). */
  profilIds: string[];
  /** Frage-Schlüssel aus dem Katalog (eindeutig, in Anfrage-Reihenfolge). */
  fragen: string[];
}

/**
 * Claims der Antworten-Route (POST /api/flow/antworten, aud «erp-antworten»):
 * `profil_ids` 1–500 UUIDs ohne Doppel, `fragen` 1–20 Schlüssel aus dem
 * Katalog (src/lib/fragen/katalog.ts) ohne Doppel. Unbekannte Frage = 400 —
 * laut statt still (Trust flow fragt sonst ewig nach etwas, das es nicht gibt).
 */
export function pruefeAntwortenClaims(
  c: Record<string, unknown>,
  katalog: readonly { schluessel: string }[] = FRAGEN,
): { ok: true; anfrage: AntwortenAnfrage } | RegelFehler {
  const ids = c.profil_ids;
  if (!Array.isArray(ids) || ids.length === 0) return fehler("profile_fehlen", "profil_ids (ERP-Profil-IDs) fehlt oder ist leer.");
  if (ids.length > ANTWORTEN_PROFILE_MAX) return fehler("profile_zu_viele", `Höchstens ${ANTWORTEN_PROFILE_MAX} Profil-IDs je Abruf.`);
  if (!ids.every(istUuid)) return fehler("profile_ungueltig", "profil_ids enthält eine ungültige ID.");
  const profilIds = (ids as string[]).map((x) => x.toLowerCase());
  if (new Set(profilIds).size !== profilIds.length) return fehler("profile_doppelt", "profil_ids enthält eine ID doppelt.");

  const fr = c.fragen;
  if (!Array.isArray(fr) || fr.length === 0) return fehler("fragen_fehlen", "fragen fehlt oder ist leer.");
  if (fr.length > ANTWORTEN_FRAGEN_MAX) return fehler("fragen_zu_viele", `Höchstens ${ANTWORTEN_FRAGEN_MAX} Fragen je Abruf.`);
  if (!fr.every(istFrageSchluessel)) return fehler("frage_ungueltig", "fragen enthält einen ungültigen Schlüssel.");
  const fragen = fr as string[];
  if (new Set(fragen).size !== fragen.length) return fehler("fragen_doppelt", "fragen enthält einen Schlüssel doppelt.");
  const unbekannt = fragen.find((f) => !katalog.some((k) => k.schluessel === f));
  if (unbekannt) return fehler("frage_unbekannt", `Frage «${unbekannt}» gibt es im ERP nicht.`);

  return { ok: true, anfrage: { profilIds, fragen } };
}

export interface AntwortAusgabe {
  profil_id: string;
  frage: string;
  antwort: string;
  text_version: string;
  /** ISO-UTC. */
  beantwortet_am: string;
}

/**
 * Vertrag der Antwort: je angefragter Person und Frage nur die NEUESTE gültige
 * Antwort (Option des Katalogs); fehlende fallen weg. Reihenfolge: Personen wie
 * angefragt, je Person Fragen wie angefragt. Keine Namen, keine anderen Felder.
 */
export function antwortenAusZeilen(
  anfrage: AntwortenAnfrage,
  zeilen: { profile_id: string; frage_schluessel: string; antwort: string; text_version: string; beantwortet_at: string }[],
  katalog: readonly Frage[] = FRAGEN,
): { v: 1; antworten: AntwortAusgabe[] } {
  const ids = new Set(anfrage.profilIds);
  const fr = new Set(anfrage.fragen);
  const neueste = neuesteAntworten(
    zeilen.filter((z) => ids.has(z.profile_id.toLowerCase()) && fr.has(z.frage_schluessel)),
    katalog,
  );
  const antworten: AntwortAusgabe[] = [];
  for (const id of anfrage.profilIds) {
    for (const f of anfrage.fragen) {
      const z = neueste.get(`${id}|${f}`);
      if (!z) continue;
      antworten.push({
        profil_id: id,
        frage: f,
        antwort: z.antwort,
        text_version: z.text_version,
        beantwortet_am: new Date(z.beantwortet_at).toISOString(),
      });
    }
  }
  return { v: 1, antworten };
}

// ---------------------------------------------------------------------------
// Personal-Sätze (POST /api/flow/saetze, Migration 377)
// ---------------------------------------------------------------------------

/** Höchstens so viele Sätze je Ausweis. */
export const SAETZE_MAX = 50;
/** Grösster Satz in CHF/h (numeric(8,2)). */
const SATZ_MAX = 999_999.99;

export interface Satz {
  profileId: string;
  /** YYYY-MM-DD */
  gueltigAb: string;
  /** null = kein Stundensatz (z. B. reiner Provisionslohn). */
  kostenChfH: number | null;
  nettoChfH: number | null;
}

const istDatum = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [j, m, t] = v.split("-").map(Number);
  const d = new Date(Date.UTC(j, m - 1, t));
  return j >= 2020 && j <= 2100 && d.getUTCFullYear() === j && d.getUTCMonth() === m - 1 && d.getUTCDate() === t;
};

/** Zahl ≥ 0 mit höchstens 2 Nachkommastellen (als JSON-Zahl). */
const istSatz = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= SATZ_MAX && Math.abs(Math.round(v * 100) - v * 100) < 1e-6;

/** Satz oder ausdrücklich null (Feld muss vorhanden sein). */
const istSatzOderNull = (v: unknown): v is number | null => v === null || istSatz(v);

/** Claim `saetze`: 1–50 Einträge, je Person und Datum höchstens einmal. */
export function pruefeSaetzeClaims(c: Record<string, unknown>): { ok: true; anfrage: Satz[] } | RegelFehler {
  if (!Array.isArray(c.saetze) || c.saetze.length === 0) return fehler("saetze_fehlen", "saetze fehlt oder ist leer.");
  if (c.saetze.length > SAETZE_MAX) return fehler("saetze_zu_viele", `Höchstens ${SAETZE_MAX} Sätze je Aufruf.`);
  const out: Satz[] = [];
  const gesehen = new Set<string>();
  for (let i = 0; i < c.saetze.length; i++) {
    const e: unknown = c.saetze[i];
    const o = e && typeof e === "object" && !Array.isArray(e) ? (e as Record<string, unknown>) : null;
    const nr = `saetze[${i}]`;
    if (!o) return fehler("satz_ungueltig", `${nr} ist kein Objekt.`);
    if (!istUuid(o.erp_profil_id)) return fehler("person_ungueltig", `${nr}.erp_profil_id fehlt oder ist ungültig.`);
    if (!istDatum(o.gueltig_ab)) return fehler("datum_ungueltig", `${nr}.gueltig_ab (YYYY-MM-DD) fehlt oder ist ungültig.`);
    if (!istSatzOderNull(o.kosten_chf_h)) return fehler("satz_ungueltig", `${nr}.kosten_chf_h: Zahl ≥ 0 mit höchstens 2 Nachkommastellen oder null.`);
    if (!istSatzOderNull(o.netto_chf_h)) return fehler("satz_ungueltig", `${nr}.netto_chf_h: Zahl ≥ 0 mit höchstens 2 Nachkommastellen oder null.`);
    const profileId = (o.erp_profil_id as string).toLowerCase();
    const k = `${profileId}|${o.gueltig_ab}`;
    if (gesehen.has(k)) return fehler("satz_doppelt", `${nr}: Person und gueltig_ab kommen doppelt vor.`);
    gesehen.add(k);
    out.push({ profileId, gueltigAb: o.gueltig_ab, kostenChfH: o.kosten_chf_h, nettoChfH: o.netto_chf_h });
  }
  return { ok: true, anfrage: out };
}

// ---------------------------------------------------------------------------
// Abwesenheiten und Arztzeugnis (POST /api/flow/abwesenheiten, /api/flow/arztzeugnis; Migration 380)
// ---------------------------------------------------------------------------

/** Grösstes Arztzeugnis (wie Bucket «arztzeugnisse», Migration 378). */
export const ARZTZEUGNIS_MAX_BYTES = 10 * 1024 * 1024;
/** So lange gilt der signierte Link auf das Arztzeugnis (/arztzeugnis). */
export const ARZTZEUGNIS_LINK_S = 60;

export interface AbwesenheitenAnfrage {
  jahr: number;
  monat: number;
  /** ERP-Profil-IDs (klein geschrieben, eindeutig). */
  profile: string[];
  /** Erster und letzter Kalendertag des Monats (Ortszeit Zürich, YYYY-MM-DD). */
  von: string;
  bis: string;
}

/** Claims für /abwesenheiten: jahr, monat, profile (1–50) — wie /stempel, ohne Stempel-Bereich. */
export function pruefeAbwesenheitenClaims(c: Record<string, unknown>): { ok: true; anfrage: AbwesenheitenAnfrage } | RegelFehler {
  const jm = jahrMonat(c);
  if (!jm) return fehler("monat_ungueltig", "jahr/monat fehlen oder sind ungültig.");
  const p = pruefeProfilListe(c);
  if (!p.ok) return p;
  const letzter = new Date(Date.UTC(jm.jahr, jm.monat, 0)).getUTCDate();
  const m = monatText(jm.jahr, jm.monat);
  return { ok: true, anfrage: { ...jm, profile: p.profile, von: `${m}-01`, bis: `${m}-${String(letzter).padStart(2, "0")}` } };
}

/** Claim `time_off_id` für /arztzeugnis. */
export function pruefeArztzeugnisClaims(c: Record<string, unknown>): { ok: true; anfrage: { timeOffId: string } } | RegelFehler {
  if (!istUuid(c.time_off_id)) return fehler("abwesenheit_ungueltig", "time_off_id fehlt oder ist ungültig.");
  return { ok: true, anfrage: { timeOffId: (c.time_off_id as string).toLowerCase() } };
}

/**
 * Liegt das Arztzeugnis dort, wo /api/krank/[id]/arztzeugnis es ablegt
 * (<user_id>/<time_off_id>/<datei>)? Schutz gegen einen Pfad, der auf das
 * Zeugnis einer anderen Person zeigt.
 */
export function arztzeugnisPfadPasst(pfad: string, userId: string, timeOffId: string): boolean {
  const teile = pfad.split("/");
  return teile.length === 3 && teile[0].toLowerCase() === userId.toLowerCase()
    && teile[1].toLowerCase() === timeOffId.toLowerCase() && teile[2].length > 0 && teile[2] !== "." && teile[2] !== "..";
}

export interface AbwesenheitZeile {
  id: string;
  user_id: string;
  type: string;
  status: string;
  start_date: string;
  end_date: string;
  ende_offen: boolean | null;
  created_at: string;
  approved_at: string | null;
  arztzeugnis_pfad: string | null;
  arztzeugnis_hochgeladen_at: string | null;
  arztzeugnis_an_flow_at: string | null;
}

export interface ArztzeugnisDaten {
  dateiname: string;
  mime: string;
  groesse: number;
  sha256: string;
}

export interface AbwesenheitFuerFlow {
  id: string;
  typ: string;
  status: string;
  von: string;
  bis: string;
  ende_offen: boolean;
  gemeldet_at: string;
  entschieden_at: string | null;
  arztzeugnis: null | {
    id: string; hochgeladen_at: string | null; dateiname: string; mime: string; groesse: number; sha256: string;
    /** Erste Übergabe dieser Datei an Trust flow (null = noch nicht abgeholt). */
    an_flow_at: string | null;
    /** ERP-Kopie 30 Tage nach der Übergabe gelöscht — /arztzeugnis antwortet dann 410 arztzeugnis_geloescht. */
    geloescht: boolean;
  };
}

/** Eine Abwesenheit für Trust flow — ohne Notizen, ohne Entscheid-Text, ohne Namen.
 *  Zeugnis: Datei im ERP, oder an Trust flow übergeben und hier gelöscht (pfad null,
 *  an_flow_at gesetzt) — dann nur noch die Angaben als Beleg, geloescht: true. */
export function abwesenheitFuerFlow(z: AbwesenheitZeile, zeugnis: ArztzeugnisDaten | null): AbwesenheitFuerFlow {
  const geloescht = !z.arztzeugnis_pfad && !!z.arztzeugnis_hochgeladen_at && !!z.arztzeugnis_an_flow_at;
  return {
    id: z.id,
    typ: z.type,
    status: z.status,
    von: z.start_date,
    bis: z.end_date,
    ende_offen: z.ende_offen === true,
    gemeldet_at: z.created_at,
    entschieden_at: z.approved_at,
    arztzeugnis: (z.arztzeugnis_pfad || geloescht) && zeugnis
      ? { id: z.id, hochgeladen_at: z.arztzeugnis_hochgeladen_at, ...zeugnis, an_flow_at: z.arztzeugnis_an_flow_at, geloescht }
      : null,
  };
}

/** MIME-Typ aus der Dateiendung (für Zeugnisse vor Migration 380 ohne gespeicherte Angabe). */
export function mimeAusEndung(pfad: string): string {
  const e = (pfad.split(".").pop() ?? "").toLowerCase();
  const je: Record<string, string> = {
    pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif",
  };
  return je[e] ?? "application/octet-stream";
}

// ---------------------------------------------------------------------------
// Personen
// ---------------------------------------------------------------------------

/**
 * Aus den signierten Profil-IDs die internen ERP-Profile (kein Partner-/
 * Lieferanten-Zugang), in Anfrage-Reihenfolge — unabhängig von Anstellung und
 * «aktiv» (Entscheid Backoffice 30.10.: Trust flow bestimmt die Personen selbst,
 * Ausgetretene mit Stempeln im Bereich müssen kommen). Unbekannte IDs fallen weg.
 */
export function interneProfile(ids: string[], profile: { id: string; role: string | null }[]): string[] {
  const intern = new Set(profile.filter((p) => istIntern(p.role)).map((p) => p.id.toLowerCase()));
  return ids.filter((id) => intern.has(id.toLowerCase()));
}

// ---------------------------------------------------------------------------
// Stempel
// ---------------------------------------------------------------------------

/** «2026-09» — Lohnmonat eines Zeitpunkts (Ortszeit Zürich). */
export function lokalerMonat(iso: string): string {
  return lokalesDatum(new Date(iso).getTime()).slice(0, 7);
}

/**
 * Lohnmonate, die ein Stempel [Beginn, Ende) berührt (Ortszeit Zürich). Offen
 * (ohne Ende) = nur der Monat des Beginns.
 */
export function monateDesStempels(start: string, ende: string | null): string[] {
  const von = lokalerMonat(start);
  if (!ende) return [von];
  const bisMs = new Date(ende).getTime() - 1;
  if (bisMs < new Date(start).getTime()) return [von];
  const bis = lokalesDatum(bisMs).slice(0, 7);
  const out: string[] = [];
  let [j, m] = von.split("-").map(Number);
  for (let i = 0; i < 24; i++) {
    const k = monatText(j, m);
    out.push(k);
    if (k >= bis) break;
    m++;
    if (m > 12) { m = 1; j++; }
  }
  return out;
}

export interface StempelFuerPruefung {
  start: string;
  ende: string | null;
  /** Überlappung vor Regel 368, bekannt und markiert (time_entries.ueberlappung_altfall). */
  altfall: boolean;
}

/**
 * Stempel der Person, die den Lohnmonat berühren und sich mit einem anderen
 * Stempel derselben Person überschneiden ([Beginn, Ende), offen = bis
 * unendlich). Paare aus zwei markierten Altfällen zählen nicht (bekannt, der
 * Kern zählt die Zeit einmal) — gleiche Regel wie die Datenbank (368).
 */
export function zaehleUeberlappungen(stempel: StempelFuerPruefung[], monat: string): number {
  const iv = stempel.map((s) => ({
    s,
    a: new Date(s.start).getTime(),
    b: s.ende ? new Date(s.ende).getTime() : Number.POSITIVE_INFINITY,
  }));
  let n = 0;
  for (let i = 0; i < iv.length; i++) {
    if (!monateDesStempels(iv[i].s.start, iv[i].s.ende).includes(monat)) continue;
    const ueberlappt = iv.some((o, k) => k !== i && !(iv[i].s.altfall && o.s.altfall) && iv[i].a < o.b && o.a < iv[i].b);
    if (ueberlappt) n++;
  }
  return n;
}

export interface StempelAenderung {
  profileId: string;
  occurredAt: string;
  alt: { clock_in?: unknown; clock_out?: unknown } | null;
  neu: { clock_in?: unknown; clock_out?: unknown } | null;
}

/**
 * Stempel-Änderungen nach der Monatssperre (Antrag/Notweg, lohn_aenderungen)
 * → betroffene Lohnmonate je Person, die im Bereich [vonMonat, bisMonat]
 * liegen (der Stempel-Bereich des abgefragten Monats: genau diese Stempel
 * gehen in seine Rechnung ein). Je Person/Monat der letzte Zeitpunkt.
 */
export function nachtraeglichGeaendert(
  aenderungen: StempelAenderung[],
  vonMonat: string,
  bisMonat: string,
): { erp_profil_id: string; monat: string; geaendert_at: string }[] {
  const je = new Map<string, { erp_profil_id: string; monat: string; geaendert_at: string }>();
  for (const a of aenderungen) {
    const monate = new Set<string>();
    for (const s of [a.alt, a.neu]) {
      if (!s || typeof s.clock_in !== "string") continue;
      const ende = typeof s.clock_out === "string" ? s.clock_out : null;
      for (const m of monateDesStempels(s.clock_in, ende)) monate.add(m);
    }
    const zeit = new Date(a.occurredAt).toISOString();
    for (const m of monate) {
      if (m < vonMonat || m > bisMonat) continue;
      const k = `${a.profileId}|${m}`;
      const bisher = je.get(k);
      if (!bisher || bisher.geaendert_at < zeit) je.set(k, { erp_profil_id: a.profileId, monat: m, geaendert_at: zeit });
    }
  }
  return [...je.values()].sort((x, y) => x.erp_profil_id.localeCompare(y.erp_profil_id) || x.monat.localeCompare(y.monat));
}

// ---------------------------------------------------------------------------
// Vergleich (Parallelmonat)
// ---------------------------------------------------------------------------

export interface MomentaufnahmeRoh {
  profile_id: string;
  fassung: number;
  art: string;
  kern_version: string | null;
  pruefsumme: string;
  auszahlungsdatum: string;
  brutto: unknown;
  ahv_lohn: unknown;
  alv_lohn: unknown;
  uvg_lohn: unknown;
  uvg_art: string;
  positionen: unknown;
  nbu: unknown;
  bisher: unknown;
  /** ergebnis->abzuege (Kern: je Art eine Zeile, Rückerstattungen als eigene Zeilen mit negativem Betrag). */
  abzuege?: unknown;
  /** ergebnis->spesen (fehlt in Fassungen vor Phase 4 und im Altbestand). */
  spesen?: unknown;
  /** Spalte netto (Netto vor Spesen). */
  netto?: unknown;
}

/** Arbeitnehmer-Abzüge je Art (CHF, Rückerstattungen eingerechnet); null = nicht im ERP-Ergebnis. */
export interface VergleichsAbzuege {
  ahv_an: number | null;
  alv_an: number | null;
  nbu_an: number | null;
  ktg_an: number | null;
  bvg_an: number | null;
  qst: number | null;
}

export interface VergleichsWerte {
  fassung: number;
  art: string;
  kern_version: string | null;
  pruefsumme: string;
  auszahlungsdatum: string;
  brutto: number;
  positionen: { lohnart: string; minuten: number | null; betrag: number }[];
  ahv_lohn: number;
  alv_lohn: number;
  uvg_lohn: number;
  uvg_art: string;
  nbu: { versichert: boolean; massgebend: number | null } | null;
  bisher: { ahv_lohn: number; alv_lohn: number; uvg_lohn: number } | null;
  abzuege: VergleichsAbzuege;
  /** Spesen (nicht im Brutto, nach dem Netto ausbezahlt); null = nicht im ERP-Ergebnis. */
  spesen: number | null;
  /** Netto (Brutto − Abzüge, ohne Spesen); null = nicht im ERP-Ergebnis. */
  netto: number | null;
}

const zahl = (v: unknown): number => Number(v);

/** CHF mit 2 Nachkommastellen; fehlt der Wert oder ist er keine Zahl: null (nie raten). */
function chfOderNull(v: unknown): number | null {
  if (v == null || (typeof v !== "number" && typeof v !== "string") || (typeof v === "string" && v.trim() === "")) return null;
  const n = Number(v);
  return Number.isFinite(n) ? summeChf([n]) : null;
}

/** Summe der Abzugszeilen einer Art (inkl. Rückerstattungen); keine Zeile oder ein ungültiger Betrag: null. */
function abzugJeArt(abzuege: unknown, art: string): number | null {
  if (!Array.isArray(abzuege)) return null;
  const zeilen = abzuege.filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && (a as Record<string, unknown>).art === art);
  if (zeilen.length === 0) return null;
  const betraege = zeilen.map((z) => chfOderNull(z.betrag));
  return betraege.every((b): b is number => b != null) ? summeChf(betraege) : null;
}

/** ERP-Momentaufnahme → Vergleichswerte (ohne Namen, ohne Bezeichnungen, ohne IDs). */
export function vergleichAusMomentaufnahme(r: MomentaufnahmeRoh): VergleichsWerte {
  const pos = Array.isArray(r.positionen) ? (r.positionen as Record<string, unknown>[]) : [];
  const nbu = r.nbu && typeof r.nbu === "object" ? (r.nbu as Record<string, unknown>) : null;
  const bisher = r.bisher && typeof r.bisher === "object" ? (r.bisher as Record<string, unknown>) : null;
  return {
    fassung: r.fassung,
    art: r.art,
    kern_version: r.kern_version,
    pruefsumme: r.pruefsumme,
    auszahlungsdatum: r.auszahlungsdatum,
    brutto: zahl(r.brutto),
    positionen: pos.map((p) => ({
      lohnart: String(p.lohnart ?? p.art ?? ""),
      minuten: p.minuten == null ? null : zahl(p.minuten),
      betrag: zahl(p.betrag),
    })),
    ahv_lohn: zahl(r.ahv_lohn),
    alv_lohn: zahl(r.alv_lohn),
    uvg_lohn: zahl(r.uvg_lohn),
    uvg_art: r.uvg_art,
    nbu: nbu ? { versichert: nbu.versichert === true, massgebend: nbu.massgebend == null ? null : zahl(nbu.massgebend) } : null,
    bisher: bisher ? { ahv_lohn: zahl(bisher.ahvLohn), alv_lohn: zahl(bisher.alvLohn), uvg_lohn: zahl(bisher.uvgLohn) } : null,
    abzuege: {
      ahv_an: abzugJeArt(r.abzuege, "ahv_iv_eo"),
      alv_an: abzugJeArt(r.abzuege, "alv"),
      nbu_an: abzugJeArt(r.abzuege, "nbu"),
      ktg_an: abzugJeArt(r.abzuege, "ktg"),
      bvg_an: abzugJeArt(r.abzuege, "bvg"),
      qst: abzugJeArt(r.abzuege, "quellensteuer"),
    },
    spesen: chfOderNull(r.spesen),
    netto: chfOderNull(r.netto),
  };
}

// ---------------------------------------------------------------------------
// Lohnabrechnung (A5): Körper und PDF
// ---------------------------------------------------------------------------

/** Körper `{ "ausweis": "<JWS>", "pdf_base64": "<Base64>" }`. */
export function pruefeAblageKoerper(text: string): { ok: true; ausweis: string; pdfBase64: string } | RegelFehler {
  if (text.length > ABLAGE_MAX_ZEICHEN) return fehler("zu_gross", "Körper zu gross (PDF höchstens 2 MB).", 413);
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return fehler("koerper_ungueltig", "Körper ist kein JSON { ausweis, pdf_base64 }.");
  }
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.ausweis !== "string" || typeof o.pdf_base64 !== "string") {
    return fehler("koerper_ungueltig", "Körper ist kein JSON { ausweis, pdf_base64 }.");
  }
  return { ok: true, ausweis: o.ausweis.trim(), pdfBase64: o.pdf_base64 };
}

export const sha256Hex = (daten: Uint8Array | string) => createHash("sha256").update(daten).digest("hex");

/** Base64 streng dekodieren, Grösse, PDF-Kennung und Prüfsumme (aus dem signierten Ausweis) prüfen. */
export function dekodierePdf(b64: string, sha256: string): { ok: true; pdf: Uint8Array } | RegelFehler {
  const roh = b64.replace(/\s+/g, "");
  if (roh.length === 0 || roh.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(roh)) {
    return fehler("pdf_ungueltig", "pdf_base64 ist kein gültiges Base64.");
  }
  if ((roh.length / 4) * 3 > PDF_MAX_BYTES + 2) return fehler("zu_gross", "PDF grösser als 2 MB.", 413);
  const pdf = new Uint8Array(Buffer.from(roh, "base64"));
  if (pdf.byteLength === 0 || pdf.byteLength > PDF_MAX_BYTES) return fehler("zu_gross", "PDF grösser als 2 MB.", 413);
  if (Buffer.from(pdf.subarray(0, 5)).toString("latin1") !== "%PDF-") return fehler("pdf_ungueltig", "Datei ist keine PDF.");
  if (sha256Hex(pdf) !== sha256) return fehler("sha256_abweichend", "Prüfsumme der PDF passt nicht zum Ausweis.", 422);
  return { ok: true, pdf };
}

// ---------------------------------------------------------------------------
// Profile (POST /api/flow/profile, aud «erp-profile», Migration 406)
// ---------------------------------------------------------------------------

export interface ProfilAusgabe {
  erp_profil_id: string;
  /** Voller Name wie im ERP (das ERP kennt Vor- und Nachname nicht getrennt). */
  name: string;
  /** «YYYY-MM-DD» oder null, wenn im ERP nicht erfasst. */
  geburtsdatum: string | null;
  /** false = deaktiviert (archiviert); die ID bleibt für immer dieselbe. */
  aktiv: boolean;
}

/** Nachname zum Sortieren: letztes Wort des Namens. */
const sortierName = (name: string): string => {
  const teile = name.trim().split(/\s+/);
  return `${teile[teile.length - 1] ?? ""} ${name}`.toLocaleLowerCase("de-CH");
};

/**
 * Vertrag der Profil-Liste für die Verknüpfung in LINERA flow: nur interne
 * Personen (keine Partner-/Lieferanten-Zugänge), auch deaktivierte; sortiert
 * nach Nachname (letztes Wort), dann ganzer Name, dann ID. Keine weiteren Daten.
 */
export function profileAusZeilen(
  zeilen: { id: string; full_name: string | null; role: string | null; is_active: boolean | null; birthdate: string | null }[],
): { profile: ProfilAusgabe[] } {
  const profile = zeilen
    .filter((z) => istIntern(z.role) && (z.full_name ?? "").trim() !== "")
    .map((z) => ({
      erp_profil_id: z.id.toLowerCase(),
      name: (z.full_name as string).trim(),
      geburtsdatum: z.birthdate && /^\d{4}-\d{2}-\d{2}/.test(z.birthdate) ? z.birthdate.slice(0, 10) : null,
      aktiv: z.is_active === true,
    }))
    .sort((a, b) => sortierName(a.name).localeCompare(sortierName(b.name), "de-CH") || a.erp_profil_id.localeCompare(b.erp_profil_id));
  return { profile };
}

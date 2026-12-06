/**
 * NotificationService — zentrale Eintritts-Schicht fuer alle In-App-
 * Benachrichtigungen.
 *
 * Statt dass jeder API-Endpoint sein eigenes
 *   supabase.from("notifications").insert({ title, message, link, type, ... })
 * baut, ruft er hier eine typisierte Funktion:
 *   await notifyTicketNew(admin, { ticketNumber, title, ticketType, byUser })
 *
 * Vorteile:
 *  - Konsistente Titles/Messages/Links app-weit
 *  - Neuer Empfaengerkreis oder neues Format an einer Stelle
 *  - Zukuenftig: Channel-Filter (In-App/Mail/Push) basierend auf
 *    user_notification_settings, ohne Endpoint-Refactor
 *  - Smart-Defaults wie Buendelung/Throttling zentralisieren leicht
 *
 * KONVENTIONEN
 *  - Receiver: Array von Profile-IDs. Empty-Array = no-op (kein Crash).
 *  - Service-Funktionen bauen Title/Message/Link selbst — Caller liefert
 *    nur den semantischen Kontext (z.B. ticketNumber + title).
 *  - Result ist immer void. Fehler werden geloggt aber NICHT geworfen
 *    (Notification-Failure soll nie eine Business-Aktion blockieren).
 *
 * USAGE (api-side mit admin client):
 *   import { createAdminClient } from "@/lib/supabase/admin";
 *   import { notifyTicketNew } from "@/lib/notification-service";
 *
 *   await notifyTicketNew(createAdminClient(), {
 *     recipients: adminIds,
 *     ticketNumber: 42,
 *     ticketTitle: "Drucker streikt",
 *     ticketType: "it",
 *     byName: "Mathis",
 *   });
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import webpush from "web-push";
import { logError } from "@/lib/log";
import type { NotificationType } from "@/types";
import { sendMailBatch, isMailConfigured, escapeHtml, mailLinkHref, mailRahmen } from "@/lib/mail";
import { kanalAktiv } from "@/lib/notification-meta";
import { ARZTZEUGNIS_AB_TAG } from "@/lib/krank";

/** Portal-/App-Link fuer Mails (nur http/https, escaped) — null = Knopf entfaellt. */
function mailLink(pfad: string): string | null {
  return mailLinkHref(`${process.env.NEXT_PUBLIC_APP_URL ?? "https://eventline-basel.com"}${pfad}`);
}

// VAPID-Setup: einmal beim Modul-Load. Wenn die Keys fehlen, wird Push
// stillschweigend deaktiviert (In-App-Notifs bleiben aktiv).
const VAPID_PUBLIC = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY ?? "";
const VAPID_SUBJECT = process.env.VAPID_SUBJECT ?? "mailto:admin@eventline-basel.com";
const PUSH_ENABLED = VAPID_PUBLIC.length > 0 && VAPID_PRIVATE.length > 0;
if (PUSH_ENABLED) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
}

interface NotificationRow {
  user_id: string;
  type: NotificationType;
  title: string;
  message: string | null;
  link: string | null;
  resource_type: string | null;
  resource_id: string | null;
}

// Fenster fuer Buendelung: kommt eine neue Notif fuer (user, type) und
// existiert ein ungelesener Eintrag dieser Kombination der vor max
// BUNDLE_WINDOW_MIN gepostet wurde -> stattdessen bundle_count hochziehen
// (statt neuer INSERT). Verhindert dass z.B. 5 Auftrags-Zuweisungen
// morgens als 5 separate Eintraege landen.
const BUNDLE_WINDOW_MIN = 5;

/** Low-level Insert mit Buendelung: pro Row erst pruefen ob ein
 *  ungelesener Eintrag derselben (user_id, type) innerhalb des Fensters
 *  existiert -> UPDATE bundle_count statt INSERT. Best-effort.
 *  `nieBuendeln`: jede Row als eigener Eintrag (z. B. Monatsende-Erinnerung,
 *  deren Zeile zugleich der Versand-Nachweis des Tages ist).
 *  Liefert false, wenn ein Insert fehlschlug (geloggt). */
async function insertMany(client: SupabaseClient, rows: NotificationRow[], nieBuendeln = false): Promise<boolean> {
  if (rows.length === 0) return true;
  // type='system' wird NICHT gebuendelt — jede Mitteilung/Erinnerung hat
  // unique Title+Message, "5x Mitteilung: <einer von fuenf>" verschluckt
  // die anderen vier. Event-Typen (ticket_new, todo_assigned, ...) buendeln
  // weiter, weil dort die Titel-Vorlage identisch ist.
  const bundlableRows = nieBuendeln ? [] : rows.filter((r) => r.type !== "system");
  const standaloneRows = nieBuendeln ? rows : rows.filter((r) => r.type === "system");
  let ok = true;
  if (standaloneRows.length > 0) {
    const { error } = await client.from("notifications").insert(standaloneRows);
    if (error) {
      ok = false;
      logError("notification-service.insert.standalone", error, { count: standaloneRows.length });
    }
  }
  if (bundlableRows.length === 0) return ok;
  const cutoff = new Date(Date.now() - BUNDLE_WINDOW_MIN * 60_000).toISOString();
  // Pro Row erst Bundle-Lookup. Wir laden alle Kandidaten in EINEM Query
  // (IN/OR) und bauen dann lokal die Entscheidung.
  const userIds = Array.from(new Set(bundlableRows.map((r) => r.user_id)));
  const types = Array.from(new Set(bundlableRows.map((r) => r.type)));
  const { data: existing } = await client
    .from("notifications")
    .select("id, user_id, type, bundle_count")
    .in("user_id", userIds)
    .in("type", types)
    .eq("is_read", false)
    .gte("created_at", cutoff);
  const bundleMap = new Map<string, { id: string; bundle_count: number }>();
  for (const row of (existing ?? []) as { id: string; user_id: string; type: string; bundle_count: number }[]) {
    bundleMap.set(`${row.user_id}::${row.type}`, row);
  }
  const toInsert: NotificationRow[] = [];
  const toBumpById = new Map<string, { count: number; latest: NotificationRow }>();
  for (const r of bundlableRows) {
    const key = `${r.user_id}::${r.type}`;
    const existing = bundleMap.get(key);
    if (existing) {
      const acc = toBumpById.get(existing.id);
      if (acc) {
        acc.count += 1;
        acc.latest = r;
      } else {
        toBumpById.set(existing.id, { count: existing.bundle_count + 1, latest: r });
      }
    } else {
      toInsert.push(r);
      // Damit nachfolgende Rows zum gleichen (user, type) in DIESEM Batch
      // auf den gerade frisch geplanten Eintrag buendeln (zukuenftig).
      bundleMap.set(key, { id: `__pending::${key}`, bundle_count: 1 });
    }
  }
  if (toInsert.length > 0) {
    const { error } = await client.from("notifications").insert(toInsert);
    if (error) {
      ok = false;
      logError("notification-service.insert", error, { count: toInsert.length });
    }
  }
  // Bundle-Updates parallel: bundle_count rauf, Titel, Text und Link vom
  // NEUESTEN Ereignis (Sammeleintrag «3× <neuester Titel>») — sonst hiesse
  // er nach der alten Meldung, z. B. «2× Technik-Anfrage: X» ohne «Runde 2»,
  // waehrend Text und Link schon zur neuen gehoeren. created_at refresh.
  await Promise.all(Array.from(toBumpById.entries()).map(([id, acc]) =>
    client.from("notifications").update({
      bundle_count: acc.count,
      title: `${acc.count}× ${acc.latest.title}`,
      message: acc.latest.message,
      link: acc.latest.link,
      created_at: new Date().toISOString(),
    }).eq("id", id),
  ));
  return ok;
}

/** Erzeugt eine Row pro Empfaenger mit gleichem Body. */
function fanOut<T extends Omit<NotificationRow, "user_id">>(
  recipients: string[],
  base: T,
): NotificationRow[] {
  const seen = new Set<string>();
  return recipients
    .filter((id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((user_id) => ({ user_id, ...base }));
}

/** Lookup welche Channels pro Empfaenger aktiv sind. Liefert Map
 *  user_id -> {in_app, push, email}.
 *
 *  Gespeicherter Wert je (Typ, Kanal), sonst der Standard aus
 *  notification-meta (KANAL_STANDARD, Opt-out: alles an) — dieselbe Quelle,
 *  aus der die Einstellungs-Oberflaechen ihre Anzeige ableiten. Gilt auch,
 *  wenn eine Settings-Row fehlt oder ein neuer Typ noch nicht im Blob steht.
 */
async function lookupChannels(
  client: SupabaseClient,
  recipients: string[],
  type: NotificationType,
): Promise<Map<string, { in_app: boolean; push: boolean; email: boolean }>> {
  const result = new Map<string, { in_app: boolean; push: boolean; email: boolean }>();
  if (recipients.length === 0) return result;
  const wirksam = (channels: unknown) => ({
    in_app: kanalAktiv(channels, type, "in_app"),
    push: kanalAktiv(channels, type, "push"),
    email: kanalAktiv(channels, type, "email"),
  });
  for (const id of recipients) {
    result.set(id, wirksam(null));
  }
  const { data, error } = await client
    .from("user_notification_settings")
    .select("user_id, channels")
    .in("user_id", recipients);
  if (error) {
    logError("notification-service.lookupChannels", error);
    return result;
  }
  for (const row of data ?? []) {
    result.set(row.user_id, wirksam(row.channels));
  }
  return result;
}

/** Mail-Versand fuer Empfaenger die den Email-Kanal aktiv haben.
 *  Best-effort: Fehler werden geloggt, blockieren aber nicht die anderen
 *  Deliveries. Skippt komplett wenn kein RESEND_API_KEY. Versand laeuft
 *  ueber den zentralen sendMailBatch (Default-Absender aus lib/mail). */
async function sendMailChannel(
  client: SupabaseClient,
  userIds: string[],
  mail: { subject: string; html: string },
): Promise<string[]> {
  if (userIds.length === 0) return [];
  if (!isMailConfigured()) return [];
  const { data: profiles } = await client
    .from("profiles")
    .select("id, email")
    .in("id", userIds);
  const targets = (profiles ?? []).filter((p): p is { id: string; email: string } => !!(p as { email?: string | null }).email);
  if (targets.length === 0) return [];
  const { sent, failed } = await sendMailBatch(targets.map((t) => ({
    to: t.email,
    subject: mail.subject,
    html: mail.html,
    userId: t.id,
  })));
  for (const f of failed) {
    logError("notification-service.mail.send", f.error, { to: f.mail.to });
  }
  return sent.map((m) => m.userId);
}

/** Pushen an alle Subscriptions der angegebenen User. Best-effort,
 *  errors loggen aber nicht werfen. Entfernt 410-Gone-Subscriptions. */
async function sendPushBatch(
  client: SupabaseClient,
  userIds: string[],
  payload: { title: string; body?: string; url?: string; tag?: string },
): Promise<string[]> {
  if (!PUSH_ENABLED || userIds.length === 0) return [];
  const { data: subs } = await client
    .from("push_subscriptions")
    .select("user_id, endpoint, p256dh, auth")
    .in("user_id", userIds);
  if (!subs || subs.length === 0) return [];
  const json = JSON.stringify(payload);
  const expired: string[] = [];
  const erreicht = new Set<string>();
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        json,
      );
      erreicht.add(s.user_id as string);
    } catch (err: unknown) {
      const e = err as { statusCode?: number; message?: string };
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        expired.push(s.endpoint);
      } else {
        logError("notification-service.push.send", err);
      }
    }
  }));
  if (expired.length > 0) {
    await client.from("push_subscriptions").delete().in("endpoint", expired);
  }
  return [...erreicht];
}

/** Wer ueber welchen Kanal tatsaechlich erreicht wurde (Profil-IDs). */
export interface Zugestellt {
  in_app: string[];
  push: string[];
  email: string[];
}

/** Helper: in-app + push + optional email parallel. Alle public Service-
 *  Funktionen nutzen das statt direkt insertMany. Liefert, wer ueber welchen
 *  Kanal erreicht wurde (Zustellnachweis, z. B. Lohnabrechnung). */
async function deliver(
  client: SupabaseClient,
  recipients: string[],
  type: NotificationType,
  base: Omit<NotificationRow, "user_id" | "type">,
  mail?: { subject: string; html: string },
  opts?: { nieBuendeln?: boolean },
): Promise<Zugestellt> {
  const unique = Array.from(new Set(recipients.filter(Boolean)));
  if (unique.length === 0) return { in_app: [], push: [], email: [] };
  const channels = await lookupChannels(client, unique, type);
  const inAppRecipients = unique.filter((id) => channels.get(id)?.in_app);
  const pushRecipients = unique.filter((id) => channels.get(id)?.push);
  const mailRecipients = mail ? unique.filter((id) => channels.get(id)?.email) : [];
  const [inAppOk, push, email] = await Promise.all([
    insertMany(client, fanOut(inAppRecipients, { type, ...base }), opts?.nieBuendeln),
    sendPushBatch(client, pushRecipients, {
      title: base.title,
      body: base.message ?? undefined,
      url: base.link ?? undefined,
      tag: type,
    }),
    mail && mailRecipients.length > 0
      ? sendMailChannel(client, mailRecipients, mail)
      : Promise.resolve([] as string[]),
  ]);
  return { in_app: inAppOk ? inAppRecipients : [], push, email };
}

// =============================================================
// Public API — pro Event eine Funktion
// =============================================================

interface BaseArgs {
  recipients: string[];
}

// --- TICKETS -------------------------------------------------

const TICKET_TYPE_LABEL: Record<string, string> = {
  it: "IT-Problem",
  beleg: "Beleg",
  stempel_aenderung: "Stempel-Änderung",
  material: "Material",
};

export async function notifyTicketNew(
  client: SupabaseClient,
  args: BaseArgs & {
    ticketId: string;
    ticketNumber: number;
    ticketTitle: string;
    ticketType: string;
    byName: string;
  },
) {
  const label = TICKET_TYPE_LABEL[args.ticketType] ?? "Ticket";
  await deliver(client, args.recipients, "ticket_new", {
    title: `Neues ${label}: ${args.ticketTitle}`,
    message: `${args.byName} hat T-${args.ticketNumber} eingereicht.`,
    link: `/tickets/${args.ticketId}`,
    resource_type: "ticket",
    resource_id: args.ticketId,
  });
}

export async function notifyTicketDone(
  client: SupabaseClient,
  args: BaseArgs & {
    ticketId: string;
    ticketNumber: number;
    ticketTitle: string;
    byName: string;
  },
) {
  await deliver(client, args.recipients, "ticket_done", {
    title: `Ticket erledigt: ${args.ticketTitle}`,
    message: `${args.byName} hat T-${args.ticketNumber} geschlossen.`,
    link: `/tickets/${args.ticketId}`,
    resource_type: "ticket",
    resource_id: args.ticketId,
  });
}

export async function notifyTicketRejected(
  client: SupabaseClient,
  args: BaseArgs & {
    ticketId: string;
    ticketNumber: number;
    ticketTitle: string;
    reason: string;
    byName: string;
  },
) {
  await deliver(client, args.recipients, "ticket_rejected", {
    title: `Ticket abgelehnt: ${args.ticketTitle}`,
    message: `${args.byName} hat T-${args.ticketNumber} abgelehnt: ${args.reason}`,
    link: `/tickets/${args.ticketId}`,
    resource_type: "ticket",
    resource_id: args.ticketId,
  });
}

/** Beleg gemeldet, «abgesprochen mit» dieser Person (statt der allgemeinen
 *  «Neues Beleg»-Nachricht an alle mit tickets:manage). */
export async function notifyBelegAbgesprochen(
  client: SupabaseClient,
  args: BaseArgs & {
    ticketId: string;
    betragChf: number | null;
    byName: string;
  },
) {
  const betrag = args.betragChf !== null ? ` über CHF ${args.betragChf.toFixed(2)}` : "";
  await deliver(client, args.recipients, "ticket_new", {
    title: `Beleg${betrag}: mit dir abgesprochen`,
    message: `${args.byName} hat einen Beleg gemeldet und dich als Absprache angegeben.`,
    link: `/tickets/${args.ticketId}`,
    resource_type: "ticket",
    resource_id: args.ticketId,
  });
}

// --- KRANK MELDEN (Migration 378) ----------------------------

const ARZTZEUGNIS_TAG_TEXT = `${ARZTZEUGNIS_AB_TAG} Tage oder länger`;
// Datenschutz: nur «krank gemeldet» + Zeitraum, nie Diagnose/Freitext.

/** «vom 03.11. bis 05.11.» / «am 03.11.» / «ab 03.11., Ende offen.» —
 *  endet immer mit Punkt (Satzende). */
function krankZeitraum(ab: string, bis: string | null): string {
  const kurz = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
  if (!bis) return `ab ${kurz(ab)}, Ende offen.`;
  return bis === ab ? `am ${kurz(ab)}` : `vom ${kurz(ab)} bis ${kurz(bis)}`;
}

/** An ferien:approve (Admins inkl.): neue Krankmeldung. */
export async function notifyKrankGemeldet(
  client: SupabaseClient,
  args: BaseArgs & { timeOffId: string; name: string; ab: string; bis: string | null; einsaetze: number },
) {
  const betroffen = args.einsaetze > 0 ? ` ${args.einsaetze === 1 ? "1 Einsatz ist" : `${args.einsaetze} Einsätze sind`} betroffen.` : "";
  await deliver(client, args.recipients, "system", {
    title: `${args.name} ist krank gemeldet`,
    message: `${args.name} ist krank gemeldet ${krankZeitraum(args.ab, args.bis)}${betroffen}`,
    link: "/ferien",
    resource_type: "time_off",
    resource_id: args.timeOffId,
  });
}

/** An die Projektleitung eines betroffenen Auftrags (je Person einmal).
 *  `grundSichtbar` false (kein Admin/ferien:approve/tickets:manage,
 *  Migration 379): nur «abwesend», nie «krank». */
export async function notifyKrankProjektleitung(
  client: SupabaseClient,
  args: BaseArgs & { name: string; ab: string; bis: string | null; auftraege: string[]; jobId: string; grundSichtbar: boolean },
) {
  const liste = args.auftraege.join(", ");
  const wie = args.grundSichtbar ? "krank gemeldet" : "abwesend";
  await deliver(client, args.recipients, "system", {
    title: `${args.name} ist ${wie}`,
    message: `${args.name} ist ${wie} ${krankZeitraum(args.ab, args.bis)} Betrifft ${liste}.`,
    link: `/auftraege/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  });
}

/** An die kranke Person, einmal am Tag, ab dem das Arztzeugnis faellig ist. */
export async function notifyArztzeugnisErinnerung(
  client: SupabaseClient,
  args: BaseArgs & { timeOffId: string; ab: string },
) {
  await deliver(client, args.recipients, "system", {
    title: "Bitte reiche dein Arztzeugnis nach",
    message: `Deine Krankmeldung ${krankZeitraum(args.ab, null).replace(", Ende offen.", "")} dauert jetzt ${ARZTZEUGNIS_TAG_TEXT}. Lade das Arztzeugnis unter «Meine Anfragen» hoch (Foto oder PDF).`,
    link: "/anfragen",
    resource_type: "time_off",
    resource_id: args.timeOffId,
  });
}

/** An ferien:approve: wieder gesund (Ende gesetzt). */
export async function notifyWiederGesund(
  client: SupabaseClient,
  args: BaseArgs & { timeOffId: string; name: string; ab: string; bis: string },
) {
  await deliver(client, args.recipients, "system", {
    title: `${args.name} ist wieder gesund`,
    message: `${args.name} war krank gemeldet ${krankZeitraum(args.ab, args.bis)}`,
    link: "/ferien",
    resource_type: "time_off",
    resource_id: args.timeOffId,
  });
}

// --- JOBS ----------------------------------------------------

export async function notifyJobAssigned(
  client: SupabaseClient,
  args: BaseArgs & {
    jobId: string;
    jobNumber: number;
    jobTitle: string;
    byName: string;
  },
) {
  await deliver(client, args.recipients, "job_assigned", {
    title: `Auftrag zugewiesen: ${args.jobTitle}`,
    message: `${args.byName} hat dich INT-${args.jobNumber} zugewiesen.`,
    link: `/auftraege/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  });
}

/**
 * Tag +1 nach dem geplanten Enddatum eines Auftrags: freundlicher In-App-
 * Ping an alle zugewiesenen MA. Bewusst NUR in-app (kein Mail-Kanal-Opt-in
 * beruecksichtigt) — die Eskalation zur Mail passiert erst an Tag +3 und
 * wird vom Cron direkt via Resend geschickt (siehe /api/cron/auftrag-overdue).
 */
export async function notifyJobOverdueDay1(
  client: SupabaseClient,
  args: BaseArgs & {
    jobId: string;
    jobNumber: number;
    jobTitle: string;
    /** YYYY-MM-DD, im Europe/Zurich-Kalender. */
    endDateIso: string;
  },
) {
  await deliver(client, args.recipients, "job_overdue", {
    title: `Überfälliger Auftrag: ${args.jobTitle}`,
    message: `Auftrag INT-${args.jobNumber} sollte am ${args.endDateIso} abgeschlossen sein — bitte kümmern.`,
    link: `/auftraege/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  });
}

// --- STEMPEL-REMINDER (CRON) ---------------------------------

/** Per-User-Reminder mit Job-Kontext. Wird vom Cron alle 30 Min
 *  pro offenen time_entry erzeugt — Recipients ist ein einzelner User. */
export async function notifyStempelReminderPerEntry(
  client: SupabaseClient,
  args: {
    userId: string;
    entryId: string;
    jobLabel: string;
    endIso: string;
  },
) {
  const endStr = new Date(args.endIso).toLocaleString("de-CH", {
    timeZone: "Europe/Zurich",
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  await deliver(client, [args.userId], "stempel_reminder", {
    title: `Stempeluhr läuft noch: ${args.jobLabel}`,
    message: `Termin endete ${endStr} — bitte ausstempeln falls die Arbeit fertig ist.`,
    link: "/stempelzeiten",
    resource_type: "time_entry",
    resource_id: args.entryId,
  });
}

/** Generischer Stempel-Reminder ohne Job-Kontext. */
export async function notifyStempelReminder(
  client: SupabaseClient,
  args: BaseArgs & {
    sinceMin: number;
  },
) {
  await deliver(client, args.recipients, "stempel_reminder", {
    title: "Stempel läuft noch",
    message: `Du bist seit ${args.sinceMin} Min eingestempelt — vergessen auszustempeln?`,
    link: "/stempelzeiten",
    resource_type: null,
    resource_id: null,
  });
}

// --- STEMPEL VOR DER MONATSSPERRE (CRON 1.–4.) ---------------
//
// Lohn-Umbau Phase 4: Am 5. wird der Vormonat gesperrt (abgerechnet). Vorher
// erinnert /api/cron/stempel-monatsende jede Person mit offenen Stempeln des
// Vormonats und am 3./4. die Lohnverwaltung mit einer Uebersicht. Ohne
// Betraege. Nie gebuendelt: die Zeile ist zugleich der Nachweis «heute schon
// erinnert» (Cron-Wiederholung → kein Doppelversand).

export const STEMPEL_MONATSENDE_PERSON = "stempel_monatsende";
export const STEMPEL_MONATSENDE_UEBERSICHT = "stempel_monatsende_uebersicht";

/** Einfache App-Mail im gemeinsamen Rahmen; alle Texte werden escaped. */
function appMailHtml(titel: string, absaetze: string[], knopf: { text: string; pfad: string } | null, fuss: string): string {
  const link = knopf ? mailLink(knopf.pfad) : null;
  return mailRahmen({
    titel,
    inhaltHtml: `
      <p style="margin:0 0 12px">Hallo,</p>
      ${absaetze.map((a) => `<p style="margin:0 0 16px;color:#111827;white-space:pre-wrap">${escapeHtml(a)}</p>`).join("")}
      ${link && knopf ? `<p style="margin:0 0 16px"><a href="${link}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600">${escapeHtml(knopf.text)}</a></p>` : ""}
      <p style="margin:0;color:#9ca3af;font-size:12px">${escapeHtml(fuss)}</p>
    `,
  });
}

const FUSS_EINSTELLBAR = "Diese Nachricht wurde automatisch versendet. Kanäle einstellbar unter Einstellungen › Benachrichtigungen.";

const STEMPEL_BEGINN = new Intl.DateTimeFormat("de-CH", {
  timeZone: "Europe/Zurich", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** Person: offene Stempel des Vormonats vor der Sperre am 5. */
export async function notifyStempelMonatsende(
  client: SupabaseClient,
  args: {
    userId: string;
    /** Erster offener Stempel (resource_id). */
    entryId: string;
    /** Beginn der offenen Stempel (ISO), aufsteigend. */
    beginne: string[];
    /** «Oktober 2026» */
    monatLabel: string;
    /** «4. November» — letzter Tag zum Ausstempeln. */
    fristText: string;
    /** «5. November» — Tag der Sperre. */
    sperreText: string;
  },
): Promise<Zugestellt> {
  const liste = args.beginne.map((iso) => STEMPEL_BEGINN.format(new Date(iso)));
  const was = liste.length > 1
    ? `Deine Stempel vom ${liste.slice(0, -1).join(", ")} und ${liste[liste.length - 1]} laufen noch.`
    : `Dein Stempel vom ${liste[0]} läuft noch.`;
  const monatName = args.monatLabel.split(" ")[0];
  const text = `${was} Bitte bis am ${args.fristText} ausstempeln (mit der richtigen Endzeit) — am ${args.sperreText} wird der ${monatName} abgeschlossen. Danach wird eine Korrektur erst mit dem nächsten Lohn ausbezahlt.`;
  const title = `Stempel ${args.monatLabel} noch offen`;
  return deliver(client, [args.userId], "stempel_reminder", {
    title,
    message: text,
    link: "/stempelzeiten",
    resource_type: STEMPEL_MONATSENDE_PERSON,
    resource_id: args.entryId,
  }, {
    subject: `EVENTLINE: ${title} — bis ${args.fristText} ausstempeln`,
    html: appMailHtml("EVENTLINE · Stempel", [text], { text: "Stempelzeiten öffnen", pfad: "/stempelzeiten" }, FUSS_EINSTELLBAR),
  }, { nieBuendeln: true });
}

/** Lohnverwaltung (3./4.): offene + ungepruefte lange Stempel des Vormonats. */
export async function notifyStempelMonatsendeUebersicht(
  client: SupabaseClient,
  args: BaseArgs & {
    monatLabel: string;
    /** YYYY-MM fuer den Link auf Stempelzeiten › Prüfen. */
    monat: string;
    sperreText: string;
    offen: number;
    lang: number;
    /** Je Person ein Satz (Name: Stempel), ohne Betraege. */
    zeilen: string[];
  },
): Promise<Zugestellt> {
  const teile: string[] = [];
  if (args.offen) teile.push(args.offen === 1 ? "1 offener Stempel" : `${args.offen} offene Stempel`);
  if (args.lang) teile.push(args.lang === 1 ? "1 ungeprüfter Stempel über 16 h" : `${args.lang} ungeprüfte Stempel über 16 h`);
  const title = `Monatsabschluss ${args.monatLabel}: ${teile.join(", ")}`;
  const liste = args.zeilen.slice(0, 15);
  if (args.zeilen.length > 15) liste.push(`… und ${args.zeilen.length - 15} weitere`);
  const monatName = args.monatLabel.split(" ")[0];
  const einleitung = `Am ${args.sperreText} wird der ${monatName} abgeschlossen. Diese Stempel blockieren sonst die Lohnabrechnung:`;
  const pfad = `/stempelzeiten?ansicht=pruefen&monat=${args.monat}`;
  return deliver(client, args.recipients, "stempel_reminder", {
    title,
    message: `${einleitung}\n${liste.join("\n")}`,
    link: pfad,
    resource_type: STEMPEL_MONATSENDE_UEBERSICHT,
    resource_id: null,
  }, {
    subject: `EVENTLINE: ${title}`,
    html: appMailHtml("EVENTLINE · Monatsabschluss", [einleitung, liste.join("\n")], { text: "Stempelzeiten › Prüfen öffnen", pfad }, FUSS_EINSTELLBAR),
  }, { nieBuendeln: true });
}

// --- LOHNABRECHNUNG BEREIT (Phase 4, Zustellung) -------------

/** Person: eine neue Lohnabrechnung (bzw. ein Lohnausweis) liegt bereit. OHNE
 *  Betraege (Mail ist kein sicherer Kanal fuer Lohndaten). Liefert die erreichten Kanaele. */
export async function notifyLohnDokument(
  client: SupabaseClient,
  args: {
    userId: string;
    wageDocumentId: string;
    /** Vorgabe Lohnabrechnung. */
    dokument?: "lohnabrechnung" | "lohnausweis";
    /** «Oktober 2026» (Lohnausweis: «2026») */
    monatLabel: string;
    korrektur: boolean;
    /** Person hat Papier gewaehlt bzw. noch nicht digital eingewilligt. */
    papier: boolean;
  },
): Promise<Zugestellt> {
  const ausweis = args.dokument === "lohnausweis";
  const name = ausweis ? "Lohnausweis" : "Lohnabrechnung";
  const dein = ausweis ? "Dein" : "Deine";
  const title = args.korrektur
    ? `${dein} ${ausweis ? "korrigierter" : "korrigierte"} ${name} ${args.monatLabel} liegt bereit`
    : `${dein} ${name} ${args.monatLabel} liegt bereit`;
  const saetze = [
    args.korrektur
      ? `Für ${args.monatLabel} gibt es ${ausweis ? "einen korrigierten Lohnausweis; er" : "eine korrigierte Lohnabrechnung; sie"} ersetzt ${ausweis ? "den bisherigen" : "die bisherige"}.`
      : `${dein} ${name} ${args.monatLabel} ist erstellt.`,
    args.papier
      ? `Du erhältst ${ausweis ? "ihn" : "sie"} auf Papier. In der App unter Lohn ist ${ausweis ? "er" : "sie"} zusätzlich abrufbar.`
      : `Du findest ${ausweis ? "ihn" : "sie"} in der App unter Lohn.`,
  ];
  const pfad = "/lohn";
  return deliver(client, [args.userId], "lohn_dokument", {
    title,
    message: saetze.join(" "),
    link: pfad,
    resource_type: "wage_document",
    resource_id: args.wageDocumentId,
  }, {
    subject: `EVENTLINE: ${title}`,
    html: appMailHtml(`EVENTLINE · ${name}`, saetze, { text: `${name} öffnen`, pfad }, `Aus Sicherheitsgründen stehen in dieser Mail keine Beträge. ${FUSS_EINSTELLBAR}`),
  }, { nieBuendeln: true }); // je Dokument eine Meldung («3× … Juli» wäre irreführend)
}

// --- TODOS (taeglicher Overdue-Ping) -------------------------

export async function notifyTodoOverdue(
  client: SupabaseClient,
  args: BaseArgs & {
    todoId: string;
    title: string;
    /** YYYY-MM-DD — wird im Body als 'seit X Tagen ueberfaellig' ausgewiesen. */
    dueDateIso: string;
    daysOverdue: number;
  },
) {
  const dayWord = args.daysOverdue === 1 ? "Tag" : "Tagen";
  await deliver(client, args.recipients, "todo_overdue", {
    title: `Überfälliges Todo: ${args.title}`,
    message: `Seit ${args.daysOverdue} ${dayWord} überfällig (war fällig am ${args.dueDateIso}).`,
    link: "/todos",
    resource_type: "todo",
    resource_id: args.todoId,
  });
}


// --- SYSTEM (fallback) ---------------------------------------

export async function notifySystem(
  client: SupabaseClient,
  args: BaseArgs & {
    title: string;
    message?: string | null;
    link?: string | null;
  },
) {
  await deliver(client, args.recipients, "system", {
    title: args.title,
    message: args.message ?? null,
    link: args.link ?? null,
    resource_type: null,
    resource_id: null,
  });
}

// --- PARTNERPORTAL -------------------------------------------

interface PartnerAnfrageBaseArgs extends BaseArgs {
  jobId: string;
  jobTitle: string;
  jobStart: string | null;
  jobEnd: string | null;
  message?: string | null;
}

function partnerAnfrageDateText(start: string | null, end: string | null): string {
  if (!start) return "";
  const s = new Date(start).toLocaleDateString("de-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric" });
  if (!end || end === start) return s;
  const e = new Date(end).toLocaleDateString("de-CH", { timeZone: "Europe/Zurich", day: "2-digit", month: "2-digit", year: "numeric" });
  return `${s} – ${e}`;
}

/** Mail-Rahmen Partnerportal. `introHtml` ist fertiges HTML — Werte darin
 *  MUESSEN mit escapeHtml() geschuetzt sein; alles andere escaped der Rahmen. */
function partnerMailShell(headline: string, color: string, introHtml: string, jobTitle: string, dateText: string, extra: string | null, jobId: string): string {
  const link = mailLink(`/partner/anfragen/${encodeURIComponent(jobId)}`);
  return `<!DOCTYPE html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f5f5f7;padding:24px;margin:0;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e5e7eb;">
  <p style="font-size:11px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:${color};margin:0 0 4px;">EVENTLINE Partner-Portal</p>
  <h1 style="margin:0 0 16px;font-size:22px;color:${color};">${escapeHtml(headline)}</h1>
  <p style="margin:0 0 16px;color:#374151;">${introHtml}</p>
  <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
    <p style="margin:0 0 4px;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.5px;">Anfrage</p>
    <p style="margin:0;font-weight:600;color:#111827;">${escapeHtml(jobTitle)}</p>
    ${dateText ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(dateText)}</p>` : ""}
  </div>
  ${extra ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:16px;margin-bottom:16px;"><p style="margin:0;color:#111827;white-space:pre-wrap;">${escapeHtml(extra)}</p></div>` : ""}
  ${link ? `<a href="${link}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Anfrage im Portal öffnen</a>` : ""}
  <p style="margin:24px 0 0;font-size:11px;color:#9ca3af;">Diese Mail wurde automatisch versendet. Kanäle einstellbar im Partner-Portal unter Konto → Benachrichtigungen.</p>
</div></body></html>`;
}

export async function notifyPartnerAnfrageBestaetigt(client: SupabaseClient, args: PartnerAnfrageBaseArgs) {
  const dateText = partnerAnfrageDateText(args.jobStart, args.jobEnd);
  const messageLine = args.message ? `\n\nMitteilung: ${args.message}` : "";
  await deliver(client, args.recipients, "partner_anfrage_bestaetigt", {
    title: `Anfrage bestätigt: ${args.jobTitle}`,
    message: `EVENTLINE hat deine Anfrage angenommen.${messageLine}`,
    link: `/partner/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: `Anfrage bestätigt: ${args.jobTitle}`,
    html: partnerMailShell(
      "Anfrage bestätigt", "#00a86b",
      "EVENTLINE hat deine Anfrage angenommen und kümmert sich um die Umsetzung.",
      args.jobTitle, dateText, args.message ?? null, args.jobId,
    ),
  });
}

export async function notifyPartnerAnfrageAbgelehnt(client: SupabaseClient, args: PartnerAnfrageBaseArgs) {
  const dateText = partnerAnfrageDateText(args.jobStart, args.jobEnd);
  const messageLine = args.message ? `\n\nGrund: ${args.message}` : "";
  await deliver(client, args.recipients, "partner_anfrage_abgelehnt", {
    title: `Anfrage abgelehnt: ${args.jobTitle}`,
    message: `EVENTLINE hat deine Anfrage leider abgelehnt.${messageLine}`,
    link: `/partner/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: `Anfrage abgelehnt: ${args.jobTitle}`,
    html: partnerMailShell(
      "Anfrage abgelehnt", "#dc2626",
      "EVENTLINE hat deine Anfrage leider abgelehnt.",
      args.jobTitle, dateText, args.message ?? null, args.jobId,
    ),
  });
}

export async function notifyPartnerTerminZugewiesen(
  client: SupabaseClient,
  args: BaseArgs & {
    jobId: string;
    jobTitle: string;
    apptTitle: string;
    apptStart: string;
    apptEnd: string | null;
    assigneeName: string;
  },
) {
  const dt = new Date(args.apptStart).toLocaleString("de-CH", { timeZone: "Europe/Zurich", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  await deliver(client, args.recipients, "partner_termin_zugewiesen", {
    title: `Techniker zugeteilt: ${args.jobTitle}`,
    message: `${args.assigneeName} übernimmt "${args.apptTitle}" am ${dt}.`,
    link: `/partner/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: `Techniker zugeteilt: ${args.jobTitle}`,
    html: partnerMailShell(
      "Techniker zugeteilt", "#111827",
      `Für deine Anfrage ist jetzt ein Techniker eingeteilt: <strong>${escapeHtml(args.assigneeName)}</strong> übernimmt „${escapeHtml(args.apptTitle)}" am ${escapeHtml(dt)}.`,
      args.jobTitle, "", null, args.jobId,
    ),
  });
}

export async function notifyPartnerTerminVerschoben(
  client: SupabaseClient,
  args: BaseArgs & {
    jobId: string;
    jobTitle: string;
    apptTitle: string;
    /** Neue Zeiten (nach der Verschiebung). */
    neuStart: string;
    neuEnd: string | null;
    /** Alte Zeiten (vor der Verschiebung) — optional, nur fuer den Text. */
    vorherStart?: string | null;
    vorherEnd?: string | null;
  },
) {
  const fmt = (iso: string) => new Date(iso).toLocaleString("de-CH", { timeZone: "Europe/Zurich", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const fmtZeit = (iso: string) => new Date(iso).toLocaleTimeString("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" });
  const spanne = (start: string, end: string | null) => `${fmt(start)}${end ? ` – ${fmtZeit(end)}` : ""}`;
  const neuText = spanne(args.neuStart, args.neuEnd);
  const vorherText = args.vorherStart ? spanne(args.vorherStart, args.vorherEnd ?? null) : null;
  const message = vorherText
    ? `"${args.apptTitle}" wurde verschoben: ${vorherText} → ${neuText}.`
    : `"${args.apptTitle}" wurde verschoben. Neu: ${neuText}.`;
  await deliver(client, args.recipients, "partner_termin_verschoben", {
    title: `Termin verschoben: ${args.jobTitle}`,
    message,
    link: `/partner/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: `Termin verschoben: ${args.jobTitle}`,
    html: partnerMailShell(
      "Termin verschoben", "#b45309",
      `EVENTLINE hat den verschiebbaren Termin „${escapeHtml(args.apptTitle)}" zeitlich angepasst${vorherText ? `: <strong>${escapeHtml(vorherText)}</strong> → <strong>${escapeHtml(neuText)}</strong>` : `. Neu: <strong>${escapeHtml(neuText)}</strong>`}. Bitte kurz prüfen, dass es keine Doppelbuchung gibt.`,
      args.jobTitle, "", null, args.jobId,
    ),
  });
}

// --- LIEFERANTENPORTAL: Technik-Planung ----------------------

/** Mail-Rahmen Lieferantenportal. `introHtml` ist fertiges HTML — Werte darin
 *  MUESSEN mit escapeHtml() geschuetzt sein; alles andere escaped der Rahmen. */
function lieferantMailShell(headline: string, introHtml: string, jobTitle: string, dateText: string, jobId: string): string {
  const link = mailLink(`/lieferant/anfragen/${encodeURIComponent(jobId)}`);
  return `<!DOCTYPE html>
<html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f5f5f7;padding:24px;margin:0;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;border:1px solid #e5e7eb;">
  <p style="font-size:11px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:#111827;margin:0 0 4px;">EVENTLINE Lieferanten-Portal</p>
  <h1 style="margin:0 0 16px;font-size:22px;color:#111827;">${escapeHtml(headline)}</h1>
  <p style="margin:0 0 16px;color:#374151;">${introHtml}</p>
  <div style="background:#f9fafb;border-radius:8px;padding:16px;margin-bottom:16px;">
    <p style="margin:0 0 4px;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.5px;">Auftrag</p>
    <p style="margin:0;font-weight:600;color:#111827;">${escapeHtml(jobTitle)}</p>
    ${dateText ? `<p style="margin:8px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(dateText)}</p>` : ""}
  </div>
  ${link ? `<a href="${link}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">Anfrage im Portal öffnen</a>` : ""}
  <p style="margin:24px 0 0;font-size:11px;color:#9ca3af;">Diese Mail wurde automatisch versendet.</p>
</div></body></html>`;
}

/** Neue/aktualisierte Technik-Anfrage an die Portal-User des Lieferanten.
 *  Ab Runde 2 nennt sie, was sich seit der vorherigen Anfrage geaendert hat. */
export async function notifyLieferantTechnikAnfrage(
  client: SupabaseClient,
  args: BaseArgs & {
    jobId: string;
    jobTitle: string;
    dateText: string;
    /** Positionsgruppen («Pos 01 – Rahmen»). */
    anzahlPositionen: number;
    /** Einzelpositionen (Material) ueber alle Gruppen. */
    anzahlEinzelpositionen?: number;
    runde?: number;
    aenderungen?: { neu: string[]; geaendert: string[]; entfernt: string[] } | null;
  },
) {
  const einzel = args.anzahlEinzelpositionen;
  const positionenText = `${args.anzahlPositionen} ${args.anzahlPositionen === 1 ? "Position" : "Positionen"}` +
    (einzel ? ` mit ${einzel} ${einzel === 1 ? "Einzelposition" : "Einzelpositionen"}` : "");
  const runde = args.runde ?? 1;
  const a = args.aenderungen;
  const anzahlAenderungen = a ? a.neu.length + a.geaendert.length + a.entfernt.length : 0;
  const zeilen = (titel: string, eintraege: string[]) => eintraege.length
    ? `<p style="margin:12px 0 4px;font-size:13px;font-weight:600;color:#111827;">${escapeHtml(titel)}</p>` +
      `<ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;">${eintraege.slice(0, 30).map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>`
    : "";
  const aenderungenHtml = runde >= 2 && a
    ? anzahlAenderungen
      ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 16px;margin:0 0 16px;">` +
        `<p style="margin:0;font-size:13px;color:#111827;">Seit der letzten Anfrage geändert:</p>` +
        zeilen("Neu", a.neu) + zeilen("Geändert", a.geaendert) + zeilen("Entfernt", a.entfernt) +
        `</div>`
      : `<p style="margin:0 0 16px;color:#374151;">Seit der letzten Anfrage hat sich an den Positionen nichts geändert.</p>`
    : "";
  await deliver(client, args.recipients, "lieferant_technik_anfrage", {
    title: runde >= 2 ? `Technik-Anfrage (Runde ${runde}): ${args.jobTitle}` : `Technik-Anfrage: ${args.jobTitle}`,
    message: runde >= 2 && anzahlAenderungen
      ? `${anzahlAenderungen} ${anzahlAenderungen === 1 ? "Änderung" : "Änderungen"} seit der letzten Anfrage — ${positionenText} zur Prüfung.`
      : `${positionenText} zur Prüfung${args.dateText ? ` — ${args.dateText}` : ""}.`,
    link: `/lieferant/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: runde >= 2 ? `Technik-Anfrage (Runde ${runde}): ${args.jobTitle}` : `Technik-Anfrage: ${args.jobTitle}`,
    html: lieferantMailShell(
      runde >= 2 ? "Aktualisierte Technik-Anfrage" : "Neue Technik-Anfrage",
      `EVENTLINE bittet dich, die technische Planung zu prüfen: <strong>${escapeHtml(positionenText)}</strong>. Du kannst Positionen bestätigen, Empfehlungen abgeben, Probleme melden oder kommentieren.` +
        // Shell schliesst den Absatz selbst — darum hier immer einen neuen oeffnen.
        (runde >= 2
          ? `</p>${aenderungenHtml}` + (anzahlAenderungen
            ? `<p style="margin:0 0 16px;color:#374151;">Neue und geänderte Positionen sind im Portal markiert.`
            : `<p style="margin:0;">`)
          : ""),
      args.jobTitle, args.dateText, args.jobId,
    ),
  });
}

/** Antwort von EVENTLINE an den Lieferanten (Kommentar oder Entscheid zu
 *  seiner Rueckmeldung). Eigener Typ — Mail standardmaessig an, im
 *  Lieferanten-Konto pro Kanal abschaltbar; gebuendelt wie die Anfrage. */
export async function notifyLieferantTechnikAntwort(
  client: SupabaseClient,
  args: BaseArgs & { jobId: string; jobTitle: string; dateText: string; text: string },
) {
  const kurz = args.text.length > 140 ? `${args.text.slice(0, 139)}…` : args.text;
  await deliver(client, args.recipients, "lieferant_technik_antwort", {
    title: `Antwort von EVENTLINE: ${args.jobTitle}`,
    message: kurz,
    link: `/lieferant/anfragen/${args.jobId}`,
    resource_type: "job",
    resource_id: args.jobId,
  }, {
    subject: `Antwort von EVENTLINE: ${args.jobTitle}`,
    html: lieferantMailShell(
      "Antwort von EVENTLINE",
      `<span style="white-space:pre-wrap;">${escapeHtml(args.text.slice(0, 2000))}</span>`,
      args.jobTitle, args.dateText, args.jobId,
    ),
  });
}

/** Antwort des Lieferanten (Review/Kommentar) an die internen Zustaendigen. */
export async function notifyTechnikAntwort(
  client: SupabaseClient,
  args: BaseArgs & { jobId: string; jobTitle: string; lieferantName: string; was: string },
) {
  await deliver(client, args.recipients, "technik_antwort", {
    title: `Technik-Antwort: ${args.jobTitle}`,
    message: `${args.lieferantName}: ${args.was}`,
    link: `/auftraege/${args.jobId}?tab=technik`,
    resource_type: "job",
    resource_id: args.jobId,
  });
}

// Helper zum Absichern von API-Routen.
// Pattern in jeder Route die nicht explizit oeffentlich ist:
//
//   const auth = await requireUser();
//   if (auth.error) return auth.error;
//   // ab hier ist auth.user garantiert nicht null
//
// Fuer admin-only Routen:
//
//   const auth = await requireAdmin();
//   if (auth.error) return auth.error;
//
// Ohne diese Pruefung koennte jeder mit der URL die Route triggern und
// damit z.B. Mails versenden, Daten loeschen oder Notifications anlegen
// (alle nutzen createAdminClient() der RLS umgeht).
//
// Routen die absichtlich oeffentlich sind (Customer-Confirm-Links, Cron-
// Webhooks, OAuth-Callbacks) brauchen das nicht — sie haben eigene
// Token-/Secret-Pruefung.

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { cookies } from "next/headers";
import { IMPERSONATE_COOKIE, IMPERSONATE_WRITE_COOKIE } from "@/lib/impersonation";
import { wartungBereichFuerRecht, type WartungBereich } from "@/lib/wartung";
import { wartungSperre } from "@/lib/wartung-server";

export const TRUSTED_DEVICE_COOKIE = "eventline_trusted_device";

/** Developer-Mode / View-As Cookie. Enthaelt die auth-user-id des User-
 *  Kontos, in dessen Perspektive der aktive Admin gerade agiert. Wird nur
 *  akzeptiert wenn (a) der echte User Admin ist UND (b) sein Profile-Flag
 *  developer_mode_enabled=true ist. Sonst ignoriert der Server das Cookie
 *  und behandelt die Session als normal.
 *  Name zentral in @/lib/impersonation — hier re-exportiert, damit
 *  bestehende Importe aus api-auth weiter funktionieren. */
export { IMPERSONATE_COOKIE };

/** Zusaetzliches Write-Cookie. Nur wenn dieses Cookie explizit auf "1"
 *  steht, sind Schreibvorgaenge waehrend Impersonation erlaubt. Default
 *  (Cookie nicht gesetzt oder != "1") = read-only. So kann der Admin
 *  sicher hospitieren ohne versehentlich Daten des Users zu veraendern —
 *  und muss den Write-Modus bewusst einschalten (mit Confirm im Overlay).
 *  Name zentral in @/lib/impersonation — hier re-exportiert. */
export { IMPERSONATE_WRITE_COOKIE };

/** SHA-256-Hash eines Tokens — Server vergleicht damit gegen die DB. Wir
 *  speichern niemals raw Tokens (nur Hashes), damit ein DB-Leak nicht
 *  alle Geraete kompromittiert. */
export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** Normalisiert User-Agent: entfernt alle Ziffern-Sequenzen (Versionen)
 *  damit Safari 26.1 und 26.5.2 gleich hashen. */
export function normalizeUserAgent(ua: string): string {
  return ua.replace(/[\d.]+/g, "").replace(/\s+/g, " ").trim();
}

/** SHA-256(normalisierter UA + user_id) — stabiler Device-Fingerprint.
 *  Ueberlebt Browser-Version-Bumps, damit User bei Cookie-Verlust nicht
 *  einen neuen Approval-Loop durchlaufen muessen (Match gegen bereits
 *  approved-Row via device_fingerprint). */
export function deviceFingerprint(ua: string | null | undefined, userId: string): string {
  return hashToken((normalizeUserAgent(ua ?? "") || "unknown") + "|" + userId);
}

/** Liest das Impersonation-Cookie und validiert es gegen die DB. Nur wenn
 *  der ECHTE User Admin ist UND sein Profile developer_mode_enabled=true
 *  hat, gilt die Impersonation. Alles andere → null (Cookie wird ignoriert).
 *
 *  Zurueck: {impersonatedUserId, isImpersonating}. impersonatedUserId ist
 *  die auth-user-id des Ziel-Kontos, in dessen Perspektive der Admin
 *  gerade sehen will. */
async function resolveImpersonation(realUserId: string): Promise<{
  impersonatedUserId: string | null;
  isImpersonating: boolean;
}> {
  const store = await cookies();
  const targetId = store.get(IMPERSONATE_COOKIE)?.value ?? null;
  if (!targetId || targetId === realUserId) {
    return { impersonatedUserId: null, isImpersonating: false };
  }
  // Real user muss Admin + developer_mode_enabled sein — sonst ist der
  // Cookie fake und wir ignorieren ihn. Nutzt Admin-Client damit RLS die
  // Profile-Lookup nicht kaputt macht.
  const admin = createAdminClient();
  const { data: realProfile } = await admin
    .from("profiles")
    .select("role, developer_mode_enabled")
    .eq("id", realUserId)
    .maybeSingle();
  if (
    !realProfile ||
    realProfile.role !== "admin" ||
    realProfile.developer_mode_enabled !== true
  ) {
    return { impersonatedUserId: null, isImpersonating: false };
  }
  // Target muss existieren.
  const { data: targetProfile } = await admin
    .from("profiles")
    .select("id")
    .eq("id", targetId)
    .maybeSingle();
  if (!targetProfile) {
    return { impersonatedUserId: null, isImpersonating: false };
  }
  // Lohn-Umbau Phase 1: «Ansicht als» gilt nur, wenn sie im Rechte-Protokoll
  // gestartet wurde (POST /api/dev/impersonate) — ein von Hand gesetztes
  // Cookie wird ignoriert. Gueltig 12 h ab Start, bis «view_as.stopped».
  const { data: eintrag, error: logErr } = await admin
    .from("permission_audit_log")
    .select("action, occurred_at")
    .eq("actor_profile_id", realUserId)
    .eq("target_profile_id", targetId)
    .in("action", ["view_as.started", "view_as.stopped"])
    .order("occurred_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (
    logErr ||
    !eintrag ||
    eintrag.action !== "view_as.started" ||
    Date.now() - Date.parse(eintrag.occurred_at as string) > 12 * 3600_000
  ) {
    return { impersonatedUserId: null, isImpersonating: false };
  }
  return { impersonatedUserId: targetId, isImpersonating: true };
}

/** Antwort, wenn getUser() keinen User liefert. supabase-js gibt user=null
 *  auch zurueck, wenn der Auth-Server gar nicht erreichbar war (Netz,
 *  Timeout, 5xx → AuthRetryableFetchError bzw. kein status). Das ist keine
 *  abgelaufene Session: dann 503, damit der Client nicht ausloggt und z. B.
 *  use-permissions den Offline-Cache nutzt. Keine Session
 *  (AuthSessionMissingError, 400) und abgelehnte Tokens (4xx) bleiben 401. */
function ohneUserAntwort(authErr: { name: string; status?: number } | null): NextResponse {
  const nichtErreichbar =
    !!authErr &&
    (authErr.name === "AuthRetryableFetchError" || !authErr.status || authErr.status >= 500);
  if (nichtErreichbar) {
    return NextResponse.json(
      { success: false, error: "Anmeldedienst nicht erreichbar" },
      { status: 503 },
    );
  }
  return NextResponse.json(
    { success: false, error: "Nicht authentifiziert" },
    { status: 401 },
  );
}

/** Wartungsmodus (src/lib/wartung.ts): Bereich der Route. Ist er in
 *  Wartung, antworten die Helfer 503 mit der Wartungsmeldung — ausser fuer
 *  die Ausnahmen (geprueft am ECHTEN Konto). Rechte mit eigenem Bereich
 *  (lohn:manage, finanzen:view) prueft requirePermission von selbst. */
export interface WartungOption {
  wartung?: WartungBereich | null;
}

function fehlschlag(error: NextResponse) {
  return { user: null, effectiveUserId: null, isImpersonating: false as const, error };
}

type RequireUserOk = {
  user: NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof createClient>>["auth"]["getUser"]>>["data"]["user"]>;
  /** Die id die der Endpoint fuer User-scoped Queries nutzen SOLL —
   *  impersoniert wenn Dev-Mode aktiv, sonst = user.id. */
  effectiveUserId: string;
  isImpersonating: boolean;
  error: null;
};
type RequireUserFail = {
  user: null;
  effectiveUserId: null;
  isImpersonating: false;
  error: NextResponse;
};
type RequireUserResult = RequireUserOk | RequireUserFail;

export async function requireUser(opts: WartungOption = {}): Promise<RequireUserResult> {
  const supabase = await createClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (!user) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: ohneUserAntwort(authErr),
    };
  }
  if (opts.wartung) {
    const sperre = await wartungSperre(opts.wartung, user.id);
    if (sperre) return fehlschlag(sperre);
  }
  const { impersonatedUserId, isImpersonating } = await resolveImpersonation(user.id);
  // BACKWARD-COMPAT: user bleibt der ECHTE eingeloggte User (RLS-Kontext
  // stimmt weiterhin, kein Cascading-Bruch in bestehenden Endpoints).
  // NEU: effectiveUserId ist die id die der Endpoint fuer User-scoped
  // Queries nutzen SOLL — impersoniert wenn Dev-Mode aktiv, sonst = user.id.
  return {
    user,
    effectiveUserId: impersonatedUserId ?? user.id,
    isImpersonating,
    error: null,
  };
}

/** requireUser + aktives INTERNES Konto (EVENTLINE-Mitarbeiter): keine
 *  Portal-Rolle (Partner/Lieferant), nicht deaktiviert. Fuer Mitarbeiter-APIs
 *  ohne eigenen Rechte-Slug, die mit dem Admin-Client arbeiten — sonst koennte
 *  ein Portal-Konto sie direkt aufrufen. Prueft ueber die SQL-Funktion
 *  is_internal_user() (dieselbe Definition wie die RLS). Geprueft wird das
 *  ECHTE Konto: View-As steht nur Admins offen, die immer intern sind.
 *
 *   const auth = await requireInternal();
 *   if (auth.error) return auth.error;
 */
export async function requireInternal(opts: WartungOption = {}): Promise<RequireUserResult> {
  const supabase = await createClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (!user) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: ohneUserAntwort(authErr),
    };
  }
  const { data, error } = await supabase.rpc("is_internal_user");
  if (error || data !== true) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: NextResponse.json(
        { success: false, error: "Nur fuer EVENTLINE-Mitarbeiter" },
        { status: 403 },
      ),
    };
  }
  if (opts.wartung) {
    const sperre = await wartungSperre(opts.wartung, user.id);
    if (sperre) return fehlschlag(sperre);
  }
  const { impersonatedUserId, isImpersonating } = await resolveImpersonation(user.id);
  return {
    user,
    effectiveUserId: impersonatedUserId ?? user.id,
    isImpersonating,
    error: null,
  };
}

type RequireAdminOk = {
  user: NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof createClient>>["auth"]["getUser"]>>["data"]["user"]>;
  effectiveUserId: string;
  isImpersonating: boolean;
  error: null;
};
type RequireAdminFail = {
  user: null;
  effectiveUserId: null;
  isImpersonating: false;
  error: NextResponse;
};

export async function requireAdmin(opts: WartungOption = {}): Promise<RequireAdminOk | RequireAdminFail> {
  const supabase = await createClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (!user) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: ohneUserAntwort(authErr),
    };
  }
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, is_active")
    .eq("id", user.id)
    .single();
  // Deaktivierte Admins sind keine Admins (wie has_permission: is_active = true).
  if (profile?.role !== "admin" || profile.is_active !== true) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: NextResponse.json(
        { success: false, error: "Nur fuer Administratoren" },
        { status: 403 },
      ),
    };
  }
  if (opts.wartung) {
    const sperre = await wartungSperre(opts.wartung, user.id);
    if (sperre) return fehlschlag(sperre);
  }
  const { impersonatedUserId, isImpersonating } = await resolveImpersonation(user.id);
  return {
    user,
    effectiveUserId: impersonatedUserId ?? user.id,
    isImpersonating,
    error: null,
  };
}

// requirePermission(perm): nutzt die SQL-Funktion has_permission() — Admin
// passt automatisch durch (im Function definiert), andere Rollen muessen
// die Permission in ihrer roles.permissions-Liste haben.
//
// Pattern fuer API-Routen die createAdminClient() nutzen (RLS-Bypass):
//   const auth = await requirePermission("kunden:archive");
//   if (auth.error) return auth.error;
//
// Auf Routen die nur den User-Client nutzen wird die Permission ueber
// die RLS-Policy direkt geprueft — diese Helfer-Funktion ist nur noetig
// wo wir die RLS umgehen.
type RequirePermissionOk = {
  user: NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof createClient>>["auth"]["getUser"]>>["data"]["user"]>;
  effectiveUserId: string;
  isImpersonating: boolean;
  error: null;
};
type RequirePermissionFail = {
  user: null;
  effectiveUserId: null;
  isImpersonating: false;
  error: NextResponse;
};

export async function requirePermission(perm: string, opts: WartungOption = {}): Promise<RequirePermissionOk | RequirePermissionFail> {
  const supabase = await createClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (!user) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: ohneUserAntwort(authErr),
    };
  }
  const { data, error } = await supabase.rpc("has_permission", { perm });
  if (error || data !== true) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: NextResponse.json(
        { success: false, error: `Keine Berechtigung: ${perm}` },
        { status: 403 },
      ),
    };
  }
  // Wartung erst nach der Rechtepruefung: wer das Recht nicht hat, bekommt
  // weiter 403 (Aufrufer wie Job-Kosten/BVG-Ampel schweigen dann still).
  const bereich = opts.wartung ?? wartungBereichFuerRecht(perm);
  if (bereich) {
    const sperre = await wartungSperre(bereich, user.id);
    if (sperre) return fehlschlag(sperre);
  }
  const { impersonatedUserId, isImpersonating } = await resolveImpersonation(user.id);
  return {
    user,
    effectiveUserId: impersonatedUserId ?? user.id,
    isImpersonating,
    error: null,
  };
}

/** Wie requirePermission, aber EINE der Permissions genuegt (OR) —
 *  fuer Aggregat-Endpoints, deren Inhalte mehrere Module buendeln
 *  (z.B. HR-Anfragen: Ferien + Tickets + Stempel). Admins kommen wie
 *  immer via has_permission-Bypass durch. */
export async function requireAnyPermission(perms: string[]): Promise<RequirePermissionOk | RequirePermissionFail> {
  const supabase = await createClient();
  const { data: { user }, error: authErr } = await supabase.auth.getUser();
  if (!user) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: ohneUserAntwort(authErr),
    };
  }
  const checks = await Promise.all(perms.map((perm) => supabase.rpc("has_permission", { perm })));
  if (!checks.some((c) => !c.error && c.data === true)) {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: NextResponse.json(
        { success: false, error: `Keine Berechtigung: ${perms.join(" | ")}` },
        { status: 403 },
      ),
    };
  }
  const { impersonatedUserId, isImpersonating } = await resolveImpersonation(user.id);
  return {
    user,
    effectiveUserId: impersonatedUserId ?? user.id,
    isImpersonating,
    error: null,
  };
}

// =====================================================================
// requireTrustedDevice — fuer sensible Finanz-/HR-Endpoints.
// =====================================================================
//
// Pattern:
//   const auth = await requireTrustedDevice("lohn:manage");
//   if (auth.error) return auth.error;
//
// Pruefkette:
//   1. requirePermission(perm) — User ist authenticated + hat Permission
//   2. trusted_device-Cookie lesen + Hash gegen DB matchen
//   3. is_trusted_device(hash, user_id)-RPC liefert true?
// Wenn 2 oder 3 fehlt: 403 mit error="device_not_trusted" — UI kann
// darauf den Trust-Prompt rendern.
//
// Admin-Pass-Through: Admins muessen TROTZDEM ein trusted Device haben!
// Sonst wuerde die ganze Schicht fuer den waertvollsten Account-Typ
// nichts schuetzen — Admin-Account-Diebstahl ist die schlimmste Variante
// des Threat-Models. has_permission lasst Admin durch fuer die NORMALE
// Permission, der trusted-device-Check kommt zusaetzlich.

/** Ist das Geraet dieses Requests (Cookie) fuer `userId` vertraut?
 *  "kein_cookie" | "nicht_vertraut" | "vertraut". Fehler der Pruefung zaehlen
 *  als nicht vertraut (fail-closed). Fuer Server-Komponenten und Routen, die
 *  das Geraet ohne Rechte-Slug pruefen muessen (z. B. Freigabe durch den
 *  anderen Admin). Bumpt last_seen_at nur bei «vertraut». */
export async function pruefeVertrautesGeraet(userId: string): Promise<"kein_cookie" | "nicht_vertraut" | "vertraut"> {
  const cookieStore = await cookies();
  const cookie = cookieStore.get(TRUSTED_DEVICE_COOKIE);
  if (!cookie?.value) return "kein_cookie";

  const admin = createAdminClient();
  const tokenHash = hashToken(cookie.value);
  const { data: trusted, error: rpcErr } = await admin.rpc("is_trusted_device", {
    p_token_hash: tokenHash,
    p_user_id: userId,
  });
  if (rpcErr || trusted !== true) return "nicht_vertraut";

  // last_seen_at bump. Der Supabase-Builder läuft erst bei then/await — ein
  // blosses `void builder` schickte die Abfrage nie ab («Zuletzt gesehen» blieb
  // auf dem Anfragezeitpunkt stehen).
  await admin
    .from("trusted_devices")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("cookie_token_hash", tokenHash)
    .eq("user_id", userId)
    .then(() => undefined, () => undefined);
  return "vertraut";
}

export async function requireTrustedDevice(perm: string): Promise<RequirePermissionOk | RequirePermissionFail> {
  const auth = await requirePermission(perm);
  if (auth.error) return auth;

  const geraet = await pruefeVertrautesGeraet(auth.user.id);
  if (geraet !== "vertraut") {
    return {
      user: null,
      effectiveUserId: null,
      isImpersonating: false,
      error: NextResponse.json(
        {
          success: false,
          error: "device_not_trusted",
          message: geraet === "kein_cookie"
            ? "Dieses Geraet ist nicht als vertraut markiert."
            : "Dieses Geraet ist nicht (mehr) als vertraut markiert.",
        },
        { status: 403 },
      ),
    };
  }

  return {
    user: auth.user,
    effectiveUserId: auth.effectiveUserId,
    isImpersonating: auth.isImpersonating,
    error: null,
  };
}

/** requireAdmin + requireTrustedDevice(perm) — fuer Bereiche, die per
 *  Entscheid NUR Admins offenstehen (z. B. Finanzen Welle 1) und zusaetzlich
 *  ein vertrautes Geraet verlangen. Die
 *  Admin-Schranke haengt so an der echten Rolle, nicht daran, dass keine
 *  Rolle das Recht `perm` bekommt. */
export async function requireAdminTrustedDevice(perm: string): Promise<RequirePermissionOk | RequirePermissionFail> {
  const admin = await requireAdmin();
  if (admin.error) return admin;
  return requireTrustedDevice(perm);
}

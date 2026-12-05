// Ressourcen › Planung als PDF (Leo, 05.12.2026): die ganze Planung zum
// Herunterladen, A4 quer — im selben Aufbau wie das Planungsbrett im FSM
// (components/ressourcen/ressourcen-brett.tsx, helle Ansicht):
//   Kennzahlen → je Location eine Karte (Kopf, Stand, fünf Abschnitte mit
//   Namen als Pillen) → «Gesamtes Personal» → «Wer ist wo».
// Masse aus dem Brett, umgerechnet 1 px = 0.75 pt. Farbe nur mit Bedeutung:
// neutral = Person, gelb = fiktiv, rot = offene Stelle / Lücke.
// Erzeugt mit pdf-lib (wie lib/catering/pdf.ts), reine Funktion ohne
// Datenbank — die Daten lädt lib/ressourcen/planung-daten.ts.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import LOGO_BASE64 from "@/lib/logo-base64";
import { abschnittVon, funktionenVon, funktionLabel } from "./funktionen";
import { stand, type Belegt } from "./stand";

export type PdfHaus = {
  id: string;
  name: string;
  /** PLZ und Ort, leer wenn nicht erfasst. */
  ort: string;
  /** Haus mit alter Speicherung der Koordination (hatKoordination). */
  alt: boolean;
  belegt: Belegt[];
  /** Plätze, falls erfasst. */
  capacity?: number | null;
  /** Offene Aufträge der nächsten 30 Tage. */
  anlaesse?: number;
  /** Fahrzeit ab Büro in Minuten, falls bekannt. */
  fahrtMin?: number | null;
};
export type PdfPerson = { id: string; name: string; inaktiv?: boolean };
export type PlanungPdfDaten = {
  /** In Anzeige-Reihenfolge. */
  haeuser: PdfHaus[];
  personen: PdfPerson[];
  fiktive: PdfPerson[];
  /** Fertig formatiert (Europe/Zurich), z. B. «05.12.2026». */
  standText: string;
};

const A4_QUER: [number, number] = [841.89, 595.28];
const RAND = 36;
const FUSS = 30;
const SPALTEN = 4;
const LUECKE = 9; // gap-3
const INNEN = 9; // px-3
const SCHWARZ = rgb(0.09, 0.09, 0.09);
const GRAU = rgb(0.45, 0.45, 0.45); // text-muted-foreground
const RANDFARBE = rgb(0.86, 0.86, 0.86); // currentColor 14 %
const NEUTRAL = rgb(0.955, 0.955, 0.955); // currentColor 5 %
const ROT = rgb(220 / 255, 38 / 255, 38 / 255);
const ROT_PILLE = rgb(250 / 255, 227 / 255, 227 / 255); // rot 13 % auf weiss
const ROT_BAND = rgb(252 / 255, 238 / 255, 238 / 255); // rot 8 %
const GELB = rgb(245 / 255, 158 / 255, 11 / 255);
const GELB_PILLE = rgb(253 / 255, 236 / 255, 206 / 255); // gelb 20 %
const GELB_BAND = rgb(254 / 255, 243 / 255, 226 / 255); // gelb 12 %
const WEISS = rgb(1, 1, 1);
const ZAHL = new Intl.NumberFormat("de-CH");

/** Text für eine Standard-Schrift (WinAnsi) bereinigen, sonst bricht pdf-lib ab (wie in lib/catering/pdf.ts). */
function sicher(font: PDFFont, text: string): string {
  const erlaubt = new Set(font.getCharacterSet());
  let aus = "";
  for (const ch of text.replace(/[\r\n\t]+/g, " ")) {
    const cp = ch.codePointAt(0) as number;
    if (erlaubt.has(cp)) { aus += ch; continue; }
    const basis = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
    aus += [...basis].every((c) => erlaubt.has(c.codePointAt(0) as number)) && basis ? basis : "?";
  }
  return aus;
}

/** Umbrechen auf eine Breite; ein einzelnes zu langes Wort wird hart geteilt. */
function umbrechen(text: string, font: PDFFont, size: number, breite: number): string[] {
  const zeilen: string[] = [];
  let aktuell = "";
  const passt = (t: string) => font.widthOfTextAtSize(t, size) <= breite;
  for (let wort of text.split(/\s+/).filter(Boolean)) {
    while (!passt(wort) && wort.length > 1) {
      let n = wort.length - 1;
      while (n > 1 && !passt(wort.slice(0, n))) n--;
      if (aktuell) { zeilen.push(aktuell); aktuell = ""; }
      zeilen.push(wort.slice(0, n));
      wort = wort.slice(n);
    }
    const probe = aktuell ? `${aktuell} ${wort}` : wort;
    if (passt(probe)) aktuell = probe;
    else { if (aktuell) zeilen.push(aktuell); aktuell = wort; }
  }
  if (aktuell || zeilen.length === 0) zeilen.push(aktuell);
  return zeilen;
}

/** Auf eine Breite kürzen, mit «…». */
function kuerzen(text: string, font: PDFFont, size: number, breite: number): string {
  // Kleine Toleranz: die Breite kommt oft aus derselben Messung plus/minus Polster.
  if (font.widthOfTextAtSize(text, size) <= breite + 0.05) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > breite) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function dauer(minuten: number): string {
  if (minuten < 60) return `${minuten} Min.`;
  const h = Math.floor(minuten / 60);
  const m = minuten % 60;
  return m ? `${h} Std. ${m} Min.` : `${h} Std.`;
}

type Ton = "neutral" | "gelb" | "rot";
/** Eine Pille (Name im Abschnitt oder im Personal). `zusatz` = Zähler «2×» dahinter. */
type Pille = { text: string; ton: Ton; fett?: boolean; zusatz?: string };
type PillenMass = { size: number; hoehe: number; polster: number; abstand: number; zeile: number };
const PILLE_HAUS: PillenMass = { size: 9, hoehe: 15, polster: 6, abstand: 3, zeile: 18 };
const PILLE_POOL: PillenMass = { size: 10.5, hoehe: 19.5, polster: 9, abstand: 4.5, zeile: 24 };

export async function planungPdf(d: PlanungPdfDaten): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Ressourcenplanung EVENTLINE, Stand ${d.standText}`);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const fett = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo: PDFImage = await doc.embedJpg(Buffer.from(LOGO_BASE64.replace(/^data:image\/\w+;base64,/, ""), "base64"));
  const [B, H] = A4_QUER;
  const breite = B - 2 * RAND;
  const spalte = (breite - (SPALTEN - 1) * LUECKE) / SPALTEN;
  const UNTEN = FUSS + 10;

  const nameVon = new Map<string, string>();
  for (const p of d.personen) nameVon.set(`person:${p.id}`, p.inaktiv ? `${p.name} (inaktiv)` : p.name);
  for (const p of d.fiktive) nameVon.set(`fiktiv:${p.id}`, p.name);
  const inaktiv = new Set(d.personen.filter((p) => p.inaktiv).map((p) => p.id));

  let page: PDFPage = doc.addPage(A4_QUER);
  let y = 0;

  // ─── Zeichen-Helfer ─────────────────────────────────────────────────
  /** Rechteck mit runden Ecken; (x, oben) = linke obere Ecke. */
  function rund(x: number, oben: number, w: number, h: number, r: number, o: { fill?: RGB; rand?: RGB; dicke?: number }) {
    const q = Math.min(r, w / 2, h / 2);
    const pfad = `M ${q} 0 H ${w - q} A ${q} ${q} 0 0 1 ${w} ${q} V ${h - q} A ${q} ${q} 0 0 1 ${w - q} ${h} H ${q} A ${q} ${q} 0 0 1 0 ${h - q} V ${q} A ${q} ${q} 0 0 1 ${q} 0 Z`;
    page.drawSvgPath(pfad, { x, y: oben, color: o.fill, borderColor: o.rand, borderWidth: o.rand ? o.dicke ?? 0.75 : 0 });
  }
  const linie = (x1: number, x2: number, yy: number, farbe: RGB = RANDFARBE, dicke = 0.75) =>
    page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: dicke, color: farbe });
  const text = (t: string, x: number, yy: number, size: number, font: PDFFont, farbe: RGB = SCHWARZ) =>
    page.drawText(t, { x, y: yy, size, font, color: farbe });

  const zusatzGroesse = (m: PillenMass) => m.size - 1.5;
  function pillenBreite(p: Pille, m: PillenMass, max: number): number {
    const f = p.fett ? fett : normal;
    const z = p.zusatz ? normal.widthOfTextAtSize(p.zusatz, zusatzGroesse(m)) + 4.5 : 0;
    return Math.min(max, f.widthOfTextAtSize(p.text, m.size) + z + 2 * m.polster);
  }
  /** Pillen in Zeilen einer Breite verteilen (wie flex-wrap). */
  function pillenZeilen(pillen: Pille[], m: PillenMass, max: number): Pille[][] {
    const zeilen: Pille[][] = [];
    let aktuell: Pille[] = [];
    let belegt = 0;
    for (const p of pillen) {
      const w = pillenBreite(p, m, max);
      if (aktuell.length > 0 && belegt + m.abstand + w > max + 0.01) { zeilen.push(aktuell); aktuell = []; belegt = 0; }
      belegt += (aktuell.length > 0 ? m.abstand : 0) + w;
      aktuell.push(p);
    }
    if (aktuell.length > 0) zeilen.push(aktuell);
    return zeilen;
  }
  /** Eine Zeile Pillen zeichnen; `oben` = Oberkante der Pillen. */
  function zeichnePillen(zeile: Pille[], m: PillenMass, x: number, oben: number, max: number) {
    let cx = x;
    for (const p of zeile) {
      const w = pillenBreite(p, m, max);
      const f = p.fett ? fett : normal;
      rund(cx, oben, w, m.hoehe, m.hoehe / 2, {
        fill: p.ton === "gelb" ? GELB_PILLE : p.ton === "rot" ? ROT_PILLE : p.zusatz ? WEISS : NEUTRAL,
        rand: p.ton === "gelb" ? GELB : p.ton === "rot" ? ROT : RANDFARBE,
      });
      const zb = p.zusatz ? normal.widthOfTextAtSize(p.zusatz, zusatzGroesse(m)) + 4.5 : 0;
      const t = kuerzen(p.text, f, m.size, w - 2 * m.polster - zb);
      const grund = oben - m.hoehe / 2 - m.size * 0.36;
      text(t, cx + m.polster, grund, m.size, f, p.ton === "rot" ? ROT : SCHWARZ);
      if (p.zusatz) text(p.zusatz, cx + w - m.polster - zb + 4.5, grund + 0.5, zusatzGroesse(m), normal, GRAU);
      cx += w + m.abstand;
    }
  }

  /** Kopf einer Seite; gibt die y-Position unter dem Kopf zurück. */
  function kopf(titel: string): number {
    const logoB = 96;
    const logoH = (logo.height / logo.width) * logoB;
    const oben = H - RAND;
    page.drawImage(logo, { x: RAND, y: oben - logoH, width: logoB, height: logoH });
    const t = sicher(fett, titel);
    text(t, RAND + breite - fett.widthOfTextAtSize(t, 16), oben - 14, 16, fett);
    const z = `Stand ${d.standText}`;
    text(z, RAND + breite - normal.widthOfTextAtSize(z, 9), oben - 28, 9, normal, GRAU);
    return oben - Math.max(logoH, 30) - 14;
  }
  function neueSeite(titel: string) {
    page = doc.addPage(A4_QUER);
    y = kopf(titel);
  }

  // ─── Kennzahlen (wie oben auf der Seite) ────────────────────────────
  const staende = new Map(d.haeuser.map((h) => [h.id, stand(h.belegt, inaktiv)]));
  const mitLuecke = d.haeuser.filter((h) => staende.get(h.id)?.rot).length;
  const alleEintraege = d.haeuser.flatMap((h) => h.belegt);
  const offen = alleEintraege.filter((x) => x.art === "offen").length;
  const fiktivBesetzt = alleEintraege.filter((x) => x.art === "fiktiv").length;
  const anlaesseTotal = d.haeuser.reduce((s, h) => s + (h.anlaesse ?? 0), 0);

  y = kopf("Ressourcen · Planung");
  const kennzahlen: { wert: string; text: string; farbe?: RGB }[] = [
    { wert: String(d.haeuser.length), text: "Häuser" },
    { wert: String(mitLuecke), text: `Häuser mit Lücke, ${offen} offene ${offen === 1 ? "Stelle" : "Stellen"}`, farbe: mitLuecke > 0 ? ROT : undefined },
    { wert: String(fiktivBesetzt), text: "Stellen fiktiv besetzt", farbe: fiktivBesetzt > 0 ? GELB : undefined },
    { wert: String(anlaesseTotal), text: "Anlässe in den nächsten 30 Tagen" },
  ];
  kennzahlen.forEach((k, i) => {
    const x = RAND + i * (spalte + LUECKE);
    text(k.wert, x, y - 16, 18, fett, k.farbe ?? SCHWARZ);
    text(sicher(normal, k.text), x, y - 28, 9, normal, GRAU);
  });
  y -= 37;
  linie(RAND, RAND + breite, y);
  // Legende rechts unter den Kennzahlen (im Brett steht sie in der Werkzeugzeile).
  {
    const eintraege: [RGB, string][] = [[rgb(0.72, 0.72, 0.72), "Person"], [GELB, "fiktiv"], [ROT, "offene Stelle"]];
    let x = RAND + breite;
    for (const [farbe, t] of [...eintraege].reverse()) {
      x -= normal.widthOfTextAtSize(t, 9);
      text(t, x, y - 14, 9, normal, GRAU);
      x -= 6.5;
      page.drawCircle({ x, y: y - 11, size: 3.75, color: farbe });
      x -= 12;
    }
  }
  y -= 24;

  // ─── Karten je Location ─────────────────────────────────────────────
  type Abschnitt = { titel: string; anzahl: number; zeilen: Pille[][]; hoehe: number };
  type Karte = { haus: PdfHaus; name: string[]; ortText: string; kopfH: number; abschnitte: Abschnitt[]; hoehe: number };
  const innen = spalte - 2 * INNEN;
  const STAND_H = 18;

  function karteVon(h: PdfHaus): Karte {
    const name = umbrechen(sicher(fett, h.name), fett, 11.25, innen);
    const ortText = kuerzen(sicher(normal, [h.ort, h.fahrtMin != null ? `${dauer(h.fahrtMin)} ab Büro` : null].filter(Boolean).join(" · ") || "Ort nicht erfasst"), normal, 9, innen);
    const kopfH = 7.5 + name.length * 13.5 + 12 + 15 + 7.5;
    const reihenfolge = { person: 0, fiktiv: 1, offen: 2 } as const;
    const abschnitte = funktionenVon(h.alt).map((fn): Abschnitt => {
      const hier = h.belegt
        .filter((x) => abschnittVon(x.funktion, h.alt) === fn)
        .map((x) => ({ art: x.art, name: x.art === "offen" ? "Offene Stelle" : sicher(normal, nameVon.get(`${x.art}:${x.id}`) ?? "Unbekannt") }))
        .sort((a, b) => reihenfolge[a.art] - reihenfolge[b.art] || a.name.localeCompare(b.name, "de-CH"));
      const pillen: Pille[] = hier.map((x) => ({ text: x.name, ton: x.art === "offen" ? "rot" : x.art === "fiktiv" ? "gelb" : "neutral" }));
      const zeilen = pillenZeilen(pillen, PILLE_HAUS, innen);
      // py-2 (6) + Titelzeile (12) + Pillen; Mindesthöhe wie im Brett (3.25rem, Personal 4.25rem).
      const inhalt = 6 + 12 + (zeilen.length > 0 ? 3 + zeilen.length * PILLE_HAUS.zeile - (PILLE_HAUS.zeile - PILLE_HAUS.hoehe) : 0) + 6;
      return { titel: funktionLabel(fn, h.alt).toUpperCase(), anzahl: hier.length, zeilen, hoehe: Math.max(inhalt, fn === "personal" ? 51 : 39) };
    });
    return { haus: h, name, ortText, kopfH, abschnitte, hoehe: kopfH + STAND_H + abschnitte.reduce((s, a) => s + a.hoehe, 0) };
  }

  function zeichneKarte(k: Karte, x: number, oben: number, hoehe: number) {
    const h = k.haus;
    rund(x, oben, spalte, hoehe, 9, { fill: WEISS, rand: RANDFARBE, dicke: 1.5 });
    // Kopf
    let cy = oben - 7.5;
    for (const z of k.name) { cy -= 13.5; text(z, x + INNEN, cy + 3, 11.25, fett); }
    cy -= 12;
    text(k.ortText, x + INNEN, cy + 3, 9, normal, GRAU);
    cy -= 15;
    let cx = x + INNEN;
    const kennzahl = (wert: string, label: string) => {
      text(wert, cx, cy + 3, 10.5, fett);
      cx += fett.widthOfTextAtSize(wert, 10.5) + 3;
      text(label, cx, cy + 3, 9, normal, GRAU);
      cx += normal.widthOfTextAtSize(label, 9) + 9;
    };
    kennzahl(String(h.anlaesse ?? 0), sicher(normal, "Anlässe"));
    if (h.capacity) kennzahl(ZAHL.format(h.capacity).replace(/[’ ]/g, "'"), sicher(normal, "Plätze"));

    // Stand
    let top = oben - k.kopfH;
    const s = staende.get(h.id) ?? { rot: null, gelb: null };
    if (s.rot || s.gelb) page.drawRectangle({ x: x + 0.75, y: top - STAND_H, width: spalte - 1.5, height: STAND_H, color: s.rot ? ROT_BAND : GELB_BAND });
    linie(x, x + spalte, top);
    const grund = top - STAND_H / 2 - 3.2;
    if (s.rot) {
      text(sicher(fett, s.rot), x + INNEN, grund, 9, fett, ROT);
    } else if (s.gelb) {
      text("Besetzt, davon fiktiv", x + INNEN, grund, 9, fett);
    } else {
      // Haken wie das Check-Icon
      const hx = x + INNEN, hy = grund + 3;
      page.drawLine({ start: { x: hx, y: hy }, end: { x: hx + 2.6, y: hy - 2.6 }, thickness: 1, color: GRAU });
      page.drawLine({ start: { x: hx + 2.6, y: hy - 2.6 }, end: { x: hx + 7.5, y: hy + 3 }, thickness: 1, color: GRAU });
      text("Besetzt", hx + 11, grund, 9, normal, GRAU);
    }
    if (s.gelb) text(s.gelb, x + spalte - INNEN - normal.widthOfTextAtSize(s.gelb, 9), grund, 9, normal);
    top -= STAND_H;

    // Abschnitte
    for (const a of k.abschnitte) {
      linie(x, x + spalte, top);
      const titel = sicher(fett, a.titel);
      text(titel, x + INNEN, top - 6 - 8.5, 8.25, fett, GRAU);
      if (a.anzahl > 0) text(String(a.anzahl), x + INNEN + fett.widthOfTextAtSize(titel, 8.25) + 3, top - 6 - 8.5, 8.25, normal, GRAU);
      let po = top - 6 - 12 - 3;
      for (const z of a.zeilen) { zeichnePillen(z, PILLE_HAUS, x + INNEN, po, innen); po -= PILLE_HAUS.zeile; }
      top -= a.hoehe;
    }
  }

  const karten = d.haeuser.map(karteVon);
  if (karten.length === 0) text("Es sind keine Locations erfasst.", RAND, y - 10, 10, normal, GRAU);
  for (let i = 0; i < karten.length; i += SPALTEN) {
    const reihe = karten.slice(i, i + SPALTEN);
    const voll = Math.max(...reihe.map((k) => k.hoehe));
    if (y - voll < UNTEN && i > 0) neueSeite("Ressourcen · Planung");
    // Eine Karte, die höher ist als die Seite, wird unten abgeschnitten statt in die Fusszeile zu laufen.
    const hoehe = Math.min(voll, y - UNTEN);
    reihe.forEach((k, n) => zeichneKarte(k, RAND + n * (spalte + LUECKE), y, Math.max(hoehe, 60)));
    y -= hoehe + LUECKE;
  }

  // ─── Gesamtes Personal (wie der Block unten im Brett) ───────────────
  const einsaetze = (art: "person" | "fiktiv", id: string) =>
    d.haeuser
      .flatMap((h) => h.belegt.filter((x) => x.art === art && x.id === id).map((x) => ({ haus: h.name, rolle: funktionLabel(abschnittVon(x.funktion, h.alt), h.alt) })))
      .sort((a, b) => a.haus.localeCompare(b.haus, "de-CH"));
  const aktive = d.personen.filter((p) => !p.inaktiv);
  const mitZahl = (art: "person" | "fiktiv", liste: PdfPerson[]) =>
    liste.map((p) => ({ p, e: einsaetze(art, p.id) })).sort((a, b) => a.e.length - b.e.length || a.p.name.localeCompare(b.p.name, "de-CH"));
  const personenSortiert = mitZahl("person", aktive);
  const fiktiveSortiert = mitZahl("fiktiv", d.fiktive);

  if (aktive.length + d.fiktive.length > 0) {
    const pb = breite - 2 * INNEN;
    const pZeilen = pillenZeilen(personenSortiert.map(({ p, e }): Pille => ({ text: sicher(fett, p.name), ton: "neutral", fett: e.length === 0, zusatz: `${e.length}×` })), PILLE_POOL, pb);
    const fLabel = "FIKTIV";
    const fEinzug = fett.widthOfTextAtSize(fLabel, 8.25) + 9;
    const fZeilen = pillenZeilen(fiktiveSortiert.map(({ p, e }): Pille => ({ text: sicher(fett, p.name), ton: "gelb", fett: e.length === 0, zusatz: `${e.length}×` })), PILLE_POOL, pb - fEinzug);
    // Zeilen des Blocks: Titel, Personen, dann (mit Trennlinie) die fiktiven.
    type Teil = { art: "titel" | "p" | "f"; zeile?: Pille[]; erste?: boolean; hoehe: number };
    const teile: Teil[] = [{ art: "titel", hoehe: 20 }];
    pZeilen.forEach((z) => teile.push({ art: "p", zeile: z, hoehe: PILLE_POOL.zeile }));
    fZeilen.forEach((z, i) => teile.push({ art: "f", zeile: z, erste: i === 0, hoehe: PILLE_POOL.zeile + (i === 0 ? 7.5 : 0) }));

    let i = 0;
    while (i < teile.length) {
      // So viele Zeilen wie auf die Seite passen in einen Rahmen.
      const platz = y - UNTEN - 2 * INNEN;
      let n = 0, hoehe = 0;
      while (i + n < teile.length && hoehe + teile[i + n].hoehe <= platz) { hoehe += teile[i + n].hoehe; n++; }
      if (n < Math.min(3, teile.length - i)) { neueSeite("Ressourcen · Planung"); continue; }
      rund(RAND, y, breite, hoehe + 2 * INNEN - 3, 9, { fill: WEISS, rand: RANDFARBE, dicke: 1.5 });
      let top = y - INNEN;
      for (const t of teile.slice(i, i + n)) {
        if (t.art === "titel") {
          text("Gesamtes Personal", RAND + INNEN, top - 11, 10.5, fett);
          const zahl = `${aktive.length}${d.fiktive.length > 0 ? ` + ${d.fiktive.length} fiktiv` : ""}`;
          text(zahl, RAND + INNEN + fett.widthOfTextAtSize("Gesamtes Personal", 10.5) + 4.5, top - 11, 10.5, normal, GRAU);
          const hinweis = sicher(normal, "Die Zahl zeigt, in wie vielen Häusern jemand steht.");
          text(hinweis, RAND + breite - INNEN - normal.widthOfTextAtSize(hinweis, 9), top - 11, 9, normal, GRAU);
        } else if (t.art === "p") {
          zeichnePillen(t.zeile ?? [], PILLE_POOL, RAND + INNEN, top, pb);
        } else {
          let o = top;
          if (t.erste) { linie(RAND + INNEN, RAND + breite - INNEN, top - 1.5); o -= 7.5; text(fLabel, RAND + INNEN, o - 13, 8.25, fett, GRAU); }
          zeichnePillen(t.zeile ?? [], PILLE_POOL, RAND + INNEN + fEinzug, o, pb - fEinzug);
        }
        top -= t.hoehe;
      }
      y -= hoehe + 2 * INNEN - 3 + LUECKE;
      i += n;
      if (i < teile.length) neueSeite("Ressourcen · Planung");
    }
  }

  // ─── Wer ist wo (die Liste hinter dem Knopf «Wer ist wo») ───────────
  // Wer am meisten eingeteilt ist, steht oben; inaktive Konten nur, wenn sie noch eingeteilt sind.
  const inaktivEingeteilt = mitZahl("person", d.personen.filter((p) => p.inaktiv)).filter((x) => x.e.length > 0);
  const liste = [
    ...[...personenSortiert, ...inaktivEingeteilt.map((x) => ({ ...x, p: { ...x.p, name: `${x.p.name} (inaktiv)` } }))]
      .sort((a, b) => b.e.length - a.e.length || a.p.name.localeCompare(b.p.name, "de-CH"))
      .map((x) => ({ ...x, fiktiv: false })),
    ...[...fiktiveSortiert].reverse().map((x) => ({ ...x, fiktiv: true })),
  ];
  if (liste.length > 0) {
    const xName = RAND, xZahl = RAND + 205, xWo = RAND + 220;
    const woBreite = RAND + breite - xWo;
    neueSeite("Ressourcen · Wer ist wo");
    for (const p of liste) {
      const wo = p.e.length === 0 ? ["Noch keinem Haus zugeteilt"] : umbrechen(sicher(normal, p.e.map((x) => `${x.haus} (${x.rolle})`).join(" · ")), normal, 10.5, woBreite);
      const name = kuerzen(sicher(normal, p.p.name), normal, 10.5, xZahl - xName - 40);
      const h = wo.length * 13.5 + 6;
      if (y - h < UNTEN) neueSeite("Ressourcen · Wer ist wo");
      linie(RAND, RAND + breite, y);
      const grund = y - 13.5;
      if (p.fiktiv) rund(xName - 3, y - 3, normal.widthOfTextAtSize(name, 10.5) + 6, 14, 3, { fill: GELB_PILLE });
      text(name, xName, grund, 10.5, normal);
      const zahl = `${p.e.length}×`;
      text(zahl, xZahl - fett.widthOfTextAtSize(zahl, 10.5), grund, 10.5, fett);
      wo.forEach((t, i) => text(t, xWo, grund - i * 13.5, 10.5, normal, GRAU));
      y -= h;
    }
  }

  // ─── Fusszeile auf jeder Seite ──────────────────────────────────────
  const seiten = doc.getPages();
  seiten.forEach((p, i) => {
    const links = sicher(normal, `EVENTLINE GmbH  ·  Ressourcenplanung  ·  Stand ${d.standText}`);
    p.drawText(links, { x: RAND, y: FUSS - 8, size: 8, font: normal, color: GRAU });
    const rechts = `Seite ${i + 1} | ${seiten.length}`;
    p.drawText(rechts, { x: RAND + breite - normal.widthOfTextAtSize(rechts, 8), y: FUSS - 8, size: 8, font: normal, color: GRAU });
  });
  return doc.save();
}

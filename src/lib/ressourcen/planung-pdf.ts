// Ressourcen › Planung als PDF (Leo, 05.12.2026): die ganze Planung zum
// Herunterladen. A4 quer.
//   Seite 1 ff.: je Location ein Block mit Stand und den fünf Abschnitten
//                (Büro, Koordination, Teamleiter vor Ort, Personal, Springer)
//   danach:      «Wer ist wo» — je Person, in wie vielen Häusern sie steht
// Farbe nur mit Bedeutung, wie im Brett: rot = Lücke / offene Stelle,
// gelb-braun = fiktive Person. Sonst schwarz auf weiss mit Haarlinien.
// Erzeugt mit pdf-lib (wie lib/catering/pdf.ts), reine Funktion ohne
// Datenbank — die Daten lädt lib/ressourcen/planung-daten.ts.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import LOGO_BASE64 from "@/lib/logo-base64";
import { abschnittVon, funktionenVon, funktionLabel, type Funktion } from "./funktionen";
import { stand, type Belegt } from "./stand";

export type PdfHaus = {
  id: string;
  name: string;
  /** PLZ und Ort, leer wenn nicht erfasst. */
  ort: string;
  /** Haus mit alter Speicherung der Koordination (hatKoordination). */
  alt: boolean;
  belegt: Belegt[];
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
const LUECKE = 16;
const SCHWARZ = rgb(0, 0, 0);
const GRAU = rgb(0.45, 0.44, 0.42);
const ROT = rgb(0.78, 0.12, 0.12);
const BRAUN = rgb(0.68, 0.38, 0.02);
const LINIE = rgb(0.8, 0.8, 0.8);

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

/** Eine Zeile eines Haus-Blocks: Text mit Schrift, Grösse, Farbe und dem Abstand zur nächsten Zeile. */
type Zeile = { text: string; font: PDFFont; size: number; farbe: RGB; hoehe: number };

export async function planungPdf(d: PlanungPdfDaten): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Ressourcenplanung EVENTLINE, Stand ${d.standText}`);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const fett = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo: PDFImage = await doc.embedJpg(Buffer.from(LOGO_BASE64.replace(/^data:image\/\w+;base64,/, ""), "base64"));
  const [B, H] = A4_QUER;
  const breite = B - 2 * RAND;
  const spalte = (breite - (SPALTEN - 1) * LUECKE) / SPALTEN;

  const nameVon = new Map<string, string>();
  for (const p of d.personen) nameVon.set(`person:${p.id}`, p.inaktiv ? `${p.name} (inaktiv)` : p.name);
  for (const p of d.fiktive) nameVon.set(`fiktiv:${p.id}`, p.name);
  const inaktiv = new Set(d.personen.filter((p) => p.inaktiv).map((p) => p.id));

  let page: PDFPage = doc.addPage(A4_QUER);
  let y = 0;

  /** Kopf einer Seite; gibt die y-Position unter dem Kopf zurück. */
  function kopf(titel: string, zusatz: string): number {
    const logoB = 96;
    const logoH = (logo.height / logo.width) * logoB;
    const oben = H - RAND;
    page.drawImage(logo, { x: RAND, y: oben - logoH, width: logoB, height: logoH });
    const t = sicher(fett, titel);
    page.drawText(t, { x: RAND + breite - fett.widthOfTextAtSize(t, 16), y: oben - 14, size: 16, font: fett, color: SCHWARZ });
    const z = sicher(normal, zusatz);
    page.drawText(z, { x: RAND + breite - normal.widthOfTextAtSize(z, 9), y: oben - 28, size: 9, font: normal, color: GRAU });
    const unter = oben - Math.max(logoH, 30) - 8;
    page.drawLine({ start: { x: RAND, y: unter }, end: { x: RAND + breite, y: unter }, thickness: 0.8, color: SCHWARZ });
    return unter - 14;
  }

  // ─── Kennzahlen ─────────────────────────────────────────────────────
  const staende = new Map(d.haeuser.map((h) => [h.id, stand(h.belegt, inaktiv)]));
  const mitLuecke = d.haeuser.filter((h) => staende.get(h.id)?.rot).length;
  const alleEintraege = d.haeuser.flatMap((h) => h.belegt);
  const offen = alleEintraege.filter((x) => x.art === "offen").length;
  const fiktivBesetzt = alleEintraege.filter((x) => x.art === "fiktiv").length;
  const zusatz = `Stand ${d.standText}`;
  y = kopf("Ressourcenplanung", zusatz);
  const kennzahlen = [
    `${d.haeuser.length} ${d.haeuser.length === 1 ? "Haus" : "Häuser"}`,
    `${mitLuecke} mit Lücke`,
    `${offen} offene ${offen === 1 ? "Stelle" : "Stellen"}`,
    `${fiktivBesetzt} fiktiv besetzt`,
  ].join("   ·   ");
  page.drawText(sicher(normal, kennzahlen), { x: RAND, y, size: 9.5, font: normal, color: SCHWARZ });
  const legende = "rot = Lücke oder offene Stelle   ·   braun = fiktive Person";
  page.drawText(sicher(normal, legende), { x: RAND + breite - normal.widthOfTextAtSize(legende, 8), y, size: 8, font: normal, color: GRAU });
  y -= 18;

  // ─── Haus-Blöcke ────────────────────────────────────────────────────
  /** Zeilen eines Hauses. `kompakt`: Namen eines Abschnitts mit Komma hintereinander statt untereinander. */
  function zeilenVon(h: PdfHaus, kompakt: boolean): Zeile[] {
    const z: Zeile[] = [];
    for (const t of umbrechen(sicher(fett, h.name), fett, 10.5, spalte)) z.push({ text: t, font: fett, size: 10.5, farbe: SCHWARZ, hoehe: 13 });
    z.push({ text: sicher(normal, h.ort || "Ort nicht erfasst"), font: normal, size: 8, farbe: GRAU, hoehe: 10.5 });
    const s = staende.get(h.id) ?? { rot: null, gelb: null };
    const standText = s.rot ?? (s.gelb ? `Besetzt, davon ${s.gelb}` : "Besetzt");
    z.push({ text: sicher(fett, standText), font: s.rot ? fett : normal, size: 8, farbe: s.rot ? ROT : s.gelb ? BRAUN : GRAU, hoehe: 15 });

    const reihenfolge = { person: 0, fiktiv: 1, offen: 2 } as const;
    for (const fn of funktionenVon(h.alt)) {
      const hier = h.belegt
        .filter((x) => abschnittVon(x.funktion, h.alt) === fn)
        .map((x) => ({ art: x.art, name: x.art === "offen" ? "Offene Stelle" : nameVon.get(`${x.art}:${x.id}`) ?? "Unbekannt" }))
        .sort((a, b) => reihenfolge[a.art] - reihenfolge[b.art] || a.name.localeCompare(b.name, "de-CH"));
      z.push({ text: sicher(fett, funktionLabel(fn as Funktion, h.alt).toUpperCase()), font: fett, size: 6.5, farbe: GRAU, hoehe: 10.5 });
      if (hier.length === 0) {
        z.push({ text: "–", font: normal, size: 9, farbe: GRAU, hoehe: 15 });
        continue;
      }
      if (kompakt) {
        const text = hier.map((x) => (x.art === "fiktiv" ? `${x.name} (fiktiv)` : x.name)).join(", ");
        const teile = umbrechen(sicher(normal, text), normal, 8.5, spalte);
        teile.forEach((t, i) => z.push({ text: t, font: normal, size: 8.5, farbe: SCHWARZ, hoehe: i === teile.length - 1 ? 15 : 10.5 }));
        continue;
      }
      hier.forEach((x, i) => {
        const text = x.art === "fiktiv" ? `${x.name} (fiktiv)` : x.name;
        const farbe = x.art === "offen" ? ROT : x.art === "fiktiv" ? BRAUN : SCHWARZ;
        const teile = umbrechen(sicher(normal, text), normal, 9, spalte);
        teile.forEach((t, j) => {
          const letzte = i === hier.length - 1 && j === teile.length - 1;
          z.push({ text: t, font: normal, size: 9, farbe, hoehe: letzte ? 15 : 11.5 });
        });
      });
    }
    return z;
  }
  const hoeheVon = (z: Zeile[]) => 10 + z.reduce((s, x) => s + x.hoehe, 0);

  // Höhe, die ein Block auf einer Folgeseite höchstens haben darf.
  const maxBlock = H - RAND - 60 - FUSS - RAND;
  const bloecke = d.haeuser.map((h) => {
    const lang = zeilenVon(h, false);
    return hoeheVon(lang) <= maxBlock ? lang : zeilenVon(h, true);
  });

  if (d.haeuser.length === 0) {
    page.drawText("Es sind keine Locations erfasst.", { x: RAND, y: y - 10, size: 10, font: normal, color: GRAU });
  }
  for (let i = 0; i < bloecke.length; i += SPALTEN) {
    const reihe = bloecke.slice(i, i + SPALTEN);
    const hoehe = Math.max(...reihe.map(hoeheVon));
    if (y - hoehe < FUSS + RAND - 6 && i > 0) {
      page = doc.addPage(A4_QUER);
      y = kopf("Ressourcenplanung", zusatz);
    }
    reihe.forEach((zeilen, k) => {
      const x = RAND + k * (spalte + LUECKE);
      page.drawLine({ start: { x, y }, end: { x: x + spalte, y }, thickness: 0.8, color: SCHWARZ });
      let cy = y - 10;
      for (const z of zeilen) {
        if (cy - z.size < FUSS + 8) break; // Schutz: nie in die Fusszeile schreiben
        cy -= z.size;
        page.drawText(z.text, { x, y: cy, size: z.size, font: z.font, color: z.farbe });
        cy -= z.hoehe - z.size;
      }
    });
    y -= hoehe + 12;
  }

  // ─── Wer ist wo ─────────────────────────────────────────────────────
  const einsaetze = (art: "person" | "fiktiv", id: string) =>
    d.haeuser
      .flatMap((h) => h.belegt.filter((x) => x.art === art && x.id === id).map((x) => `${h.name} (${funktionLabel(abschnittVon(x.funktion, h.alt), h.alt)})`))
      .sort((a, b) => a.localeCompare(b, "de-CH"));
  const leute = [
    ...d.personen.map((p) => ({ name: p.inaktiv ? `${p.name} (inaktiv)` : p.name, fiktiv: false, wo: einsaetze("person", p.id), inaktiv: !!p.inaktiv })),
    ...d.fiktive.map((p) => ({ name: `${p.name} (fiktiv)`, fiktiv: true, wo: einsaetze("fiktiv", p.id), inaktiv: false })),
  ]
    // Inaktive Konten nur zeigen, wenn sie noch eingeteilt sind (wie im Brett).
    .filter((p) => !p.inaktiv || p.wo.length > 0)
    .sort((a, b) => Number(a.fiktiv) - Number(b.fiktiv) || a.name.localeCompare(b.name, "de-CH"));

  if (leute.length > 0) {
    const xName = RAND, xZahl = RAND + 190, xWo = RAND + 240;
    const woBreite = RAND + breite - xWo;
    const tabellenKopf = () => {
      page = doc.addPage(A4_QUER);
      y = kopf("Wer ist wo", zusatz);
      for (const [t, x] of [["Person", xName], ["Häuser", xZahl], ["Einsätze", xWo]] as const) {
        page.drawText(sicher(fett, t.toUpperCase()), { x, y, size: 6.5, font: fett, color: GRAU });
      }
      y -= 6;
      page.drawLine({ start: { x: RAND, y }, end: { x: RAND + breite, y }, thickness: 0.5, color: LINIE });
    };
    tabellenKopf();
    for (const p of leute) {
      const wo = p.wo.length === 0 ? ["Noch keinem Haus zugeteilt"] : umbrechen(sicher(normal, p.wo.join("  ·  ")), normal, 9, woBreite);
      const namen = umbrechen(sicher(normal, p.name), normal, 9, xZahl - xName - 10);
      const zeilen = Math.max(wo.length, namen.length);
      const h = zeilen * 11.5 + 7;
      if (y - h < FUSS + RAND - 6) tabellenKopf();
      const oben = y - 13;
      namen.forEach((t, i) => page.drawText(t, { x: xName, y: oben - i * 11.5, size: 9, font: p.wo.length === 0 ? fett : normal, color: p.fiktiv ? BRAUN : SCHWARZ }));
      page.drawText(`${p.wo.length}×`, { x: xZahl, y: oben, size: 9, font: fett, color: SCHWARZ });
      wo.forEach((t, i) => page.drawText(t, { x: xWo, y: oben - i * 11.5, size: 9, font: normal, color: p.wo.length === 0 ? GRAU : SCHWARZ }));
      y -= h;
      page.drawLine({ start: { x: RAND, y }, end: { x: RAND + breite, y }, thickness: 0.5, color: LINIE });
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

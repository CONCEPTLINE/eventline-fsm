import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { planungPdf, type PdfHaus, type PlanungPdfDaten } from "./planung-pdf";

const person = (n: number) => ({ id: `p${n}`, name: `Person ${n}` });
const haus = (n: number, o: Partial<PdfHaus> = {}): PdfHaus => ({ id: `h${n}`, name: `Haus ${n}`, ort: "4000 Basel", alt: false, belegt: [], ...o });
const daten = (o: Partial<PlanungPdfDaten> = {}): PlanungPdfDaten => ({ haeuser: [], personen: [], fiktive: [], standText: "05.12.2026", ...o });
const seiten = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPageCount();

describe("planungPdf", () => {
  it("erzeugt auch ohne Daten ein gültiges PDF mit einer Seite", async () => {
    const bytes = await planungPdf(daten());
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(await seiten(bytes)).toBe(1);
  });

  it("zeigt Häuser und danach «Wer ist wo» auf einer eigenen Seite", async () => {
    const bytes = await planungPdf(daten({
      haeuser: [
        haus(1, { name: "Barakuba", alt: true, belegt: [{ art: "person", id: "p1", funktion: "betriebsleitung" }, { art: "offen", id: "s1", funktion: "springer" }] }),
        haus(2, { belegt: [{ art: "fiktiv", id: "f1", funktion: "koordination" }, { art: "person", id: "p2", funktion: "personal" }] }),
      ],
      personen: [person(1), person(2), { id: "p3", name: "Alt Inaktiv", inaktiv: true }],
      fiktive: [{ id: "f1", name: "Techniker 1" }],
    }));
    expect(await seiten(bytes)).toBe(2);
  });

  it("bricht bei vielen Häusern auf weitere Seiten um", async () => {
    const haeuser = Array.from({ length: 50 }, (_, i) => haus(i, { belegt: [{ art: "person", id: "p1", funktion: "personal" }, { art: "person", id: "p2", funktion: "geschaeftsleitung" }] }));
    const n = await seiten(await planungPdf(daten({ haeuser, personen: [person(1), person(2)] })));
    expect(n).toBeGreaterThan(3);
  });

  it("verkraftet Sonderzeichen, überlange Namen und sehr viele Personen in einem Haus", async () => {
    const personen = Array.from({ length: 120 }, (_, i) => person(i));
    const bytes = await planungPdf(daten({
      haeuser: [haus(1, {
        name: "Dvořák-Saal «Überlang» " + "Kulturzentrumsveranstaltungshalle".repeat(3),
        belegt: personen.map((p) => ({ art: "person" as const, id: p.id, funktion: "personal" as const })),
      })],
      personen: [...personen, { id: "x", name: "Łukasz 🎭 Nowak\nZeile" }],
    }));
    expect(await seiten(bytes)).toBeGreaterThanOrEqual(2);
  });
});

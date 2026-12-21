/**
 * MESURE TEMPORAIRE (non commitée) — fidélité d'aller-retour PDF → DOCX → PDF
 * sur les fixtures réelles : compare le texte extrait avant/après.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { convertPdfToOffice, convertOfficeToPdf } from "../../src/convert/office-headless";
import { extractPlainText } from "../../src/parse/structured-text";

const DIR = "/home/rony/Téléchargements/pdfs";

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function words(text: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const w of normalize(text).split(" ")) {
    if (!w) continue;
    map.set(w, (map.get(w) ?? 0) + 1);
  }
  return map;
}

describe("PDF → DOCX → PDF round-trip text fidelity", () => {
  it("reports word-level loss per fixture", async () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".pdf"));
    for (const file of files) {
      const bytes = new Uint8Array(readFileSync(join(DIR, file)));
      try {
        const before = (await extractPlainText(bytes)).map((p) => p.text).join(" ");
        const docx = await convertPdfToOffice(bytes, "docx");
        const back = await convertOfficeToPdf(docx, "docx");
        const after = (await extractPlainText(back)).map((p) => p.text).join(" ");

        const a = words(before);
        const b = words(after);
        let missing = 0;
        let total = 0;
        for (const [w, n] of a) {
          total += n;
          const kept = b.get(w) ?? 0;
          if (kept < n) missing += n - kept;
        }
        const pct = total === 0 ? 100 : ((total - missing) / total) * 100;
        // eslint-disable-next-line no-console
        console.log(
          `[roundtrip] ${file} :: before=${total}w after=${[...b.values()].reduce((x, y) => x + y, 0)}w kept=${pct.toFixed(2)}%`,
        );
      } catch (err) {
        // eslint-disable-next-line no-console
        console.log(`[roundtrip] ${file} :: ERR(${(err as Error).message.slice(0, 80)})`);
      }
    }
    expect(files.length).toBeGreaterThan(0);
  }, 900_000);
});

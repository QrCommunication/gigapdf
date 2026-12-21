import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { convertPdfToOffice, convertOfficeToPdf } from "../../src/convert/office-headless";
import { extractPlainText } from "../../src/parse/structured-text";

const DIR = "/home/rony/Téléchargements/pdfs";

/** Multiset de caractères, sans espaces ni casse. */
function charBag(text: string): Map<string, number> {
  const bag = new Map<string, number>();
  for (const ch of text.toLowerCase()) {
    if (/\s/.test(ch)) continue;
    bag.set(ch, (bag.get(ch) ?? 0) + 1);
  }
  return bag;
}

describe("round-trip: content vs order", () => {
  it("reports character-multiset preservation", async () => {
    for (const file of readdirSync(DIR).filter((f) => f.endsWith(".pdf"))) {
      const bytes = new Uint8Array(readFileSync(join(DIR, file)));
      try {
        const before = (await extractPlainText(bytes)).map((p) => p.text).join("");
        const docx = await convertPdfToOffice(bytes, "docx");
        const back = await convertOfficeToPdf(docx, "docx");
        const after = (await extractPlainText(back)).map((p) => p.text).join("");
        const a = charBag(before);
        const b = charBag(after);
        let total = 0;
        let kept = 0;
        for (const [ch, n] of a) {
          total += n;
          kept += Math.min(n, b.get(ch) ?? 0);
        }
        const pct = total === 0 ? 100 : (kept / total) * 100;
        console.log(
          `[chars] ${file} :: before=${total} after=${[...b.values()].reduce((x, y) => x + y, 0)} content=${pct.toFixed(2)}%`,
        );
      } catch (err) {
        console.log(`[chars] ${file} :: ERR(${(err as Error).message.slice(0, 70)})`);
      }
    }
    expect(true).toBe(true);
  }, 900_000);
});

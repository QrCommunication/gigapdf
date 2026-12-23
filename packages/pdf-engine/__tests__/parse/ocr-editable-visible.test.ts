/**
 * Real-engine visibility proof for the editable-OCR pipeline.
 *
 * Builds a synthetic "scan" (an image-only page whose pixels are dark word blocks
 * on white), runs `makeEditableOcrPdf` with a STUBBED OCR client returning known
 * word boxes, then asserts on the exported PDF that the recognized text is:
 *   - REAL VISIBLE text: `textElements` report `renderingMode 0` (fill), a resolved
 *     embedded font (`fontId`), and the rendered page shows dark glyph pixels AND
 *     reconstructed light background inside the word region;
 *   - Unicode-extractable: `extractPlainText` finds the words;
 *   - placed with VISIBLE metrics: the em-box fits the bbox height, descenders stay
 *     inside the patch, and a too-wide run is shrunk to fit the bbox width.
 *
 * The invisible `addTextLayer` path (renderingMode 3) and the old invisible-style
 * placement (baseline at bbox bottom, size 0.9·h, no horizontal fit) fail these
 * assertions — this is the RED proof of the reviewed defects.
 */
import { describe, it, expect, vi } from "vitest";
import type { NativeOcrWord } from "../../src/ocr-engine";

const hoisted = vi.hoisted(() => ({
  // Image-pixel word boxes (top-left origin) for a 600×800 pt page at dpi 144
  // (scale 2 → 1200×1600 px). Two words on line 1, one on line 2.
  words: [
    { text: "Bonjour", x: 200, y: 200, w: 240, h: 48, confidence: 0.9, model: "latin" },
    { text: "monde", x: 460, y: 204, w: 180, h: 48, confidence: 0.9, model: "latin" },
    { text: "Seconde", x: 200, y: 320, w: 220, h: 48, confidence: 0.9, model: "latin" },
  ] as NativeOcrWord[],
}));

// Stub ONLY the OCR client; the WASM engine, structured-text and geometry stay real.
vi.mock("../../src/ocr-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/ocr-engine")>();
  return { ...actual, getOcrWords: vi.fn(async () => hoisted.words) };
});

import { getEngine } from "../../src/wasm";
import { synthesizeAxisAlignedRasterPatch } from "../../src/render/raster-patch";
import { getOcrWords } from "../../src/ocr-engine";
import { makeEditableOcrPdf } from "../../src/parse/ocr-editable";
import { extractPlainText } from "../../src/parse/structured-text";
import { ocrWordToPdfBox, type OcrWordBox } from "../../src/parse/ocr-blocks";
import type { PdfPlacementContext } from "../../src/parse/ocr-searchable";

const ctx: PdfPlacementContext = {
  imageWidth: 1200,
  imageHeight: 1600,
  pageWidth: 600,
  pageHeight: 800,
  rotation: 0,
};

// Real Liberation Sans hhea metrics (unitsPerEm 2048).
const EM = 1854 / 2048 + 434 / 2048;

/** Build an image-only "scan": white page with a dark block per word box. */
async function buildScan(words: NativeOcrWord[], formRule = false): Promise<Uint8Array> {
  const giga = await getEngine();
  const seed = giga.open(giga.txtToPdf("seed"));
  seed.addPage(600, 800, 1);
  seed.addRectangle(2, 0, 0, 600, 800, null, 0xffffff, 0, 1);
  if (formRule) {
    const box = ocrWordToPdfBox(
      { left: words[0]!.x, top: words[0]!.y, width: words[0]!.w, height: words[0]!.h } as OcrWordBox,
      ctx,
    );
    seed.addRectangle(2, 0, box.y + box.h / 2 - 1, 600, 2, null, 0x0000ff, 0, 1);
  }
  for (const w of words) {
    const box = ocrWordToPdfBox(
      { left: w.x, top: w.y, width: w.w, height: w.h } as OcrWordBox,
      ctx
    );
    // Glyph-like strokes rather than one solid block: a solid block is a graphic
    // zone, which the patch safety gates refuse (D5).
    for (let x = box.x + 3; x < box.x + box.w - 2; x += 10) {
      seed.addRectangle(2, x, box.y + 3, 2, box.h - 6, null, 0x000000, 0, 1);
    }
  }
  const png = seed.renderPage(2, 2);
  seed.close();

  const scan = giga.open(giga.txtToPdf("seed"));
  scan.addPage(600, 800, 1);
  scan.addImage(2, png, 0, 0, 600, 800, 1);
  scan.deletePage(1);
  const bytes = scan.save();
  scan.close();
  return bytes;
}

describe("synthesizeAxisAlignedRasterPatch", () => {
  it("does not drag noisy side profiles into a long horizontal text line", () => {
    const width = 64;
    const height = 32;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    for (let y = 8; y < 24; y++) {
      for (const x of [2, 61]) {
        const index = (y * width + x) * 4;
        rgba[index] = 0;
        rgba[index + 1] = 0;
        rgba[index + 2] = 0;
      }
    }
    const patch = synthesizeAxisAlignedRasterPatch(rgba, width, height, 4, 8, 56, 16);
    for (let i = 0; i < patch.length; i += 4) {
      expect([...patch.subarray(i, i + 3)]).toEqual([255, 255, 255]);
    }
  });
  it("does not restore sparse ascender or descender pixels as a form rule", () => {
    const width = 64;
    const height = 32;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    for (let x = 20; x < 23; x++) {
      const index = (12 * width + x) * 4;
      rgba[index] = 0;
      rgba[index + 1] = 0;
      rgba[index + 2] = 0;
    }
    const patch = synthesizeAxisAlignedRasterPatch(rgba, width, height, 4, 8, 56, 16);
    for (let i = 0; i < patch.length; i += 4) {
      expect([...patch.subarray(i, i + 3)]).toEqual([255, 255, 255]);
    }
  });
});

describe("makeEditableOcrPdf — real-engine visible text", () => {
  it("exports REAL VISIBLE, Unicode-extractable text with descenders inside the patch", async () => {
    vi.mocked(getOcrWords).mockResolvedValue(hoisted.words);
    const scanBytes = await buildScan(hoisted.words);

    const before = await extractPlainText(scanBytes);
    expect((before[0]?.text ?? "").trim()).toBe("");

    const result = await makeEditableOcrPdf(scanBytes, { dpi: 144 });
    expect(result.status).toBe("ok");
    expect(result.pagesProcessed).toBe(1);
    expect(result.wordsAdded).toBe(3);
    expect(result.masksAdded).toBe(2);

    const giga = await getEngine();
    const out = giga.open(result.bytes);
    const elements = out.textElements(1);
    const byText = new Map(elements.map((e) => [e.text, e]));

    for (const w of hoisted.words) {
      const el = byText.get(w.text);
      expect(el, `missing visible run for "${w.text}"`).toBeDefined();
      expect(el!.renderingMode).toBe(0);
      expect(el!.fontResolved).toBe(true);
      expect(el!.fontId).toBeTruthy();
      // VISIBLE metric fit: bbox height 48 px × 0.5 = 24 pt → fontSize = 24 / EM.
      expect(el!.fontSize).toBeCloseTo(24 / EM, 1);
    }

    // Finding (2): descenders stay INSIDE the patch. "Bonjour" has a 'j' descender;
    // its run bbox bottom (el.y) must not fall below the word bbox bottom (676 pt).
    const bonjour = byText.get("Bonjour")!;
    const bboxBottomPdf = 800 - (200 + 48) * 0.5; // 676
    expect(bonjour.y).toBeGreaterThanOrEqual(bboxBottomPdf - 0.5);
    out.close();

    const after = await extractPlainText(result.bytes);
    const text = after[0]?.text ?? "";
    expect(text).toContain("Bonjour");
    expect(text).toContain("monde");
    expect(text).toContain("Seconde");

    // Pixel proof of visibility inside the "Bonjour" word region (200..440 × 200..248).
    const out2 = giga.open(result.bytes);
    const png = out2.renderPage(1, 2);
    out2.close();
    const decoded = giga.decodePng(png);
    expect(decoded).toBeTruthy();
    const { width, rgba } = decoded!;
    let dark = 0;
    let light = 0;
    for (let py = 200; py < 248; py++) {
      for (let px = 200; px < 440; px++) {
        const idx = (py * width + px) * 4;
        const lum = 0.299 * rgba[idx]! + 0.587 * rgba[idx + 1]! + 0.114 * rgba[idx + 2]!;
        if (lum < 128) dark++;
        else if (lum > 200) light++;
      }
    }
    expect(dark).toBeGreaterThan(50);
    expect(light).toBeGreaterThan(50);
  }, 120_000);

  it("preserves a scanned form rule behind the generated editable OCR text", async () => {
    vi.mocked(getOcrWords).mockResolvedValue(hoisted.words);
    const scanBytes = await buildScan(hoisted.words, true);
    const result = await makeEditableOcrPdf(scanBytes, { dpi: 144 });
    expect(result.status).toBe("ok");

    const giga = await getEngine();
    const out = giga.open(result.bytes);
    const png = out.renderPage(1, 2);
    out.close();
    const decoded = giga.decodePng(png)!;
    let bluePixels = 0;
    for (let py = 195; py < 260; py++) {
      for (let px = 200; px < 640; px++) {
        const index = (py * decoded.width + px) * 4;
        if (
          decoded.rgba[index + 2]! > 180 &&
          decoded.rgba[index]! < 80 &&
          decoded.rgba[index + 1]! < 80
        ) {
          bluePixels++;
        }
      }
    }
    expect(bluePixels).toBeGreaterThan(20);
  }, 120_000);

  it("shrinks a mildly too-wide run to fit the word bbox width (no horizontal overflow)", async () => {
    // 10 'W' glyphs in a 380 px (190 pt) box: at the vertical-fit size the run
    // would be ~203 pt wide, so the visible placement shrinks the font until the
    // advance fits — while staying above MIN_REPLACEMENT_SIZE_RATIO.
    const wide: NativeOcrWord[] = [
      { text: "WWWWWWWWWW", x: 200, y: 200, w: 380, h: 48, confidence: 0.9, model: "latin" },
    ];
    vi.mocked(getOcrWords).mockResolvedValue(wide);
    const scanBytes = await buildScan(wide);

    const result = await makeEditableOcrPdf(scanBytes, { dpi: 144 });
    expect(result.status).toBe("ok");
    expect(result.wordsAdded).toBe(1);

    const giga = await getEngine();
    const out = giga.open(result.bytes);
    const el = out.textElements(1).find((e) => e.text === "WWWWWWWWWW");
    expect(el).toBeDefined();
    expect(el!.renderingMode).toBe(0);
    const wPt = 380 * 0.5; // 190 pt
    // The run advance fits the bbox width (engine width == helveticaWidth, exact).
    expect(el!.width).toBeLessThanOrEqual(wPt + 1);
    // Shrunk below the vertical-fit size (24 / EM ≈ 21.48).
    expect(el!.fontSize).toBeLessThan(24 / EM - 1);
    out.close();
  }, 120_000);

  it("refuses a run that could only be drawn far smaller than the scanned glyphs", async () => {
    // 10 'W' glyphs in a narrow 120 px (60 pt) box: at the vertical-fit size the
    // run would be ~203 pt wide, so fitting it would draw the replacement at ~30 %
    // of the scanned glyph height — visibly smaller than the text it replaces.
    // The line is left as scanned pixels instead of being damaged.
    const narrow: NativeOcrWord[] = [
      { text: "WWWWWWWWWW", x: 200, y: 200, w: 120, h: 48, confidence: 0.9, model: "latin" },
    ];
    vi.mocked(getOcrWords).mockResolvedValue(narrow);
    const scanBytes = await buildScan(narrow);

    const result = await makeEditableOcrPdf(scanBytes, { dpi: 144 });
    expect(result.status).toBe("noop");
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(result.linesSkipped).toBe(1);
  }, 120_000);
});

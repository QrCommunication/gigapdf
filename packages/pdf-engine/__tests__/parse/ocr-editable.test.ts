/**
 * Tests for the editable-OCR pipeline (reconstruct the scan background + lay REAL VISIBLE text).
 *
 *  - `sampleBackgroundColor` / `sampleInkColor` / `samplePageBackground` (pure) are
 *    tested with inline RGBA fixtures.
 *  - `ocrWordToVisiblePlacement` (pure) is tested for metric-based vertical fit,
 *    conservative horizontal fit and rotation mapping.
 *  - The no-op path (a PDF that already has text) is tested against a fixture.
 *  - The patch-before-text ordering, VISIBLE text wiring, font-coverage guard,
 *    dark-image reconstruction, no-renderable-line no-op and atomic rollback are
 *    tested with a fully mocked engine.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { loadFixture, SIMPLE_PDF } from "../helpers";
import {
  ocrWordToVisiblePlacement,
  type PdfPlacementContext,
} from "../../src/parse/ocr-searchable";

// Real metrics of the bundled Liberation Sans Regular face (hhea, unitsPerEm 2048).
const ASC = 1854 / 2048;
const DESC = 434 / 2048;
const EM = ASC + DESC;

// ── sampleBackgroundColor (pure) ─────────────────────────────────────────────

describe("sampleBackgroundColor", () => {
  function makeImage(
    width: number,
    height: number,
    bg: [number, number, number, number]
  ): { width: number; height: number; rgba: Uint8Array } {
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = bg[0];
      rgba[i * 4 + 1] = bg[1];
      rgba[i * 4 + 2] = bg[2];
      rgba[i * 4 + 3] = bg[3];
    }
    return { width, height, rgba };
  }

  function fillRect(
    img: { width: number; rgba: Uint8Array },
    rect: { left: number; top: number; width: number; height: number },
    color: [number, number, number, number]
  ): void {
    for (let py = rect.top; py < rect.top + rect.height; py++) {
      for (let px = rect.left; px < rect.left + rect.width; px++) {
        const idx = (py * img.width + px) * 4;
        img.rgba[idx] = color[0];
        img.rgba[idx + 1] = color[1];
        img.rgba[idx + 2] = color[2];
        img.rgba[idx + 3] = color[3];
      }
    }
  }

  it("returns the uniform background colour of the surrounding ring", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0xf0, 0xe0, 0xd0, 255]);
    fillRect(img, { left: 12, top: 12, width: 16, height: 16 }, [0x10, 0x10, 0x10, 255]);
    const color = sampleBackgroundColor(img, { left: 12, top: 12, width: 16, height: 16 });
    expect(color).toBe(0xf0e0d0);
  });

  it("ignores the rect interior (glyphs do not pollute the estimate)", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0x00, 0x00, 0x00, 255]);
    fillRect(img, { left: 8, top: 8, width: 24, height: 24 }, [0xff, 0xff, 0xff, 255]);
    fillRect(img, { left: 12, top: 12, width: 16, height: 16 }, [0x00, 0x00, 0x00, 255]);
    const color = sampleBackgroundColor(img, { left: 12, top: 12, width: 16, height: 16 }, 2);
    expect(color).toBe(0xffffff);
  });

  it("returns null when the ring has no opaque pixels (rect flush to the edge)", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(20, 20, [0xab, 0xcd, 0xef, 255]);
    const color = sampleBackgroundColor(img, { left: 0, top: 0, width: 20, height: 20 });
    expect(color).toBeNull();
  });

  it("returns null when the surrounding ring is fully transparent", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0xff, 0xff, 0xff, 0]);
    const color = sampleBackgroundColor(img, { left: 12, top: 12, width: 16, height: 16 });
    expect(color).toBeNull();
  });

  it("returns null on a malformed image (rgba shorter than width*height*4)", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const bad = { width: 10, height: 10, rgba: new Uint8Array(8) };
    expect(sampleBackgroundColor(bad, { left: 2, top: 2, width: 4, height: 4 })).toBeNull();
  });

  it("takes the per-channel median across a noisy ring", async () => {
    const { sampleBackgroundColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [100, 100, 100, 255]);
    fillRect(img, { left: 8, top: 8, width: 2, height: 2 }, [250, 0, 250, 255]);
    const color = sampleBackgroundColor(img, { left: 12, top: 12, width: 16, height: 16 }, 3);
    expect(color).toBe(0x646464);
  });
});

// ── sampleInkColor (pure) ────────────────────────────────────────────────────

describe("sampleInkColor", () => {
  function makeImage(
    width: number,
    height: number,
    bg: [number, number, number, number]
  ): { width: number; height: number; rgba: Uint8Array } {
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = bg[0];
      rgba[i * 4 + 1] = bg[1];
      rgba[i * 4 + 2] = bg[2];
      rgba[i * 4 + 3] = bg[3];
    }
    return { width, height, rgba };
  }

  function fillRect(
    img: { width: number; rgba: Uint8Array },
    rect: { left: number; top: number; width: number; height: number },
    color: [number, number, number, number]
  ): void {
    for (let py = rect.top; py < rect.top + rect.height; py++) {
      for (let px = rect.left; px < rect.left + rect.width; px++) {
        const idx = (py * img.width + px) * 4;
        img.rgba[idx] = color[0];
        img.rgba[idx + 1] = color[1];
        img.rgba[idx + 2] = color[2];
        img.rgba[idx + 3] = color[3];
      }
    }
  }

  const rect = { left: 10, top: 10, width: 20, height: 20 };

  it("returns the dark glyph colour for dark-on-light scans", async () => {
    const { sampleInkColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0xff, 0xff, 0xff, 255]);
    fillRect(img, rect, [0x10, 0x10, 0x10, 255]);
    expect(sampleInkColor(img, rect, 0xffffff)).toBe(0x101010);
  });

  it("returns the light glyph colour for light-on-dark scans (contrast, not luminance)", async () => {
    const { sampleInkColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0x00, 0x00, 0x00, 255]);
    fillRect(img, rect, [0xf0, 0xf0, 0xf0, 255]);
    expect(sampleInkColor(img, rect, 0x000000)).toBe(0xf0f0f0);
  });

  it("preserves a coloured ink (blue glyphs on white)", async () => {
    const { sampleInkColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0xff, 0xff, 0xff, 255]);
    fillRect(img, rect, [0x00, 0x00, 0xff, 255]);
    expect(sampleInkColor(img, rect, 0xffffff)).toBe(0x0000ff);
  });

  it("returns null when the rect holds only background (no glyph contrast)", async () => {
    const { sampleInkColor } = await import("../../src/parse/ocr-editable");
    const img = makeImage(40, 40, [0xff, 0xff, 0xff, 255]);
    expect(sampleInkColor(img, rect, 0xffffff)).toBeNull();
  });

  it("returns null when no background image is available", async () => {
    const { sampleInkColor } = await import("../../src/parse/ocr-editable");
    expect(sampleInkColor(null, rect, 0xffffff)).toBeNull();
  });
});

// ── samplePageBackground (pure) — finding (5) ────────────────────────────────

describe("samplePageBackground", () => {
  function uniform(
    width: number,
    height: number,
    rgba: [number, number, number, number]
  ): { width: number; height: number; rgba: Uint8Array } {
    const arr = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      arr[i * 4] = rgba[0];
      arr[i * 4 + 1] = rgba[1];
      arr[i * 4 + 2] = rgba[2];
      arr[i * 4 + 3] = rgba[3];
    }
    return { width, height, rgba: arr };
  }

  it("estimates a DARK page background (no white-zone fallback on dark scans)", async () => {
    const { samplePageBackground } = await import("../../src/parse/ocr-editable");
    const img = uniform(80, 80, [0x20, 0x20, 0x20, 255]);
    expect(samplePageBackground(img)).toBe(0x202020);
  });

  it("estimates a light page background", async () => {
    const { samplePageBackground } = await import("../../src/parse/ocr-editable");
    const img = uniform(80, 80, [0xf0, 0xf0, 0xf0, 255]);
    expect(samplePageBackground(img)).toBe(0xf0f0f0);
  });

  it("returns null with no image / fully transparent image", async () => {
    const { samplePageBackground } = await import("../../src/parse/ocr-editable");
    expect(samplePageBackground(null)).toBeNull();
    expect(samplePageBackground(uniform(20, 20, [0, 0, 0, 0]))).toBeNull();
  });
});

// ── ocrWordToVisiblePlacement (pure) — finding (2) ───────────────────────────

describe("ocrWordToVisiblePlacement", () => {
  const ctx: PdfPlacementContext = {
    imageWidth: 1000,
    imageHeight: 1400,
    pageWidth: 500,
    pageHeight: 700,
    rotation: 0,
  };
  // scale = 500/1000 = 0.5 pt/px. Word 80×20 px → 40×10 pt.
  const word = { left: 100, top: 200, width: 80, height: 20 };
  const metrics = { ascentRatio: ASC, descentRatio: DESC, runWidthPerPt: 3 };

  it("sizes the font so the full ascent+descent em-box fits the bbox height", () => {
    const p = ocrWordToVisiblePlacement(word, ctx, metrics);
    // hPt = 10 → fontSize = 10 / EM (NOT the invisible 0.9·h).
    expect(p.fontSize).toBeCloseTo(10 / EM, 5);
    expect(p.rotation).toBe(0);
    expect(p.x).toBeCloseTo(50); // left·scale
  });

  it("raises the baseline so descenders stay INSIDE the bbox (not below it)", () => {
    const p = ocrWordToVisiblePlacement(word, ctx, metrics);
    const bboxBottomPdf = 700 - (200 + 20) * 0.5; // 590
    // Descent bottom = baseline − descent·size must be ≥ bbox bottom.
    const descentBottom = p.y - DESC * p.fontSize;
    expect(descentBottom).toBeGreaterThanOrEqual(bboxBottomPdf - 1e-6);
    // The invisible helper anchored the baseline AT the bbox bottom (descenders below).
    expect(p.y).toBeGreaterThan(bboxBottomPdf);
  });

  it("shrinks the font conservatively so the run fits the bbox WIDTH (no overflow)", () => {
    // Wide run: 3 pt/pt × fontSize would be 3·(10/EM) ≈ 26.9 pt > wPt 40? no —
    // force a narrow bbox so the width constraint binds.
    const narrow = { left: 100, top: 200, width: 20, height: 20 }; // wPt = 10
    const p = ocrWordToVisiblePlacement(narrow, ctx, { ...metrics, runWidthPerPt: 3 });
    const wPt = 20 * 0.5;
    expect(p.fontSize * 3).toBeLessThanOrEqual(wPt + 1e-6);
    expect(p.fontSize).toBeLessThan(10 / EM); // shrunk below the vertical-fit size
  });

  it("maps the raised baseline through /Rotate 90|180|270 like the searchable helper", () => {
    const r90: PdfPlacementContext = { ...ctx, imageWidth: 1400, imageHeight: 1000, rotation: 90 };
    const p90 = ocrWordToVisiblePlacement(word, r90, metrics);
    expect(p90.rotation).toBe(90);
    const r180: PdfPlacementContext = { ...ctx, rotation: 180 };
    expect(ocrWordToVisiblePlacement(word, r180, metrics).rotation).toBe(180);
    const r270: PdfPlacementContext = {
      ...ctx,
      imageWidth: 1400,
      imageHeight: 1000,
      rotation: 270,
    };
    expect(ocrWordToVisiblePlacement(word, r270, metrics).rotation).toBe(270);
  });
});

// ── makeEditableOcrPdf — no-op path (real engine) ────────────────────────────

describe("makeEditableOcrPdf — pages with existing text", () => {
  it("returns the original bytes untouched when every page already has text", async () => {
    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const pdfBytes = loadFixture(SIMPLE_PDF);
    const result = await makeEditableOcrPdf(pdfBytes);
    expect(result.pagesProcessed).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(result.status).toBe("noop");
    expect(result.bytes).toBe(pdfBytes); // same reference — zero rewrite
  });
});

// ── makeEditableOcrPdf — visible patch + text wiring (mocked) ──────────────────

/** Codepoints of every distinct char in `texts` — a coverage set that covers them. */
function coverageFor(...texts: string[]): number[] {
  const set = new Set<number>();
  for (const t of texts) for (const ch of t) set.add(ch.codePointAt(0)!);
  return [...set];
}

interface MockFontEntry {
  fontId: string;
  format: string;
  numGlyphs: number;
  baseFonts: string[];
}

/** A mocked doc exposing the VISIBLE text APIs the editable pipeline must use. */
function makeMockDoc(opts: {
  calls: string[];
  words: { text: string }[];
  fontObj?: number;
  coverage?: number[];
  preExistingFonts?: MockFontEntry[];
  addTextResult?: boolean;
}) {
  const {
    calls,
    words,
    fontObj = 20,
    coverage = coverageFor(...words.map((w) => w.text)),
    preExistingFonts = [],
    addTextResult = true,
  } = opts;
  let embedded = false;
  const newEntry: MockFontEntry = {
    fontId: "fid",
    format: "truetype",
    numGlyphs: 100,
    baseFonts: ["LiberationSans-Regular"],
  };
  const addRectangle = vi.fn(() => {
    calls.push("rect");
    return true;
  });
  const addImage = vi.fn(() => {
    calls.push("patch");
    return true;
  });
  const addText = vi.fn(() => {
    calls.push("text");
    return addTextResult;
  });
  return {
    pageInfo: vi.fn(() => ({ width: 600, height: 800, rotation: 0 })),
    renderPage: vi.fn(() => new Uint8Array([1, 2, 3])),
    addRectangle,
    addImage,
    addText,
    addTextLayer: vi.fn(() => words.length),
    embedFont: vi.fn(() => {
      embedded = true;
      return fontObj;
    }),
    // Before embed: only pre-existing fonts. After: the newly embedded program too.
    embeddedFontsV2: vi.fn(() =>
      embedded ? [...preExistingFonts, newEntry] : [...preExistingFonts]
    ),
    // The new program ('fid') carries `coverage`; any homonym carries a restrictive set.
    webFontCoverage: vi.fn((fontId: string) => (fontId === "fid" ? coverage : coverageFor("0"))),
    saveCompressed: vi.fn(() => new Uint8Array([9, 9, 9])),
    close: vi.fn(),
  };
}

/** Linear width mock: 0.5 pt of advance per point of font size per character. */
const helveticaWidthMock = (size: number, text: string) => size * 0.5 * text.length;

describe("makeEditableOcrPdf — visible patch + text wiring (mocked)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  function mockPipeline(doc: unknown, words: unknown[], decodePng?: () => unknown) {
    const engine = {
      open: vi.fn(() => doc),
      helveticaWidth: vi.fn(helveticaWidthMock),
      rgbaToPng: vi.fn(() => new Uint8Array([1, 2, 3])),
      decodePng: vi.fn(
        decodePng ??
          (() => ({
            width: 1200,
            height: 1600,
            rgba: new Uint8Array(1200 * 1600 * 4).fill(0xe0),
          }))
      ),
    };
    vi.doMock("../../src/wasm", () => ({ getEngine: vi.fn(async () => engine) }));
    vi.doMock("../../src/ocr-engine", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/ocr-engine")>();
      return { ...actual, getOcrWords: vi.fn(async () => words) };
    });
    const extractPlainText = vi.fn(async () => [{ pageNumber: 1, text: "" }]);
    vi.doMock("../../src/parse/structured-text", () => ({
      extractPlainText,
    }));
    return Object.assign(engine, { extractPlainText });
  }

  const ctx: PdfPlacementContext = {
    imageWidth: 1200,
    imageHeight: 1600,
    pageWidth: 600,
    pageHeight: 800,
    rotation: 0,
  };

  it("embeds a real font and lays VISIBLE per-word text (addText), never the invisible addTextLayer", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Bonjour", x: 100, y: 100, w: 120, h: 24, confidence: 0.9, model: "latin" },
      { text: "monde", x: 230, y: 102, w: 90, h: 24, confidence: 0.9, model: "latin" },
      { text: "Seconde", x: 100, y: 160, w: 110, h: 24, confidence: 0.9, model: "latin" },
    ];
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe("ok");
    expect(result.pagesProcessed).toBe(1);
    expect(result.masksAdded).toBe(2);
    expect(result.wordsAdded).toBe(3);

    expect(doc.embedFont).toHaveBeenCalledTimes(1);
    const [family, bytes] = doc.embedFont.mock.calls[0] as unknown as [string, Uint8Array];
    expect(typeof family).toBe("string");
    expect(bytes.byteLength).toBeGreaterThan(0);

    expect(doc.addTextLayer).not.toHaveBeenCalled();
    expect(doc.addText).toHaveBeenCalledTimes(3);
    expect(calls).toEqual(["patch", "patch", "text", "text", "text"]);

    expect(doc.addRectangle).not.toHaveBeenCalled();
    expect(doc.addImage).toHaveBeenCalledTimes(2);
    for (const call of doc.addImage.mock.calls) {
      const [page, png, x, y, width, height, opacity] = call as unknown[];
      expect(page).toBe(1);
      expect(png).toBeInstanceOf(Uint8Array);
      expect([x, y, width, height].every((value) => typeof value === "number")).toBe(true);
      expect(opacity).toBe(1);
    }

    // Each visible run uses the VISIBLE metric-based placement (not the invisible one).
    const addTextCalls = doc.addText.mock.calls as unknown as [
      number,
      number,
      number,
      number,
      string,
      number,
      number,
      number,
      number,
    ][];
    words.forEach((word, i) => {
      const placement = ocrWordToVisiblePlacement(
        { left: word.x, top: word.y, width: word.w, height: word.h },
        ctx,
        { ascentRatio: ASC, descentRatio: DESC, runWidthPerPt: 0.5 * word.text.length }
      );
      const [page, x, y, size, text, fontObj, rgb, opacity, rotation] = addTextCalls[i]!;
      expect(page).toBe(1);
      expect(text).toBe(word.text);
      expect(x).toBeCloseTo(placement.x, 5);
      expect(y).toBeCloseTo(placement.y, 5);
      expect(size).toBeCloseTo(placement.fontSize, 5);
      expect(rotation).toBe(placement.rotation);
      expect(fontObj).toBe(20);
      expect(typeof rgb).toBe("number");
      expect(opacity).toBe(1);
    });

    expect(doc.saveCompressed).toHaveBeenCalledTimes(1);
    expect(doc.close).toHaveBeenCalledTimes(1);
  });

  it("returns the original bytes with an explicit failure when the page background cannot be decoded", async () => {
    const calls: string[] = [];
    const words = [{ text: "Word", x: 50, y: 50, w: 60, h: 20, confidence: 0.9, model: "latin" }];
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, () => null);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(input);

    expect(result.bytes).toBe(input);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("could not decode");
    expect(result.masksAdded).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(doc.addImage).not.toHaveBeenCalled();
    expect(doc.addText).not.toHaveBeenCalled();
    expect(doc.saveCompressed).not.toHaveBeenCalled();
  });

  it("uses the DARK page background (not white) when line sampling fails on a dark image — finding (5)", async () => {
    const calls: string[] = [];
    // Word bbox covers the whole image → the outside ring is off-image → line
    // sampling returns null → must fall back to the dark page median, not white.
    const words = [{ text: "Dark", x: 0, y: 0, w: 1200, h: 1600, confidence: 0.9, model: "latin" }];
    const doc = makeMockDoc({ calls, words });
    // Dark OPAQUE image (alpha 255) so the page-background median is the dark colour.
    const darkRgba = new Uint8Array(1200 * 1600 * 4);
    for (let i = 0; i < 1200 * 1600; i++) {
      darkRgba[i * 4] = 0x20;
      darkRgba[i * 4 + 1] = 0x20;
      darkRgba[i * 4 + 2] = 0x20;
      darkRgba[i * 4 + 3] = 255;
    }
    const engine = mockPipeline(doc, words, () => ({ width: 1200, height: 1600, rgba: darkRgba }));

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.masksAdded).toBe(1);
    const patch = engine.rgbaToPng.mock.calls[0]![0] as Uint8Array;
    expect([...patch.subarray(0, 4)]).toEqual([0x20, 0x20, 0x20, 255]);
  });

  it("samples every word's ink before any patch mutates the shared raster", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" },
      { text: "World", x: 100, y: 160, w: 100, h: 24, confidence: 0.9, model: "latin" },
    ];
    const doc = makeMockDoc({ calls, words });
    const rgba = new Uint8Array(1200 * 1600 * 4);
    for (let i = 0; i < 1200 * 1600; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    for (const word of words) {
      // Glyph-like strokes: a solid block filling the word box is a graphic zone
      // (the patch safety gates refuse it), a real text line is not.
      for (let x = word.x + 4; x < word.x + word.w - 4; x += 12) {
        for (let y = word.y + 3; y < word.y + word.h - 3; y++) {
          const index = (y * 1200 + x) * 4;
          rgba[index] = 0;
          rgba[index + 1] = 0;
          rgba[index + 2] = 255;
        }
      }
    }
    mockPipeline(doc, words, () => ({ width: 1200, height: 1600, rgba }));

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe("ok");
    expect(doc.addText).toHaveBeenCalledTimes(2);
    for (const call of doc.addText.mock.calls) {
      expect((call as unknown[])[6]).toBe(0x0000ff);
    }
  });

  it("leaves a line untouched (no patch, no text) when the font cannot render its glyphs", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" },
      { text: "你好", x: 100, y: 200, w: 100, h: 24, confidence: 0.9, model: "zh" },
    ];
    const doc = makeMockDoc({ calls, words, coverage: coverageFor("Hello") });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.masksAdded).toBe(1);
    expect(result.wordsAdded).toBe(1);
    expect(doc.addImage).toHaveBeenCalledTimes(1);
    expect(doc.addRectangle).not.toHaveBeenCalled();
    expect(doc.addText).toHaveBeenCalledTimes(1);
    expect((doc.addText.mock.calls[0] as unknown[])[4]).toBe("Hello");
    expect(doc.addTextLayer).not.toHaveBeenCalled();
  });

  it("identifies the embedded program by NEW fontId, not a same-name homonym — finding (4)", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" },
    ];
    // A pre-existing font shares the family NAME but is a different program whose
    // coverage excludes letters. The pipeline must use the newly embedded 'fid'.
    const homonym: MockFontEntry = {
      fontId: "homonym",
      format: "truetype",
      numGlyphs: 5,
      baseFonts: ["LiberationSans-Regular"],
    };
    const doc = makeMockDoc({
      calls,
      words,
      preExistingFonts: [homonym],
      coverage: coverageFor("Hello"),
    });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.wordsAdded).toBe(1); // rendered → coverage came from 'fid', not the homonym
    expect(result.masksAdded).toBe(1);
    expect(doc.webFontCoverage).toHaveBeenCalledWith("fid");
    expect(doc.webFontCoverage).not.toHaveBeenCalledWith("homonym");
  });

  it("returns the EXACT original bytes (no saveCompressed) when no line is renderable — finding (1)", async () => {
    const calls: string[] = [];
    const words = [{ text: "你好", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "zh" }];
    const doc = makeMockDoc({ calls, words, coverage: coverageFor("Hello") }); // CJK not covered
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(input, { dpi: 144 });

    expect(result.bytes).toBe(input); // exact original reference
    expect(result.status).toBe("noop");
    expect(result.pagesProcessed).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(doc.addRectangle).not.toHaveBeenCalled();
    expect(doc.addText).not.toHaveBeenCalled();
    expect(doc.saveCompressed).not.toHaveBeenCalled();
    expect(doc.close).toHaveBeenCalledTimes(1);
  });

  it("rolls back to the original bytes with an explicit failure when addText fails after patching — finding (3)", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" },
    ];
    const doc = makeMockDoc({ calls, words, addTextResult: false }); // addText fails
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(input, { dpi: 144 });

    // A patch was placed in-memory, but the missing run would leave removed glyphs →
    // whole operation is aborted and the ORIGINAL bytes restored (no partial PDF).
    expect(doc.addImage).toHaveBeenCalledTimes(1);
    expect(doc.addRectangle).not.toHaveBeenCalled();
    expect(doc.addText).toHaveBeenCalledTimes(1);
    expect(result.bytes).toBe(input);
    expect(result.status).toBe("failed");
    expect(result.error).toBeTruthy();
    expect(result.pagesProcessed).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(doc.saveCompressed).not.toHaveBeenCalled();
    expect(doc.close).toHaveBeenCalledTimes(1);
  });

  it("uses conservative non-ASCII advances so Cyrillic runs cannot overflow their patches", async () => {
    const calls: string[] = [];
    // The box is wide enough for the conservative advance to bind only mildly
    // (ratio ≥ MIN_REPLACEMENT_SIZE_RATIO); a run that would have to shrink far
    // below the scanned glyphs is refused instead — see the safety suite.
    const words = [
      { text: "шшшш", x: 50, y: 50, w: 80, h: 20, confidence: 0.9, model: "cyrillic" },
    ];
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe("ok");
    const expected = ocrWordToVisiblePlacement({ left: 50, top: 50, width: 80, height: 20 }, ctx, {
      ascentRatio: ASC,
      descentRatio: DESC,
      runWidthPerPt: 4.8,
    });
    const size = doc.addText.mock.calls[0]![3] as number;
    expect(size).toBeCloseTo(expected.fontSize, 5);
    // The conservative advance binds (the AFM mock would not shrink at all).
    expect(size).toBeLessThan(20 / EM);
  });

  it("rolls back instead of patching a sub-point word without drawing it", async () => {
    const calls: string[] = [];
    const words = [{ text: "i", x: 50, y: 50, w: 1, h: 1.2, confidence: 0.9, model: "latin" }];
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(input, { dpi: 144 });

    expect(result.bytes).toBe(input);
    expect(result.status).toBe("failed");
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(doc.addText).not.toHaveBeenCalled();
    expect(doc.saveCompressed).not.toHaveBeenCalled();
  });

  it("extracts text only from an explicitly targeted single page", async () => {
    const calls: string[] = [];
    const words = [{ text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" }];
    const doc = makeMockDoc({ calls, words });
    const pipeline = mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    await makeEditableOcrPdf(input, { pageRange: { from: 7, to: 7 } });

    expect(pipeline.extractPlainText).toHaveBeenCalledWith(input, { pages: [7] });
  });

  it("returns the original bytes untouched when no visible font can be embedded", async () => {
    const calls: string[] = [];
    const words = [
      { text: "Hello", x: 100, y: 100, w: 100, h: 24, confidence: 0.9, model: "latin" },
    ];
    const doc = makeMockDoc({ calls, words, fontObj: 0 });
    mockPipeline(doc, words);

    const { makeEditableOcrPdf } = await import("../../src/parse/ocr-editable");
    const input = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(input, { dpi: 144 });

    expect(result.bytes).toBe(input);
    expect(result.status).toBe("failed");
    expect(result.pagesProcessed).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(result.masksAdded).toBe(0);
    expect(doc.addRectangle).not.toHaveBeenCalled();
    expect(doc.addText).not.toHaveBeenCalled();
    expect(doc.addTextLayer).not.toHaveBeenCalled();
    expect(doc.saveCompressed).not.toHaveBeenCalled();
    expect(doc.close).toHaveBeenCalledTimes(1);
  });
});

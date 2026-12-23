/**
 * Regression tests for D5 — the editable-OCR pipeline must never damage the page.
 *
 * Measured on a real scan before the fix: `status: "ok"` with 33 patches, yet a
 * 387 px ink residue inside the stamp, a grey halo, and background rectangles
 * painted over the stamp and the handwritten signature with wrong text on top.
 *
 * The gates asserted here refuse a patch (the line then keeps its scanned pixels
 * and is counted in `linesSkipped`) whenever it would:
 *   - paint over a graphic zone (stamp / signature / dense or coloured ink),
 *   - leave original ink behind (residual glyph fragments),
 *   - darken paper into a visible grey halo,
 *   - or draw a replacement text far smaller than the scanned glyphs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  assessRasterPatch,
  MIN_REPLACEMENT_SIZE_RATIO,
  type PdfPlacementContext,
} from '../../src/parse/ocr-editable';

/** A `w`×`h` RGBA raster filled with `fill`, plus optional opaque rects. */
function makeRaster(
  width: number,
  height: number,
  fill: [number, number, number] = [255, 255, 255],
  rects: { x: number; y: number; w: number; h: number; rgb: [number, number, number] }[] = [],
): { width: number; height: number; rgba: Uint8Array } {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = fill[0];
    rgba[i * 4 + 1] = fill[1];
    rgba[i * 4 + 2] = fill[2];
    rgba[i * 4 + 3] = 255;
  }
  for (const rect of rects) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const i = (y * width + x) * 4;
        rgba[i] = rect.rgb[0];
        rgba[i + 1] = rect.rgb[1];
        rgba[i + 2] = rect.rgb[2];
      }
    }
  }
  return { width, height, rgba };
}

/** The crop of `page` at `rect`, as the synthesised patch would be laid out. */
function crop(
  page: { width: number; rgba: Uint8Array },
  rect: { left: number; top: number; width: number; height: number },
): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y++) {
    const source = ((rect.top + y) * page.width + rect.left) * 4;
    out.set(page.rgba.subarray(source, source + rect.width * 4), y * rect.width * 4);
  }
  return out;
}

/** Replace every pixel of `patch` by one colour. */
function solid(patch: Uint8Array, rgb: [number, number, number]): Uint8Array {
  const out = new Uint8Array(patch.length);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = rgb[0];
    out[i + 1] = rgb[1];
    out[i + 2] = rgb[2];
    out[i + 3] = 255;
  }
  return out;
}

const RECT = { left: 20, top: 40, width: 200, height: 26 };

describe('assessRasterPatch (pure)', () => {
  it('accepts a clean text line whose patch erases every glyph', () => {
    // Six thin glyph-like strokes, then a patch that is pure paper.
    const strokes = Array.from({ length: 6 }, (_, i) => ({
      x: 30 + i * 30,
      y: 44,
      w: 4,
      h: 18,
      rgb: [0, 0, 0] as [number, number, number],
    }));
    const page = makeRaster(400, 200, [255, 255, 255], strokes);
    const patch = solid(crop(page, RECT), [255, 255, 255]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(true);
    expect(verdict.reason).toBeUndefined();
    expect(verdict.residualInk).toBe(0);
    expect(verdict.haloPixels).toBe(0);
  });

  it('refuses a patch that leaves original ink behind (residual glyph fragments)', () => {
    const strokes = Array.from({ length: 6 }, (_, i) => ({
      x: 30 + i * 30,
      y: 44,
      w: 4,
      h: 18,
      rgb: [0, 0, 0] as [number, number, number],
    }));
    const page = makeRaster(400, 200, [255, 255, 255], strokes);
    // The reconstruction kept one glyph: the patch is the original crop.
    const patch = crop(page, RECT);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('residual-ink');
    expect(verdict.residualInk).toBeGreaterThan(0);
  });

  it('does not count a form rule crossing the whole rect as residue', () => {
    // A solid horizontal rule spanning the rect, restored by the patch.
    const page = makeRaster(400, 200, [255, 255, 255], [
      { x: 20, y: 50, w: 200, h: 2, rgb: [0, 0, 0] },
    ]);
    const patch = crop(page, RECT);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.residualInk).toBe(0);
    expect(verdict.safe).toBe(true);
  });

  it('refuses a solid band covering the whole patch (a filled graphic, not a rule)', () => {
    const page = makeRaster(400, 200, [255, 255, 255], [
      { x: 20, y: 40, w: 200, h: 26, rgb: [0, 0, 0] },
    ]);
    const patch = solid(crop(page, RECT), [255, 255, 255]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('graphic-zone');
    expect(verdict.inkCoverage).toBeGreaterThan(0.35);
  });

  it('refuses a dense graphic zone (stamp / signature blob)', () => {
    // One big connected blob filling most of the box — a stamp or a signature.
    const page = makeRaster(400, 200, [255, 255, 255], [
      { x: 40, y: 42, w: 160, h: 22, rgb: [0, 0, 0] },
    ]);
    const patch = solid(crop(page, RECT), [255, 255, 255]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('graphic-zone');
    expect(verdict.largestBlobRatio).toBeGreaterThan(0.25);
  });

  it('refuses dense coloured ink (blue stamp / blue-ink signature)', () => {
    const page = makeRaster(400, 200, [255, 255, 255], [
      { x: 40, y: 42, w: 160, h: 22, rgb: [20, 40, 160] },
    ]);
    const patch = solid(crop(page, RECT), [255, 255, 255]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('graphic-zone');
    expect(verdict.inkChroma).toBeGreaterThan(40);
    expect(verdict.inkCoverage).toBeGreaterThan(0.15);
  });

  it('still accepts a THIN coloured text line (blue-pen handwriting)', () => {
    const strokes = Array.from({ length: 6 }, (_, i) => ({
      x: 30 + i * 30,
      y: 44,
      w: 4,
      h: 18,
      rgb: [20, 40, 160] as [number, number, number],
    }));
    const page = makeRaster(400, 200, [255, 255, 255], strokes);
    const patch = solid(crop(page, RECT), [255, 255, 255]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.inkChroma).toBeGreaterThan(40);
    expect(verdict.safe).toBe(true);
  });

  it('refuses a patch that darkens paper into a grey halo', () => {
    const page = makeRaster(400, 200, [255, 255, 255]);
    const patch = solid(crop(page, RECT), [170, 170, 170]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('halo');
    expect(verdict.haloPixels).toBeGreaterThan(0);
  });

  it('refuses a tinted zone whose paper is not the page paper', () => {
    const page = makeRaster(400, 200, [205, 215, 235]);
    const patch = solid(crop(page, RECT), [205, 215, 235]);

    const verdict = assessRasterPatch(page, patch, RECT, 255);
    expect(verdict.safe).toBe(false);
    expect(verdict.reason).toBe('graphic-zone');
  });

  it('rejects malformed input instead of assessing garbage', () => {
    const page = makeRaster(400, 200);
    expect(() => assessRasterPatch(page, new Uint8Array(8), RECT, 255)).toThrow();
    expect(() =>
      assessRasterPatch(page, solid(crop(page, RECT), [255, 255, 255]), {
        ...RECT,
        left: 1000,
      }, 255),
    ).toThrow();
  });
});

// ── pipeline wiring (mocked engine) ─────────────────────────────────────────

interface MockFontEntry {
  fontId: string;
  format: string;
  numGlyphs: number;
  baseFonts: string[];
}

function coverageFor(...texts: string[]): number[] {
  const set = new Set<number>();
  for (const t of texts) for (const ch of t) set.add(ch.codePointAt(0)!);
  return [...set];
}

function makeMockDoc(opts: {
  calls: string[];
  words: { text: string }[];
  rotation?: number;
  coverage?: number[];
}) {
  const { calls, words, rotation = 0 } = opts;
  const coverage = opts.coverage ?? coverageFor(...words.map((w) => w.text));
  let embedded = false;
  const entry: MockFontEntry = {
    fontId: 'fid',
    format: 'truetype',
    numGlyphs: 100,
    baseFonts: ['LiberationSans-Regular'],
  };
  return {
    pageInfo: vi.fn(() => ({ width: 600, height: 800, rotation })),
    renderPage: vi.fn(() => new Uint8Array([1, 2, 3])),
    addImage: vi.fn(() => {
      calls.push('patch');
      return true;
    }),
    addText: vi.fn(() => {
      calls.push('text');
      return true;
    }),
    addTextLayer: vi.fn(() => words.length),
    embedFont: vi.fn(() => {
      embedded = true;
      return 20;
    }),
    embeddedFontsV2: vi.fn(() => (embedded ? [entry] : [])),
    webFontCoverage: vi.fn(() => coverage),
    saveCompressed: vi.fn(() => new Uint8Array([9, 9, 9])),
    close: vi.fn(),
  };
}

const helveticaWidthMock = (size: number, text: string) => size * 0.5 * text.length;

describe('makeEditableOcrPdf — safety gates (mocked engine)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  function mockPipeline(
    doc: unknown,
    words: unknown[],
    raster: { width: number; height: number; rgba: Uint8Array },
  ) {
    const engine = {
      open: vi.fn(() => doc),
      helveticaWidth: vi.fn(helveticaWidthMock),
      rgbaToPng: vi.fn(() => new Uint8Array([1, 2, 3])),
      decodePng: vi.fn(() => raster),
    };
    vi.doMock('../../src/wasm', () => ({ getEngine: vi.fn(async () => engine) }));
    vi.doMock('../../src/ocr-engine', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../../src/ocr-engine')>();
      return { ...actual, getOcrWords: vi.fn(async () => words) };
    });
    vi.doMock('../../src/parse/structured-text', () => ({
      extractPlainText: vi.fn(async () => [{ pageNumber: 1, text: '' }]),
    }));
  }

  const ctx: PdfPlacementContext = {
    imageWidth: 1200,
    imageHeight: 1600,
    pageWidth: 600,
    pageHeight: 800,
    rotation: 0,
  };
  void ctx;

  it('refuses a line sitting on a graphic zone and leaves its pixels alone', async () => {
    const calls: string[] = [];
    const words = [
      { text: 'Bonjour', x: 100, y: 400, w: 120, h: 24, confidence: 0.9, model: 'latin' },
      { text: 'monde', x: 230, y: 402, w: 90, h: 24, confidence: 0.9, model: 'latin' },
    ];
    // A stamp-like blob fills the line's box (x 100..320, y 400..426).
    const raster = makeRaster(1200, 1600, [255, 255, 255], [
      { x: 110, y: 402, w: 200, h: 22, rgb: [0, 0, 0] },
    ]);
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, raster);

    const { makeEditableOcrPdf } = await import('../../src/parse/ocr-editable');
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe('noop');
    expect(result.masksAdded).toBe(0);
    expect(result.wordsAdded).toBe(0);
    expect(result.linesSkipped).toBe(1);
    expect(doc.addImage).not.toHaveBeenCalled();
    expect(doc.addText).not.toHaveBeenCalled();
  });

  it('patches a clean line and refuses a graphic one on the same page', async () => {
    const calls: string[] = [];
    const words = [
      { text: 'Bonjour', x: 100, y: 100, w: 120, h: 24, confidence: 0.9, model: 'latin' },
      { text: 'monde', x: 230, y: 102, w: 90, h: 24, confidence: 0.9, model: 'latin' },
      { text: 'Tampon', x: 100, y: 400, w: 120, h: 24, confidence: 0.9, model: 'latin' },
      { text: 'officiel', x: 230, y: 402, w: 90, h: 24, confidence: 0.9, model: 'latin' },
    ];
    const raster = makeRaster(1200, 1600, [255, 255, 255], [
      // thin glyph-like strokes on the first line
      ...Array.from({ length: 8 }, (_, i) => ({
        x: 110 + i * 25,
        y: 102,
        w: 4,
        h: 18,
        rgb: [0, 0, 0] as [number, number, number],
      })),
      // one dense blob on the second line (stamp)
      { x: 110, y: 402, w: 200, h: 22, rgb: [0, 0, 0] },
    ]);
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, raster);

    const { makeEditableOcrPdf } = await import('../../src/parse/ocr-editable');
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe('ok');
    expect(result.masksAdded).toBe(1);
    expect(result.wordsAdded).toBe(2);
    expect(result.linesSkipped).toBe(1);
    expect(calls.filter((c) => c === 'patch')).toHaveLength(1);
    expect(calls.filter((c) => c === 'text')).toHaveLength(2);
  });

  it('refuses a line whose replacement would be drawn far too small', async () => {
    const calls: string[] = [];
    // The recognizer returned a text far wider than the scanned box it came from:
    // fitting it would draw the replacement at a fraction of the scanned size.
    const words = [
      {
        text: 'Un texte beaucoup trop long pour la boîte scannée',
        x: 100,
        y: 100,
        w: 120,
        h: 24,
        confidence: 0.9,
        model: 'latin',
      },
    ];
    const raster = makeRaster(1200, 1600, [255, 255, 255], [
      ...Array.from({ length: 6 }, (_, i) => ({
        x: 110 + i * 18,
        y: 102,
        w: 4,
        h: 18,
        rgb: [0, 0, 0] as [number, number, number],
      })),
    ]);
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, raster);

    const { makeEditableOcrPdf } = await import('../../src/parse/ocr-editable');
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.linesSkipped).toBe(1);
    expect(result.wordsAdded).toBe(0);
    expect(doc.addText).not.toHaveBeenCalled();
    expect(MIN_REPLACEMENT_SIZE_RATIO).toBeGreaterThan(0.8);
  });

  it('fails closed when the raster matches no known frame, returning the exact original bytes', async () => {
    // A raster that is neither the unrotated nor the displayed frame of the page
    // would place every patch and run beside the scan: refuse instead of damage.
    const calls: string[] = [];
    const words = [
      { text: 'Bonjour', x: 100, y: 100, w: 120, h: 24, confidence: 0.9, model: 'latin' },
    ];
    const raster = makeRaster(800, 600);
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, raster);

    const { makeEditableOcrPdf } = await import('../../src/parse/ocr-editable');
    const pdfBytes = new Uint8Array([0]);
    const result = await makeEditableOcrPdf(pdfBytes, { dpi: 144 });

    expect(result.status).toBe('failed');
    expect(result.bytes).toBe(pdfBytes);
    expect(result.error).toMatch(/matches neither/i);
    // Nothing was patched or drawn.
    expect(doc.addImage).not.toHaveBeenCalled();
    expect(doc.addText).not.toHaveBeenCalled();
  });

  it('patches a line whose recognizer box merged two visual lines and does NOT report it as skipped', async () => {
    // The recognizer returned ONE box spanning two visual lines. The pipeline
    // narrows it to the tallest band and patches that band alone — the line IS
    // replaced, so `linesSkipped` (lines left as scanned pixels) must stay 0.
    const calls: string[] = [];
    const words = [
      { text: 'Bonjour', x: 100, y: 100, w: 200, h: 44, confidence: 0.9, model: 'latin' },
    ];
    const raster = makeRaster(1200, 1600, [255, 255, 255], [
      // band 1 (rows 100-118) — the tallest band, glyph-like strokes
      ...Array.from({ length: 8 }, (_, i) => ({
        x: 110 + i * 22,
        y: 100,
        w: 4,
        h: 18,
        rgb: [0, 0, 0] as [number, number, number],
      })),
      // band 2 (rows 126-140) — the line written under it
      ...Array.from({ length: 8 }, (_, i) => ({
        x: 110 + i * 22,
        y: 126,
        w: 4,
        h: 14,
        rgb: [0, 0, 0] as [number, number, number],
      })),
    ]);
    const doc = makeMockDoc({ calls, words });
    mockPipeline(doc, words, raster);

    const { makeEditableOcrPdf } = await import('../../src/parse/ocr-editable');
    const result = await makeEditableOcrPdf(new Uint8Array([0]), { dpi: 144 });

    expect(result.status).toBe('ok');
    expect(result.masksAdded).toBe(1);
    expect(result.wordsAdded).toBe(1);
    expect(result.linesSkipped).toBe(0);
  });

  it('keeps no dead merged-line counter in the editable pipeline', () => {
    // A counter that is incremented and never read is dead state in a production
    // path. Reporting it through `linesSkipped` would lie to the caller (those
    // lines ARE patched), so the counter is removed rather than exposed.
    const source = readFileSync(
      new URL('../../src/parse/ocr-editable.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/\blinesMerged\b/);
    expect(source).toMatch(/\blinesMergedHere\b/);
  });
});

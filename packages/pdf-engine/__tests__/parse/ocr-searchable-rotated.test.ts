/**
 * End-to-end regression test for D4/D7 — the searchable (invisible) OCR layer on
 * a page carrying `/Rotate`.
 *
 * The engine's `renderPage` rasterises the UNROTATED `/MediaBox` frame, while the
 * pipeline assumed a POST-rotation raster and mapped every recognized box with
 * the rotated geometry: on a `/Rotate 90` page the layer landed hundreds of
 * points away from the scanned text (measured: median 404 pt, 0 % of runs within
 * 10 pt of their ink, 56 % of runs on blank paper).
 *
 * The recognizer is replaced by a FAKE service that reads the ink bands of
 * whatever PNG the pipeline sends, so the ground truth is derived from the raster
 * the pipeline actually produced — no assumption about the frame it chose.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEngine } from '../../src/wasm';

/** The PNGs the pipeline handed to the recognizer, in call order. */
const receivedPngs: Uint8Array[] = [];

/** The recognizer the pipeline talks to; a test may swap it for another one. */
let recogniseRaster: (raster: Decoded) => ReturnType<typeof inkBandWords> = inkBandWords;

vi.mock('../../src/ocr-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ocr-engine')>();
  return {
    ...actual,
    getOcrWords: vi.fn(async (png: Uint8Array) => {
      receivedPngs.push(png);
      const { getEngine: engine } = await import('../../src/wasm');
      const giga = await engine();
      const decoded = giga.decodePng(png);
      if (!decoded) throw new Error('the fake recognizer could not decode the PNG');
      return recogniseRaster(decoded);
    }),
  };
});

/**
 * A recognizer that behaves like the real service on a page it cannot read:
 * wide ink bands (upright text) come back as confident words, tall bands
 * (sideways text) as low-confidence one-character noise. Measured on the real
 * service with a 90° rotated scan: 20 words / 29 characters / mean confidence
 * 0.814, against 38 words / 1571 characters / 0.960 upright.
 */
function uprightOnlyRecognizer(raster: Decoded): ReturnType<typeof inkBandWords> {
  return inkBandWords(raster).map((word) =>
    word.w >= word.h * 2
      ? { ...word, text: 'LIGNE', confidence: 0.95 }
      : { ...word, text: '!', confidence: 0.5 },
  );
}

interface Decoded {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** One box per contiguous band of ink rows, as the OCR service would return it. */
function inkBandWords(raster: Decoded): {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  confidence: number;
  model: string;
}[] {
  const { width, height, rgba } = raster;
  const luma = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return (rgba[i]! + rgba[i + 1]! + rgba[i + 2]!) / 3;
  };
  const words: ReturnType<typeof inkBandWords> = [];
  let start = -1;
  const flush = (end: number) => {
    if (start < 0) return;
    let minX = width;
    let maxX = -1;
    for (let y = start; y < end; y++) {
      for (let x = 0; x < width; x++) {
        if (luma(x, y) < 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    if (maxX >= minX) {
      words.push({
        text: 'IIIIIIII',
        x: minX,
        y: start,
        w: maxX - minX + 1,
        h: end - start,
        confidence: 1,
        model: 'fake',
      });
    }
    start = -1;
  };
  for (let y = 0; y < height; y++) {
    let ink = false;
    for (let x = 0; x < width && !ink; x++) ink = luma(x, y) < 128;
    if (ink) {
      if (start < 0) start = y;
    } else {
      flush(y);
    }
  }
  flush(height);
  return words;
}

/** A white `w`×`h` raster with a black bar at [x0,x1) × [y0,y1). */
function rasterWithBar(w: number, h: number, x0: number, x1: number, y0: number, y1: number) {
  const rgba = new Uint8Array(w * h * 4).fill(255);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
    }
  }
  return { width: w, height: h, rgba };
}

/** 90° counter-clockwise: old (x, y) → new (y, W-1-x); new dims (H, W). */
function rotateCcw(src: { width: number; height: number; rgba: Uint8Array }) {
  const { width: w, height: h, rgba } = src;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const di = ((w - 1 - x) * h + y) * 4;
      out[di] = rgba[si]!;
      out[di + 1] = rgba[si + 1]!;
      out[di + 2] = rgba[si + 2]!;
      out[di + 3] = rgba[si + 3]!;
    }
  }
  return { width: h, height: w, rgba: out };
}

/**
 * The same recognizer with NO confidence at all (the service contract allows
 * it): only the volume of text can then tell a misread frame from a readable
 * one. Measured on the real service: a misread frame returns 1–2 characters per
 * word, a readable one 7 or more.
 */
function noConfidenceRecognizer(raster: Decoded): ReturnType<typeof inkBandWords> {
  return inkBandWords(raster).map((word) =>
    word.w >= word.h * 2
      ? { ...word, text: 'LIGNE', confidence: 0 }
      : { ...word, text: '!', confidence: 0 },
  );
}

/** The ink bounding box of a raster, in its own pixels. */
function inkBounds(raster: Decoded): { left: number; top: number; width: number; height: number } {
  let minX = raster.width;
  let maxX = -1;
  let minY = raster.height;
  let maxY = -1;
  for (let y = 0; y < raster.height; y++) {
    for (let x = 0; x < raster.width; x++) {
      const i = (y * raster.width + x) * 4;
      if ((raster.rgba[i]! + raster.rgba[i + 1]! + raster.rgba[i + 2]!) / 3 < 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * A NO-confidence recognizer that reads a frame as the real service does on an
 * upside-down page: fully when the ink sits in the upper half of the raster,
 * partially (measured: 88 – 95 % of the characters) when it sits in the lower
 * half. Volume alone cannot tell those two readings apart, so a rotated page
 * without confidence must compare both frames.
 */
function noConfidenceUpsideDownRecognizer(raster: Decoded): ReturnType<typeof inkBandWords> {
  const bounds = inkBounds(raster);
  const upright = bounds.top < raster.height / 2;
  return [
    {
      text: upright ? 'LIGNE' : 'LIGN',
      x: bounds.left,
      y: bounds.top,
      w: bounds.width,
      h: bounds.height,
      confidence: 0,
      model: 'fake',
    },
  ];
}

describe('makeSearchablePdf — /Rotate 90 page (D4)', () => {
  beforeEach(() => {
    recogniseRaster = inkBandWords;
    receivedPngs.length = 0;
  });

  it('rasterises the DISPLAYED frame and lays the invisible layer ON the scanned ink', async () => {
    receivedPngs.length = 0;
    const giga = await getEngine();

    // DISPLAYED page: 100×200 px with a horizontal bar at x∈[20,80), y∈[100,120).
    const displayed = rasterWithBar(100, 200, 20, 80, 100, 120);
    // The engine renders the UNROTATED MediaBox frame: a landscape 200×100 raster
    // holding the same bar turned sideways.
    const unrotated = rotateCcw(displayed);
    expect(unrotated.width).toBe(200);
    expect(unrotated.height).toBe(100);

    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0); // 100×50 pt MediaBox → 200×100 px at scale 2
    doc.deletePage(2);
    expect(doc.addImage(1, giga.rgbaToPng(unrotated.rgba, unrotated.width, unrotated.height), 0, 0, 100, 50, 1)).toBe(true);
    expect(doc.rotatePage(1, 90)).toBe(true);
    const pdfBytes = doc.save();
    doc.close();

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(result.pagesProcessed).toBe(1);
    expect(result.wordsAdded).toBe(1);

    // The recognizer must be shown the page AS DISPLAYED, so it reads upright text.
    expect(receivedPngs).toHaveLength(1);
    const sent = giga.decodePng(receivedPngs[0]!)!;
    expect([sent.width, sent.height]).toEqual([100, 200]);

    // The ink bar, mapped to user space through the /Rotate 90 geometry:
    //   user x = py·s, user y = px·s, s = pageHeight/displayedWidth = 50/100.
    const inkBox = { x: 50, y: 10, w: 10, h: 30 };

    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();

    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    // The layer must run ALONG the scanned bar (vertical in user space) and stay
    // inside it — the previous behaviour wrote it hundreds of points away.
    expect(run.rotation).toBe(90);
    const tolerance = 3;
    expect(run.x).toBeGreaterThanOrEqual(inkBox.x - tolerance);
    expect(run.x + run.width).toBeLessThanOrEqual(inkBox.x + inkBox.w + tolerance);
    expect(run.y).toBeGreaterThanOrEqual(inkBox.y - tolerance);
    expect(run.y + run.height).toBeLessThanOrEqual(inkBox.y + inkBox.h + tolerance);
  });

  it('rotates a SQUARE /Rotate 90 page, whose dimensions cannot tell the frames apart', async () => {
    // A square page renders to 200×200 px in BOTH frames: only the page's own
    // /Rotate says which one the engine produced. Assuming "already displayed"
    // wrote the layer beside the ink (the D4 defect on a square page).
    receivedPngs.length = 0;
    const giga = await getEngine();

    const displayed = rasterWithBar(200, 200, 20, 80, 100, 120);
    const unrotated = rotateCcw(displayed);
    expect([unrotated.width, unrotated.height]).toEqual([200, 200]);

    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 100, 0); // square 100×100 pt MediaBox → 200×200 px at scale 2
    doc.deletePage(2);
    expect(
      doc.addImage(1, giga.rgbaToPng(unrotated.rgba, unrotated.width, unrotated.height), 0, 0, 100, 100, 1),
    ).toBe(true);
    expect(doc.rotatePage(1, 90)).toBe(true);
    const pdfBytes = doc.save();
    doc.close();

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(result.wordsAdded).toBe(1);
    // The recognizer must see the DISPLAYED frame (the bar horizontal again).
    expect(receivedPngs).toHaveLength(1);
    const sent = giga.decodePng(receivedPngs[0]!)!;
    expect(Array.from(sent.rgba)).toEqual(Array.from(displayed.rgba));

    // Same ink box as the non-square case: user x∈[50,60], y∈[10,40].
    const inkBox = { x: 50, y: 10, w: 10, h: 30 };
    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.rotation).toBe(90);
    const tolerance = 3;
    expect(run.x).toBeGreaterThanOrEqual(inkBox.x - tolerance);
    expect(run.x + run.width).toBeLessThanOrEqual(inkBox.x + inkBox.w + tolerance);
    expect(run.y).toBeGreaterThanOrEqual(inkBox.y - tolerance);
    expect(run.y + run.height).toBeLessThanOrEqual(inkBox.y + inkBox.h + tolerance);
  });

  it('keeps a straight page byte-for-byte identical in appearance (no regression)', async () => {    receivedPngs.length = 0;
    const giga = await getEngine();

    const page = rasterWithBar(200, 100, 40, 120, 40, 60);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(page.rgba, page.width, page.height), 0, 0, 100, 50, 1);
    const pdfBytes = doc.save();
    doc.close();

    const before = giga.decodePng(new Uint8Array((await (async () => {
      const d = giga.open(pdfBytes);
      const png = d.renderPage(1, 2);
      d.close();
      return png;
    })())))!;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });
    expect(result.wordsAdded).toBe(1);

    const out = giga.open(result.bytes);
    const after = giga.decodePng(out.renderPage(1, 2))!;
    out.close();

    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);
    expect(Array.from(after.rgba)).toEqual(Array.from(before.rgba));
  });

  it('extractOcrBlocks returns bboxes that land on the scanned ink of a /Rotate page', async () => {
    receivedPngs.length = 0;
    const giga = await getEngine();

    const displayed = rasterWithBar(100, 200, 20, 80, 100, 120);
    const unrotated = rotateCcw(displayed);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(unrotated.rgba, unrotated.width, unrotated.height), 0, 0, 100, 50, 1);
    doc.rotatePage(1, 90);
    const pdfBytes = doc.save();
    doc.close();

    const { extractOcrBlocks } = await import('../../src/parse/ocr-blocks');
    const result = await extractOcrBlocks(pdfBytes, { dpi: 144, granularity: 'word' });

    expect(result.pagesProcessed).toBe(1);
    expect(result.blocks).toHaveLength(1);
    // Same ink box as above: user x∈[50,60], y∈[10,40].
    const bbox = result.blocks[0]!.bbox;
    expect(bbox.x).toBeCloseTo(50, 0);
    expect(bbox.y).toBeCloseTo(10, 0);
    expect(bbox.w).toBeCloseTo(10, 0);
    expect(bbox.h).toBeCloseTo(30, 0);
  });

  it('falls back to the engine frame when the DISPLAYED frame reads sideways', async () => {
    // The page is authored upright in its /MediaBox and displayed sideways, so
    // the recognizer reads the displayed frame as noise (as the real service
    // does: 29 characters instead of 1571). The pipeline must then recognise the
    // engine's own frame and place that text ON the ink — without ever making a
    // readable displayed frame pay for a second pass.
    const giga = await getEngine();

    // Engine frame: 200×100 px, the bar is HORIZONTAL (upright text).
    const source = rasterWithBar(200, 100, 40, 120, 40, 60);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0); // 100×50 pt MediaBox → 200×100 px at scale 2
    doc.deletePage(2);
    expect(
      doc.addImage(1, giga.rgbaToPng(source.rgba, source.width, source.height), 0, 0, 100, 50, 1),
    ).toBe(true);
    expect(doc.rotatePage(1, 90)).toBe(true);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = uprightOnlyRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    // Displayed frame first (sideways), then the engine frame (upright).
    expect(receivedPngs).toHaveLength(2);
    const first = giga.decodePng(receivedPngs[0]!)!;
    const second = giga.decodePng(receivedPngs[1]!)!;
    expect([first.width, first.height]).toEqual([100, 200]);
    expect([second.width, second.height]).toEqual([200, 100]);

    expect(result.wordsAdded).toBe(1);
    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();

    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    // The readable frame's text, drawn along the ink (rotation 0 in user space).
    expect(run.text).toBe('LIGNE');
    expect(run.rotation).toBe(0);
    // Ink box in user space: x∈[20,60], y∈[20,30].
    const tolerance = 3;
    expect(run.x).toBeGreaterThanOrEqual(20 - tolerance);
    expect(run.x + run.width).toBeLessThanOrEqual(60 + tolerance);
    expect(run.y).toBeGreaterThanOrEqual(20 - tolerance);
    expect(run.y + run.height).toBeLessThanOrEqual(30 + tolerance);
  });

  it('never pays for a second pass when the displayed frame reads upright', async () => {
    const giga = await getEngine();

    const displayed = rasterWithBar(100, 200, 20, 80, 100, 120);
    const unrotated = rotateCcw(displayed);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(unrotated.rgba, unrotated.width, unrotated.height), 0, 0, 100, 50, 1);
    doc.rotatePage(1, 90);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = uprightOnlyRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(result.wordsAdded).toBe(1);
    // One recognition pass only — the normal case is never degraded.
    expect(receivedPngs).toHaveLength(1);
  });

  it('falls back when the recognizer returns NO confidence and only noise', async () => {
    // Confidence is optional in the service contract. With every word at 0 the
    // first pass must still be judged — on the volume of text it produced — or a
    // page displayed sideways keeps a layer of noise.
    const giga = await getEngine();

    const source = rasterWithBar(200, 100, 40, 120, 40, 60);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(source.rgba, source.width, source.height), 0, 0, 100, 50, 1);
    doc.rotatePage(1, 90);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = noConfidenceRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(receivedPngs).toHaveLength(2);
    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.text).toBe('LIGNE');
    expect(runs[0]!.rotation).toBe(0);
  });

  it('compares both frames on a ROTATED page when no confidence is reported', async () => {
    // Confidence is absent, so nothing but the volume of text can judge the first
    // pass — and a page displayed upside-down reads 88 – 95 % of its characters,
    // which volume cannot tell apart from a readable frame. A rotated page
    // without confidence therefore always compares both frames.
    const giga = await getEngine();

    const displayed = rasterWithBar(100, 200, 20, 80, 100, 120);
    const unrotated = rotateCcw(displayed);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(unrotated.rgba, unrotated.width, unrotated.height), 0, 0, 100, 50, 1);
    doc.rotatePage(1, 90);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = noConfidenceRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(result.wordsAdded).toBe(1);
    // The displayed frame reads here, yet the page is rotated and the service
    // reported no confidence: both frames are compared and the better one kept.
    expect(receivedPngs).toHaveLength(2);
    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();
    expect(runs[0]!.text).toBe('LIGNE');
  });

  it('recovers an upside-down page when no confidence is reported', async () => {
    const giga = await getEngine();

    // Engine frame: the ink sits in the UPPER half (upright text).
    const source = rasterWithBar(200, 100, 40, 120, 20, 40);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(source.rgba, source.width, source.height), 0, 0, 100, 50, 1);
    doc.rotatePage(1, 180);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = noConfidenceUpsideDownRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    // Both frames recognised; the engine frame (upright) reads better.
    expect(receivedPngs).toHaveLength(2);
    const out = giga.open(result.bytes);
    const runs = out.textElements(1);
    out.close();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.text).toBe('LIGNE');
    expect(runs[0]!.rotation).toBe(0);
  });

  it('makes ONE pass on a straight page when no confidence is reported', async () => {
    // A straight page has no second frame to compare: the rule never costs it a
    // pass, whatever the service reports.
    const giga = await getEngine();

    const page = rasterWithBar(200, 100, 40, 120, 20, 40);
    const doc = giga.open(giga.txtToPdf(' '));
    doc.addPage(100, 50, 0);
    doc.deletePage(2);
    doc.addImage(1, giga.rgbaToPng(page.rgba, page.width, page.height), 0, 0, 100, 50, 1);
    const pdfBytes = doc.save();
    doc.close();

    recogniseRaster = noConfidenceUpsideDownRecognizer;

    const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
    const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

    expect(result.wordsAdded).toBe(1);
    expect(receivedPngs).toHaveLength(1);
  });
});

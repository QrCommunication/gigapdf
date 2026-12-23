/**
 * Editable OCR on a `/Rotate` page — real engine, stubbed recognizer.
 *
 * The editable pipeline used to refuse a rotated page outright: a patch is
 * painted with `addImage`, which places an UNROTATED bitmap. The searchable mode
 * now recognises the frame that reads; the same recognition can drive the
 * editable mode, because only the WRITING differs — the synthesised patch is
 * turned back to the page's own frame before it is placed.
 *
 * These tests prove the whole chain on the RENDERED output, in both cases:
 *   - a page whose DISPLAYED frame reads (patch synthesised in the displayed
 *     frame, turned back before `addImage`);
 *   - a page displayed sideways (the orientation fallback recognises the
 *     engine's frame, and the patch is synthesised there directly).
 *
 * The D5 guarantees must hold on a rotated page too: the text-free render of the
 * output shows no residual ink and no grey halo inside the patched region, and
 * the visible text lands where the scanned glyphs were.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEngine } from '../../src/wasm';
import type { NativeOcrWord } from '../../src/ocr-engine';

interface Raster {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Every raster the recognizer was shown, in call order. */
const shown: Raster[] = [];

/**
 * A recognizer that behaves like the real service: it returns the ink bounding
 * box as one word, confident when the box is wide (upright text) and doubtful
 * when it is tall (sideways text).
 */
function inkBoxRecognizer(raster: Raster): NativeOcrWord[] {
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
  if (maxX < minX) return [];
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  return [
    {
      text: 'LIGNE',
      x: minX,
      y: minY,
      w,
      h,
      confidence: w >= h * 2 ? 0.95 : 0.5,
      model: 'fake',
    },
  ];
}

vi.mock('../../src/ocr-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ocr-engine')>();
  return {
    ...actual,
    getOcrWords: vi.fn(async (png: Uint8Array) => {
      const giga = await getEngine();
      const decoded = giga.decodePng(png);
      if (!decoded) throw new Error('the fake recognizer could not decode the PNG');
      shown.push(decoded);
      return inkBoxRecognizer(decoded);
    }),
  };
});

import { makeEditableOcrPdf } from '../../src/parse/ocr-editable';

const SCALE = 2;

/** A white raster with black rectangles (glyph-like strokes). */
function scanWithStrokes(
  width: number,
  height: number,
  strokes: { x: number; y: number; w: number; h: number }[],
): Raster {
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (const stroke of strokes) {
    for (let y = stroke.y; y < stroke.y + stroke.h; y++) {
      for (let x = stroke.x; x < stroke.x + stroke.w; x++) {
        const i = (y * width + x) * 4;
        rgba[i] = 0;
        rgba[i + 1] = 0;
        rgba[i + 2] = 0;
      }
    }
  }
  return { width, height, rgba };
}

/** 90° counter-clockwise: old (x, y) → new (y, W-1-x); new dims (H, W). */
function rotateCcw(source: Raster): Raster {
  const { width, height, rgba } = source;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = ((width - 1 - x) * height + y) * 4;
      out[di] = rgba[si]!;
      out[di + 1] = rgba[si + 1]!;
      out[di + 2] = rgba[si + 2]!;
      out[di + 3] = rgba[si + 3]!;
    }
  }
  return { width: height, height: width, rgba: out };
}

/** An image-only page holding `image`, rotated by `/Rotate 90`. */
async function buildRotatedPage(image: Raster, boxWidth: number, boxHeight: number) {
  const giga = await getEngine();
  const doc = giga.open(giga.txtToPdf(' '));
  doc.addPage(boxWidth, boxHeight, 0);
  doc.deletePage(2);
  doc.addImage(1, giga.rgbaToPng(image.rgba, image.width, image.height), 0, 0, boxWidth, boxHeight, 1);
  doc.rotatePage(1, 90);
  const bytes = doc.save();
  doc.close();
  return bytes;
}

/** The ink bounding box of a raster, in its own pixels. */
function inkBox(raster: Raster) {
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
 * Assert the D5 guarantees on the rendered output: the patched region of the
 * text-free render holds no residual ink and no grey halo, and the visible run
 * sits where the scanned glyphs were.
 */
async function expectCleanReplacement(
  pdfBytes: Uint8Array,
  resultBytes: Uint8Array,
  pageHeight: number,
  expectedOcrCalls: number,
) {
  const giga = await getEngine();
  const original = giga.decodePng((() => {
    const doc = giga.open(pdfBytes);
    const png = doc.renderPage(1, SCALE);
    doc.close();
    return png;
  })())!;
  const ink = inkBox(original);

  const doc = giga.open(resultBytes);
  const runs = doc.textElements(1);
  const images = doc.imageElements(1);
  const background = giga.decodePng(doc.renderPageNoText(1, SCALE))!;
  doc.close();

  expect(runs).toHaveLength(1);
  const run = runs[0]!;
  expect(run.renderingMode).toBe(0);
  expect(run.text).toBe('LIGNE');

  // The patch is the small image the pipeline added (the scan is the other one).
  const patch = images.find(
    (image) => image.pixelWidth < original.width || image.pixelHeight < original.height,
  );
  expect(patch, 'the pipeline placed no patch').toBeDefined();

  // The patch must cover the scanned glyphs — in the page's OWN frame, which is
  // what `addImage` paints and what the engine renders.
  const patchRect = {
    left: Math.round(patch!.x * SCALE),
    top: Math.round((pageHeight - (patch!.y + patch!.height)) * SCALE),
    width: Math.round(patch!.width * SCALE),
    height: Math.round(patch!.height * SCALE),
  };
  expect(patchRect.left).toBeLessThanOrEqual(ink.left);
  expect(patchRect.top).toBeLessThanOrEqual(ink.top);
  expect(patchRect.left + patchRect.width).toBeGreaterThanOrEqual(ink.left + ink.width);
  expect(patchRect.top + patchRect.height).toBeGreaterThanOrEqual(ink.top + ink.height);

  // D5: no residual ink and no halo inside the patched region.
  let residual = 0;
  let halo = 0;
  for (let y = patchRect.top; y < patchRect.top + patchRect.height; y++) {
    for (let x = patchRect.left; x < patchRect.left + patchRect.width; x++) {
      if (x < 0 || y < 0 || x >= background.width || y >= background.height) continue;
      const i = (y * background.width + x) * 4;
      const luma = (background.rgba[i]! + background.rgba[i + 1]! + background.rgba[i + 2]!) / 3;
      if (luma < 128) residual++;
      else if (luma < 200) halo++;
    }
  }
  expect(residual).toBe(0);
  expect(halo).toBe(0);

  expect(shown).toHaveLength(expectedOcrCalls);
  return { run, ink };
}

describe('makeEditableOcrPdf — /Rotate 90 page', () => {
  beforeEach(() => {
    shown.length = 0;
  });

  it('patches a page whose DISPLAYED frame reads (patch turned back before addImage)', async () => {
    // Displayed frame: 100×200 px, glyph-like strokes spread horizontally.
    const displayed = scanWithStrokes(100, 200, [
      { x: 20, y: 100, w: 3, h: 20 },
      { x: 32, y: 100, w: 3, h: 20 },
      { x: 44, y: 100, w: 3, h: 20 },
      { x: 56, y: 100, w: 3, h: 20 },
      { x: 68, y: 100, w: 3, h: 20 },
    ]);
    // The engine renders the unrotated frame: 200×100 px, the same strokes turned.
    const pdfBytes = await buildRotatedPage(rotateCcw(displayed), 100, 50);

    const result = await makeEditableOcrPdf(pdfBytes, { dpi: 144, force: true });

    expect(result.status).toBe('ok');
    expect(result.masksAdded).toBe(1);
    expect(result.wordsAdded).toBe(1);
    expect(result.linesSkipped).toBe(0);

    // The displayed frame reads: ONE recognition pass, no fallback.
    await expectCleanReplacement(pdfBytes, result.bytes, 50, 1);
  }, 120_000);

  it('patches a page DISPLAYED SIDEWAYS (the fallback recognises the engine frame)', async () => {
    // Engine frame: 200×100 px, glyph-like strokes spread horizontally — so the
    // DISPLAYED frame shows them sideways and reads as noise.
    const engineRaster = scanWithStrokes(200, 100, [
      { x: 40, y: 40, w: 3, h: 20 },
      { x: 52, y: 40, w: 3, h: 20 },
      { x: 64, y: 40, w: 3, h: 20 },
      { x: 76, y: 40, w: 3, h: 20 },
      { x: 88, y: 40, w: 3, h: 20 },
      { x: 100, y: 40, w: 3, h: 20 },
      { x: 112, y: 40, w: 3, h: 20 },
    ]);
    const pdfBytes = await buildRotatedPage(engineRaster, 100, 50);

    const result = await makeEditableOcrPdf(pdfBytes, { dpi: 144, force: true });

    expect(result.status).toBe('ok');
    expect(result.masksAdded).toBe(1);
    expect(result.wordsAdded).toBe(1);

    // Displayed frame first (sideways), then the engine frame.
    await expectCleanReplacement(pdfBytes, result.bytes, 50, 2);
  }, 120_000);
});

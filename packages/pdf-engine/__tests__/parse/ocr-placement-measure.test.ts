/**
 * Versioned measurement of the searchable layer's PLACEMENT (audit D4/D7).
 *
 * The audit measured, on a `/Rotate 90` page, a median gap of 172.6 pt between
 * each written run and the ink it must cover, 8.7 % of runs within 10 pt and
 * 56.5 % of runs on blank paper. These tests keep those metrics in the repository
 * so a future change to the OCR pipelines is measured, not guessed.
 *
 * Ground truth is the ink of the raster the ENGINE rendered, mapped to user
 * space with rotation 0 — the same ink whichever frame the recognizer read, so
 * the measurement never assumes which frame the pipeline chose. The recognizer
 * is a fake one that reads the ink bands of whatever PNG it is handed, so no
 * service is needed and the suite always runs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEngine } from '../../src/wasm';
import type { NativeOcrWord } from '../../src/ocr-engine';
import {
  buildImageOnlyPage,
  expectedBoxes,
  inkBandWords,
  measurePlacement,
  rasterWithBar,
  rotateCcw,
  uprightOnlyRecognizer,
  type PlacementMetrics,
  type Raster,
} from './ocr-measure-helpers';

/** Every recognizer call: the raster it was shown and the words it returned. */
const recognizerCalls: { raster: Raster; words: NativeOcrWord[] }[] = [];
let recognise: (raster: Raster) => NativeOcrWord[] = inkBandWords;

vi.mock('../../src/ocr-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ocr-engine')>();
  return {
    ...actual,
    getOcrWords: vi.fn(async (png: Uint8Array) => {
      const giga = await getEngine();
      const decoded = giga.decodePng(png);
      if (!decoded) throw new Error('the fake recognizer could not decode the PNG');
      const words = recognise(decoded);
      recognizerCalls.push({ raster: decoded, words });
      return words;
    }),
  };
});

const SCALE = 2;

/** Run the searchable pipeline on a synthetic page and measure the layer. */
async function measure(page: {
  image: Raster;
  boxWidth: number;
  boxHeight: number;
  rotate: 0 | 90 | 180 | 270;
  recognizer?: (raster: Raster) => NativeOcrWord[];
}): Promise<{ metrics: PlacementMetrics; ocrCalls: number; runs: number }> {
  const giga = await getEngine();
  const pdfBytes = buildImageOnlyPage(giga, page.image, page.boxWidth, page.boxHeight, page.rotate);
  const info = { width: page.boxWidth, height: page.boxHeight };

  recognise = page.recognizer ?? inkBandWords;
  recognizerCalls.length = 0;

  const { makeSearchablePdf } = await import('../../src/parse/ocr-searchable');
  const result = await makeSearchablePdf(pdfBytes, { dpi: 144, force: true });

  const output = giga.open(result.bytes);
  const runs = output.textElements(1);
  output.close();

  const engineDoc = giga.open(pdfBytes);
  const engineRaster = giga.decodePng(engineDoc.renderPage(1, SCALE));
  engineDoc.close();
  if (!engineRaster) throw new Error('the engine raster could not be decoded');

  const inkBoxes = [
    ...expectedBoxes(inkBandWords(engineRaster), info, 0, engineRaster.width).values(),
  ];
  const expected = new Map(
    runs.map((run, index) => [run.text, inkBoxes[Math.min(index, inkBoxes.length - 1)]!]),
  );

  return {
    metrics: measurePlacement(runs, expected, engineRaster, info.height, SCALE),
    ocrCalls: recognizerCalls.length,
    runs: runs.length,
  };
}

describe('searchable OCR — placement metrics', () => {
  beforeEach(() => {
    recognise = inkBandWords;
    recognizerCalls.length = 0;
  });

  it('straight page — the layer sits on the ink', async () => {
    const { metrics, ocrCalls, runs } = await measure({
      image: rasterWithBar(200, 100, 40, 120, 40, 60),
      boxWidth: 100,
      boxHeight: 50,
      rotate: 0,
    });
    console.info('[measure] straight page', metrics, `ocrCalls=${ocrCalls}`);

    expect(runs).toBe(1);
    expect(ocrCalls).toBe(1);
    expect(metrics.matched).toBe(1);
    expect(metrics.medianGap).toBeLessThanOrEqual(1);
    expect(metrics.within10Pct).toBe(100);
    expect(metrics.onBlankPct).toBe(0);
  });

  it('/Rotate 90 page — the layer sits on the ink', async () => {
    // The engine renders the unrotated frame, so the page is built from the
    // displayed raster turned back.
    const displayed = rasterWithBar(100, 200, 20, 80, 100, 120);
    const { metrics, ocrCalls, runs } = await measure({
      image: rotateCcw(displayed),
      boxWidth: 100,
      boxHeight: 50,
      rotate: 90,
    });
    console.info('[measure] /Rotate 90 page', metrics, `ocrCalls=${ocrCalls}`);

    expect(runs).toBe(1);
    // A readable displayed frame never pays for a second recognition pass.
    expect(ocrCalls).toBe(1);
    expect(metrics.medianGap).toBeLessThanOrEqual(1);
    expect(metrics.within10Pct).toBe(100);
    expect(metrics.containedPct).toBe(100);
    expect(metrics.onBlankPct).toBe(0);
  });

  it('/Rotate 90 SQUARE page — the dimensions cannot tell the frames apart', async () => {
    const displayed = rasterWithBar(200, 200, 20, 80, 100, 120);
    const { metrics, ocrCalls } = await measure({
      image: rotateCcw(displayed),
      boxWidth: 100,
      boxHeight: 100,
      rotate: 90,
    });
    console.info('[measure] /Rotate 90 square page', metrics, `ocrCalls=${ocrCalls}`);

    expect(ocrCalls).toBe(1);
    expect(metrics.medianGap).toBeLessThanOrEqual(1);
    expect(metrics.within10Pct).toBe(100);
    expect(metrics.containedPct).toBe(100);
    expect(metrics.onBlankPct).toBe(0);
  });

  it('/Rotate 90 page DISPLAYED SIDEWAYS — the fallback keeps the layer on the ink', async () => {
    // Authored upright in its /MediaBox, displayed sideways: the recognizer reads
    // the displayed frame as noise and the pipeline falls back to the engine's
    // frame (2 calls), placing that text on the same ink.
    const { metrics, ocrCalls, runs } = await measure({
      image: rasterWithBar(200, 100, 40, 120, 40, 60),
      boxWidth: 100,
      boxHeight: 50,
      rotate: 90,
      recognizer: uprightOnlyRecognizer,
    });
    console.info('[measure] /Rotate 90 displayed sideways', metrics, `ocrCalls=${ocrCalls}`);

    expect(runs).toBe(1);
    expect(ocrCalls).toBe(2);
    expect(metrics.medianGap).toBeLessThanOrEqual(1);
    expect(metrics.within10Pct).toBe(100);
    expect(metrics.containedPct).toBe(100);
    expect(metrics.onBlankPct).toBe(0);
  });
});

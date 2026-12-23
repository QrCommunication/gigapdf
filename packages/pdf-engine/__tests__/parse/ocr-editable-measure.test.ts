/**
 * Versioned measurement of the EDITABLE pipeline on a REAL scan (audit D5).
 *
 * The audit measured, on a real scanned birth certificate: `status: "ok"` with
 * 38 runs and 33 patches, yet a 387 px ink residue inside the stamp, a grey halo
 * and background rectangles painted over the stamp and the signature. This suite
 * keeps those metrics in the repository.
 *
 * Opt-in — it needs a real scanned PDF and the OCR service:
 *
 *   OCR_MEASURE_PDF=/path/to/scan.pdf OCR_SERVICE_URL=http://127.0.0.1:8177 \
 *     npx vitest run __tests__/parse/ocr-editable-measure.test.ts
 *
 * Skipped otherwise, so the default run stays offline and deterministic.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getEngine } from '../../src/wasm';
import { getOcrWords } from '../../src/ocr-engine';
import { makeEditableOcrPdf, MIN_REPLACEMENT_SIZE_RATIO } from '../../src/parse/ocr-editable';
import { measureEditable } from './ocr-measure-helpers';

const scanPath = process.env['OCR_MEASURE_PDF'];
const describeMeasure = scanPath ? describe : describe.skip;

const SCALE = 2;

describeMeasure('editable OCR — real-scan measurement (opt-in)', () => {
  it('writes no patch that leaves ink, a halo or a too-small replacement', async () => {
    const pdfBytes = new Uint8Array(readFileSync(scanPath!));
    const giga = await getEngine();
    const doc = giga.open(pdfBytes);
    const info = doc.pageInfo(1);
    const originalPng = doc.renderPage(1, SCALE);
    doc.close();
    const original = giga.decodePng(originalPng);
    if (!original) throw new Error('the original raster could not be decoded');

    // The recognizer's own boxes for the same raster — they give the size each
    // replacement should have been drawn at.
    const words = await getOcrWords(originalPng, { model: 'latin' });

    const result = await makeEditableOcrPdf(pdfBytes, {
      dpi: 144,
      force: true,
      languages: ['alpha'],
    });
    const metrics = measureEditable(giga, original, result.bytes, info, words, result, SCALE);
    console.info('[measure] editable real scan', metrics, `recognizedWords=${words.length}`);

    if (result.status !== 'ok') {
      // Nothing was baked: the output must be the EXACT original input.
      expect(result.bytes).toBe(pdfBytes);
    }
    // The three D5 invariants: no residual ink, no halo, no tiny replacement.
    expect(metrics.residue).toBe(0);
    expect(metrics.linesOver20).toBe(0);
    expect(metrics.worstResidue).toBe(0);
    expect(metrics.halo).toBe(0);
    expect(metrics.sizeRatioMin).toBeGreaterThanOrEqual(MIN_REPLACEMENT_SIZE_RATIO);
  }, 600_000);
});

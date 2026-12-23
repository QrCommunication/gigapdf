/**
 * Save optimizer — re-serialises a PDF through the WASM engine
 * (`@qrcommunication/gigapdf-lib`) with `GigaPdfDoc.saveCompressed()`.
 *
 * What it actually does: it re-opens the bytes, subsets embedded fonts and
 * Flate-compresses every stream longer than 64 bytes that carries no `/Filter`
 * yet (a stream is only replaced when compression actually shrinks it), then
 * writes a CLASSIC cross-reference table. It does NOT deduplicate objects, does
 * NOT drop unreferenced objects and does NOT pack objects into object streams:
 * the whole object map is written back as-is, only renumbered 1..N (any
 * pre-existing `/ObjStm` / `/XRef` stream of the input is dropped and rewritten
 * by the serializer). Any engine failure is caught, logged as a warning, and the
 * input bytes are returned untouched (`optimized: false`).
 *
 * Linearization (fast web view) is not performed by the engine; the
 * `linearize` option is kept for signature compatibility but ignored.
 *
 * No internal caller since the watermark flows serialise their stamped document
 * in a single pass (`doc.saveCompressed()`); it stays exported for hosts that
 * need to re-compress bytes they did not produce themselves.
 */

import { getEngine } from '../wasm';
import { engineLogger } from '../utils/logger';

export interface OptimizeSaveOptions {
  /** Skip the optimization pass and return the input bytes as-is. */
  skipRecompress?: boolean;
  /** Reserved for compatibility (the engine does not linearize). */
  linearize?: boolean;
}

export interface OptimizeSaveResult {
  bytes: Uint8Array;
  /** True if the engine actually re-compressed the bytes; false on fallback. */
  optimized: boolean;
  inputBytes: number;
  outputBytes: number;
}

export async function optimizeAndSave(
  pdfLibBytes: Uint8Array,
  options: OptimizeSaveOptions = {},
): Promise<OptimizeSaveResult> {
  const { skipRecompress = false } = options;

  if (skipRecompress) {
    return {
      bytes: pdfLibBytes,
      optimized: false,
      inputBytes: pdfLibBytes.byteLength,
      outputBytes: pdfLibBytes.byteLength,
    };
  }

  try {
    const giga = await getEngine();
    const doc = giga.open(pdfLibBytes);
    try {
      const bytes = doc.saveCompressed();
      engineLogger.info('optimize-save: pdf re-compressed via wasm engine', {
        inputBytes: pdfLibBytes.byteLength,
        outputBytes: bytes.byteLength,
        ratio: Number((bytes.byteLength / Math.max(1, pdfLibBytes.byteLength)).toFixed(2)),
      });
      return {
        bytes,
        optimized: true,
        inputBytes: pdfLibBytes.byteLength,
        outputBytes: bytes.byteLength,
      };
    } finally {
      doc.close();
    }
  } catch (err) {
    engineLogger.warn('optimize-save: optimization failed, returning input bytes', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      bytes: pdfLibBytes,
      optimized: false,
      inputBytes: pdfLibBytes.byteLength,
      outputBytes: pdfLibBytes.byteLength,
    };
  }
}

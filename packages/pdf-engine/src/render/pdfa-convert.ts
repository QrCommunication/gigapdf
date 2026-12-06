/**
 * PDF/A conversion via the WASM engine (`@qrcommunication/gigapdf-lib`).
 *
 * Native engine path. The selected level is forwarded to the SDK, including
 * tagged level-A variants, so the returned bytes and result metadata agree.
 */

import { getEngine } from '../wasm';
import { engineLogger } from '../utils/logger';

export type PdfAVariant =
  | 'pdfa-1b'
  | 'pdfa-1a'
  | 'pdfa-2b'
  | 'pdfa-2u'
  | 'pdfa-2a'
  | 'pdfa-3b';

export interface PdfAConversionResult {
  bytes: Uint8Array;
  variant: PdfAVariant;
  inputBytes: number;
  outputBytes: number;
}

export class PdfAConversionError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'PdfAConversionError';
  }
}

export async function convertToPdfA(
  pdfBytes: Uint8Array,
  variant: PdfAVariant = 'pdfa-2u',
): Promise<PdfAConversionResult> {
  try {
    const giga = await getEngine();
    const doc = giga.open(pdfBytes);
    try {
      const bytes = doc.toPdfA(variant);
      engineLogger.info('pdfa-convert: PDF converted at the selected level', {
        variant,
        inputBytes: pdfBytes.byteLength,
        outputBytes: bytes.byteLength,
      });
      return { bytes, variant, inputBytes: pdfBytes.byteLength, outputBytes: bytes.byteLength };
    } finally {
      doc.close();
    }
  } catch (err) {
    if (err instanceof PdfAConversionError) throw err;
    throw new PdfAConversionError(
      `PDF/A conversion failed: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
}

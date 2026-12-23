/**
 * Plain-text / RTF → PDF conversion, powered entirely by the in-house
 * zero-dependency engine (`@qrcommunication/gigapdf-lib`). No third-party
 * library.
 *
 * Both wrappers accept either a decoded `string` or raw `Uint8Array` bytes so
 * callers holding a buffer (e.g. a freshly uploaded file) don't have to decode
 * themselves. Plain text is decoded as UTF-8; an RTF buffer goes to the
 * engine's byte entry, because a `\binN` payload is not text.
 */

import { PDFEngineError } from '../errors';
import { getEngine } from '../wasm';

/** Decode `Uint8Array` input as UTF-8; pass a `string` through unchanged. */
function toText(input: string | Uint8Array): string {
  return typeof input === 'string' ? input : new TextDecoder('utf-8').decode(input);
}

/**
 * Render plain text into a paginated PDF.
 *
 * @param text - The text, as a `string` or UTF-8 `Uint8Array`.
 * @returns The PDF bytes (always starts with `%PDF`).
 * @throws {PDFEngineError} if the engine returns an empty document.
 */
export async function textToPdf(text: string | Uint8Array): Promise<Uint8Array> {
  const giga = await getEngine();
  const pdf = giga.txtToPdf(toText(text));
  if (pdf.length === 0) {
    throw new PDFEngineError('could not convert text to PDF (empty result)', 'PDF_TEXT_CONVERT_FAILED');
  }
  return pdf;
}

/**
 * Render an RTF document into a paginated PDF.
 *
 * @param rtf - The RTF source, as a `string` or raw `Uint8Array` (the bytes of
 *   an RTF file, which may carry a `\binN` binary payload).
 * @returns The PDF bytes (always starts with `%PDF`).
 * @throws {PDFEngineError} if the RTF is unrecognized or the result is empty.
 */
export async function rtfToPdf(rtf: string | Uint8Array): Promise<Uint8Array> {
  const giga = await getEngine();
  // A `Uint8Array` may hold a `\binN` payload: those bytes are arbitrary (they
  // may contain `{`, `}`, `\` and sequences that are not UTF-8), so decoding
  // them as UTF-8 first corrupts the payload and shifts every offset after it —
  // the rest of the document is then lost. Prefer the engine's byte entry when
  // the installed SDK exposes it; older SDKs only have the string one.
  const bytesEngine = giga as unknown as {
    rtfToPdfBytes?: (rtf: Uint8Array) => Uint8Array;
  };
  const pdf =
    typeof rtf !== 'string' && typeof bytesEngine.rtfToPdfBytes === 'function'
      ? bytesEngine.rtfToPdfBytes(rtf)
      : giga.rtfToPdf(toText(rtf));
  if (pdf.length === 0) {
    throw new PDFEngineError(
      'could not convert RTF to PDF (unrecognized or empty content)',
      'PDF_RTF_CONVERT_FAILED',
    );
  }
  return pdf;
}

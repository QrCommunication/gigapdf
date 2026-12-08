/**
 * Shared mapping for `PDFEncryptedError`, thrown by `openDocument` when a PDF
 * is opened without the required password.
 *
 * Contract: 422 + a stable machine-readable `password_required` code so
 * clients can prompt for a password instead of surfacing a generic 500, and
 * a static message that leaks no engine internals.
 */

import { PDFEncryptedError } from '@giga-pdf/pdf-engine';

/** True when `error` is the engine's "encrypted, password required" error. */
export function isPDFEncryptedError(error: unknown): error is PDFEncryptedError {
  return error instanceof PDFEncryptedError;
}

/** 422 response with the `password_required` code and no technical details. */
export function pdfEncryptedResponse(): Response {
  return new Response(
    JSON.stringify({
      success: false,
      code: 'password_required',
      error: 'PDF is encrypted. Provide a password to decrypt it first.',
    }),
    { status: 422, headers: { 'Content-Type': 'application/json' } },
  );
}

/** Minimal shape of the raw WASM engine needed for encryption detection. */
interface EncryptionInspector {
  encryptionInfo(pdf: Uint8Array): { encrypted: boolean };
}

/**
 * True when `bytes` is an encrypted PDF, detected without decrypting — the
 * same probe pdf-engine's `openDocument` runs before `giga.open`. Routes that
 * call the raw engine directly must run this check themselves, because
 * `giga.open` throws the same generic Error for encrypted and corrupt input.
 * An inspection failure means "cannot prove encryption" → false, so corrupt
 * files keep their existing error path.
 */
export function isEncryptedPdfBytes(giga: EncryptionInspector, bytes: Uint8Array): boolean {
  try {
    return giga.encryptionInfo(bytes).encrypted;
  } catch {
    return false;
  }
}

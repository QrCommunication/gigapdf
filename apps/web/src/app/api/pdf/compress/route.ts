/**
 * PDF Compression route.
 *
 * POST /api/pdf/compress
 *
 * Form fields (multipart/form-data):
 *   file       — PDF file (required)
 *   optimize   — "true" | "false". Accepted for backward compatibility and
 *                ignored: the compact serializer it used to select is now the
 *                default for every request that does not ask for `linearize`.
 *   linearize  — "true" | "false" (default false). Serialise as a linearized
 *                ("Fast Web View") PDF via the engine's saveLinearized so a web
 *                viewer can render page 1 before the whole file downloads.
 *   version    — "1.7" | "2.0" (default "1.7"). %PDF-x.y header banner applied
 *                to the output.
 *
 * Default (no `linearize`): one pass of the engine's compact serializer —
 * PDF 1.5+ object streams + a cross-reference stream, the most compact
 * ISO 32000-1 output.
 *
 * Returns the (re-)serialised PDF as application/pdf with size headers:
 *   X-Original-Size   — input size in bytes
 *   X-Compressed-Size — output size in bytes
 *   X-Kept-Original   — "true" when re-serialising did not make the file
 *                       smaller: the uploaded bytes are returned unchanged.
 *
 * A small, already compact PDF can grow when it is re-serialised (object
 * streams and an xref stream have a fixed cost), and the route used to hand
 * that bigger file back as the "compressed" result. Compression now never
 * returns a larger file. Linearize is the exception: it is asked for its
 * structure (Fast Web View), not for its size.
 */

import { NextResponse } from 'next/server';
import {
  openDocument,
  closeDocument,
  PDFCorruptedError,
  PDFEncryptedError,
  PDFParseError,
} from '@giga-pdf/pdf-engine';
import { requireSession } from '@/lib/auth-helpers';
import { sanitizeContentDisposition } from '@/lib/content-disposition';
import { serverLogger } from '@/lib/server-logger';
import { validatePdfFile } from '@/lib/request-validation';

/** PDF file-version banner accepted by the engine's structural serializers. */
type PdfVersion = '1.7' | '2.0';

/**
 * The engine's `saveLinearized()` throws a `PDFLinearizeError` when the document
 * cannot be linearized (no catalog, no page tree, zero pages): the document
 * itself is fine, only Fast Web View is unavailable, so it is a **422**, not a
 * 500 — and never an engine trap. Matched on the SDK's stable `code` / `name`
 * rather than an `instanceof`, so the route keeps working across SDK versions.
 */
function isLinearizeUnsupported(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, name } = error as { code?: unknown; name?: unknown };
  return code === 'PDF_LINEARIZE_UNSUPPORTED' || name === 'PDFLinearizeError';
}

/**
 * The PDF response, with the uploaded bytes instead of the candidate when the
 * candidate is not smaller (unless the caller asked for a structure, not a
 * size, see linearize).
 */
function compressedPdfResponse(
  file: File,
  original: Uint8Array,
  candidate: Uint8Array,
  { keepSmaller }: { keepSmaller: boolean },
): Response {
  const keptOriginal = keepSmaller && candidate.byteLength >= original.byteLength;
  const bytes = keptOriginal ? original : candidate;
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': sanitizeContentDisposition(file.name),
      'Content-Length': String(bytes.byteLength),
      'X-Original-Size': String(original.byteLength),
      'X-Compressed-Size': String(bytes.byteLength),
      'X-Kept-Original': String(keptOriginal),
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    const formData = await request.formData();

    const fileValidation = validatePdfFile(formData.get('file'));
    if (!fileValidation.ok) return fileValidation.response;
    const file = fileValidation.file;

    const arrayBuffer = await file.arrayBuffer();
    const original = new Uint8Array(arrayBuffer);
    const originalSize = original.byteLength;

    const linearize = formData.get('linearize') === 'true';
    const version: PdfVersion = formData.get('version') === '2.0' ? '2.0' : '1.7';

    // Compact (object/xref streams) or Fast Web View (linearized) output. Both
    // engine serializers already Flate-compress every stream, so they replace
    // the default round-trip pipeline rather than chaining onto it. Linearize
    // wins when both are requested (the two structures are mutually exclusive).
    if (linearize) {
      const openHandle = await openDocument(Buffer.from(arrayBuffer));
      try {
        const bytes = openHandle._doc.saveLinearized(version);

        serverLogger.info('api.pdf.compress', {
          originalSize,
          compressedSize: bytes.byteLength,
          mode: 'linearized',
          version,
        });

        return compressedPdfResponse(file, original, bytes, { keepSmaller: false });
      } finally {
        closeDocument(openHandle);
      }
    }

    // Default (and `optimize=true`, which is now the same thing): one pass of the
    // compact serializer — object streams + a cross-reference stream.
    //
    // This used to chain `saveDocument()` then `optimizeAndSave()`, but both call
    // the engine's `saveCompressed()`, which writes a CLASSIC xref with no object
    // streams: the second pass undid the first one's work. Measured on real
    // documents the default gained 0 % to -0.6 %, against -15.4 % for this
    // serializer — the route's `keepSmaller` guard then handed back the
    // uncompressed upload, so the caller got a file that was never compressed.
    const handle = await openDocument(Buffer.from(arrayBuffer));
    let bytes: Uint8Array;
    try {
      bytes = handle._doc.saveOptimized({
        objectStreams: true,
        xrefStreams: true,
        version,
      });
    } finally {
      closeDocument(handle);
    }

    serverLogger.info('api.pdf.compress', {
      originalSize,
      compressedSize: bytes.byteLength,
      mode: 'compact',
      version,
    });

    return compressedPdfResponse(file, original, bytes, { keepSmaller: true });
  } catch (error: unknown) {
    if (error instanceof PDFEncryptedError) {
      return NextResponse.json(
        { success: false, error: 'PDF is encrypted — decrypt it before compressing.' },
        { status: 422 },
      );
    }
    if (error instanceof PDFCorruptedError || error instanceof PDFParseError) {
      return NextResponse.json(
        { success: false, error: 'PDF file is corrupted.' },
        { status: 422 },
      );
    }
    if (isLinearizeUnsupported(error)) {
      serverLogger.info('api.pdf.compress', { mode: 'linearized', linearizeUnsupported: true });
      return NextResponse.json(
        {
          success: false,
          error: 'This document cannot be linearized (Fast Web View is unavailable for it).',
        },
        { status: 422 },
      );
    }
    serverLogger.error('api.pdf.compress', { error });
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to compress PDF.',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 },
    );
  }
}

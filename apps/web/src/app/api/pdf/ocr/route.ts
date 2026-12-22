/**
 * PDF OCR route — rasterises each page with the WASM engine and recognises it
 * via the host OCR microservice.
 *
 * POST /api/pdf/ocr
 *
 * Form fields (multipart/form-data):
 *   file       — PDF file (required)
 *   output     — "text" (default) | "searchable" | "editable"
 *                "text"       → JSON with the extracted text per page
 *                "searchable" → PDF binary with an INVISIBLE text layer
 *                               drawn over every image-only page (the PDF
 *                               becomes selectable/searchable). `pages` is
 *                               ignored in this mode — page selection is
 *                               automatic (pages without extractable text,
 *                               or all pages with force=true).
 *                "editable"   → PDF binary where each scanned text background is
 *                               reconstructed from surrounding pixels (form rules
 *                               and gradients preserved) and a REAL visible OCR
 *                               text run is laid on top for in-editor correction.
 *                               `pages` is ignored (automatic selection).
 *   pages      — JSON array of 1-based page numbers (optional, default all;
 *                output="text" only)
 *   lang       — OCR language hint (default "fra+eng"). For searchable/editable
 *                output it selects the recognizer when `scripts` is absent
 *                (ISO 639-2 codes → writing system, see lib/ocr-scripts.ts).
 *   dpi        — 144 | 200 | 300 (default 144)
 *   format     — "text" | "hocr" (default "text"; output="text" only)
 *   force      — "true" to OCR every page even those that already contain
 *                extractable text (output="searchable"/"editable" only)
 *   handwriting — "true" to also recognize HANDWRITTEN Latin text on demand
 *                (output="searchable"/"editable" only). Latin scripts only;
 *                never auto-detected. Defaults to printed text.
 *   pageRange  — JSON {"from":N,"to":M} (1-based, inclusive) to restrict OCR to
 *                a contiguous page range, e.g. {"from":3,"to":3} for "current
 *                page only" (output="searchable"/"editable" only). Omit to
 *                process the whole document (default).
 *
 * Returns (output="text") JSON:
 *   {
 *     success: true,
 *     pages: [{ pageNumber, text, hocr? }, ...],
 *     fullText: string
 *   }
 *
 * Returns (output="searchable"|"editable") the PDF binary (application/pdf) with:
 *   X-Ocr-Pages-Processed — number of pages that went through OCR
 *   X-Ocr-Words-Added     — number of OCR words written
 *   X-Ocr-Masks-Added     — number of reconstructed background patches (legacy header name)
 *
 * Returns 503 if the OCR engine is unavailable.
 */

import { NextResponse } from 'next/server';
import {
  ocrPdf,
  makeSearchablePdf,
  makeEditableOcrPdf,
  OcrUnavailableError,
  isOcrAvailable,
} from '@giga-pdf/pdf-engine';
import { PDFCorruptedError } from '@giga-pdf/pdf-engine';

/**
 * The legacy writing-system tokens the OCR dialogs send in the `scripts` field.
 * They are forwarded to makeSearchablePdf / makeEditableOcrPdf, which map them
 * to a single forced OCR-service recognizer (`X-Ocr-Model`). Validating here
 * just drops garbage; the engine maps any unknown token to Latin defensively.
 */
const LEGACY_SCRIPT_TOKENS = new Set<string>([
  'alpha',
  'cyrillic',
  'arabic',
  'hebrew',
  'devanagari',
  'tamil',
  'telugu',
  'kannada',
  'cjk',
  'chinese',
  'chinese_simplified',
  'chinese_traditional',
  'japanese',
  'korean',
]);

/**
 * Parse + validate the optional `scripts` form field: a JSON array of writing-
 * system tokens to recognize, e.g. `["alpha"]` (Latin) or `["cjk"]` (Chinese).
 * Unknown values are dropped. Returns `undefined` when the field is absent or
 * yields no valid token — the engine then omits `X-Ocr-Model` and the OCR
 * service auto-selects a recognizer per line.
 */
function parseScripts(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const scripts = parsed.filter(
    (s): s is string => typeof s === 'string' && LEGACY_SCRIPT_TOKENS.has(s),
  );
  return scripts.length > 0 ? scripts : undefined;
}

/**
 * Parse the optional `pageRange` form field used by the searchable/editable
 * modes to restrict OCR to a contiguous 1-based page range (inclusive) — e.g.
 * `{"from":3,"to":3}` for the "current page only" scope. Returns `undefined`
 * (whole-document default) when the field is absent or malformed. The engine
 * clamps the range against the document, so bounds are only sanity-checked here
 * (positive integers); `from`/`to` order is normalised downstream.
 */
function parsePageRange(raw: string | null): { from: number; to: number } | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { from, to } = parsed as { from?: unknown; to?: unknown };
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    (from as number) < 1 ||
    (to as number) < 1
  ) {
    return undefined;
  }
  return { from: from as number, to: to as number };
}
import { requireSession } from '@/lib/auth-helpers';
import { sanitizeContentDisposition } from '@/lib/content-disposition';
import { serverLogger } from '@/lib/server-logger';
import { validatePdfFile } from '@/lib/request-validation';
import { scriptsFromLanguageCodes } from '@/lib/ocr-scripts';

export async function POST(request: Request): Promise<Response> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    const formData = await request.formData();

    const fileValidation = validatePdfFile(formData.get('file'));
    if (!fileValidation.ok) return fileValidation.response;
    const file = fileValidation.file;

    const lang = (formData.get('lang') as string | null) ?? 'fra+eng';
    if (!/^[a-z]+(\+[a-z]+)*$/.test(lang)) {
      return NextResponse.json(
        { success: false, error: 'lang must match the OCR format e.g. "fra+eng".' },
        { status: 400 },
      );
    }

    const dpiRaw = formData.get('dpi') as string | null;
    const dpi = dpiRaw ? Number(dpiRaw) : 144;
    if (![144, 200, 300].includes(dpi)) {
      return NextResponse.json(
        { success: false, error: 'dpi must be 144, 200 or 300.' },
        { status: 400 },
      );
    }

    const output = ((formData.get('output') as string | null) ?? 'text') as
      | 'text'
      | 'searchable'
      | 'editable';
    if (output !== 'text' && output !== 'searchable' && output !== 'editable') {
      return NextResponse.json(
        { success: false, error: 'output must be "text", "searchable" or "editable".' },
        { status: 400 },
      );
    }

    const format = ((formData.get('format') as string | null) ?? 'text') as 'text' | 'hocr';
    if (format !== 'text' && format !== 'hocr') {
      return NextResponse.json(
        { success: false, error: 'format must be "text" or "hocr".' },
        { status: 400 },
      );
    }

    // ─── Searchable / editable output: PDF binary response ─────────────────
    //  searchable → invisible text layer (appearance preserved)
    //  editable   → scan masked + real visible text laid on top (editable)
    if (output === 'searchable' || output === 'editable') {
      const force = (formData.get('force') as string | null) === 'true';
      // Writing systems to recognize: the explicit `scripts` (OCR dialogs), else
      // the ones implied by `lang` (tools page, default "fra+eng"). Never leave
      // it empty: the service's per-line auto-selection read French scans with
      // the Hebrew model (garbage text, ~80 s per page instead of ~10 s).
      const languages =
        parseScripts(formData.get('scripts') as string | null) ?? scriptsFromLanguageCodes(lang);
      // Opt-in Latin handwriting recognition (printed text only by default).
      const handwriting = (formData.get('handwriting') as string | null) === 'true';
      // Optional "current page only" scope: restrict OCR to a 1-based page range.
      const pageRange = parsePageRange(formData.get('pageRange') as string | null);
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      const result =
        output === 'editable'
          ? await makeEditableOcrPdf(bytes, { dpi: dpi as 144 | 200 | 300, force, languages, handwriting, pageRange })
          : await makeSearchablePdf(bytes, { dpi: dpi as 144 | 200 | 300, force, languages, handwriting, pageRange });

      const headers: Record<string, string> = {
        'Content-Type': 'application/pdf',
        'Content-Disposition': sanitizeContentDisposition(file.name),
        'Content-Length': String(result.bytes.byteLength),
        'X-Ocr-Pages-Processed': String(result.pagesProcessed),
        'X-Ocr-Words-Added': String(result.wordsAdded),
      };
      if ('masksAdded' in result) {
        headers['X-Ocr-Masks-Added'] = String(result.masksAdded);
      }
      if ('linesSkipped' in result) {
        headers['X-Ocr-Lines-Skipped'] = String(result.linesSkipped);
      }

      return new Response(Buffer.from(result.bytes), { status: 200, headers });
    }

    let pages: number[] | undefined;
    const pagesRaw = formData.get('pages') as string | null;
    if (pagesRaw) {
      try {
        const parsed = JSON.parse(pagesRaw);
        if (Array.isArray(parsed) && parsed.every((p) => Number.isInteger(p) && p >= 1)) {
          pages = parsed;
        } else {
          throw new Error('Invalid pages');
        }
      } catch {
        return NextResponse.json(
          { success: false, error: 'pages must be a JSON array of positive integers.' },
          { status: 400 },
        );
      }
    }

    const arrayBuffer = await file.arrayBuffer();
    const result = await ocrPdf(new Uint8Array(arrayBuffer), {
      pages,
      lang,
      dpi: dpi as 144 | 200 | 300,
      format,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error: unknown) {
    if (error instanceof OcrUnavailableError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 503 },
      );
    }
    if (error instanceof PDFCorruptedError) {
      return NextResponse.json(
        { success: false, error: 'PDF file is corrupted.' },
        { status: 422 },
      );
    }
    serverLogger.error('api.pdf.ocr', { error });
    return NextResponse.json(
      {
        success: false,
        error: 'OCR failed.',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 },
    );
  }
}

// GET /api/pdf/ocr/availability — frontend uses this to enable/disable the OCR button.
export async function GET(): Promise<Response> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;
  const available = await isOcrAvailable();
  return NextResponse.json({ available });
}

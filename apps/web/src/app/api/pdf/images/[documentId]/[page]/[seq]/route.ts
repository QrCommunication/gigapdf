/**
 * Embedded-image binary route.
 *
 * GET /api/pdf/images/{documentId}/{page}/{seq}
 *   → the image's encoded bytes (`image/jpeg`, `image/png`, `image/jp2`).
 *
 * `seq` is the page-local IMAGE ordinal — the same counter
 * `extractImageElementsByPage` numbers its elements with (it advances for every
 * image the engine reports, including the ones it filters out for being
 * hairlines), which `extractImages` mirrors as `source.resourceName`
 * (`img_{seq}`). The editor loads a parsed image's pixels through this route
 * instead of carrying them in the scene graph: a 13-page scan inlined 15.9 MB of
 * base64 into the parse response, and an image-heavy document used to transfer
 * and decode every one of them for nothing.
 */

import 'server-only';

import { NextResponse } from 'next/server';
import { extractImages } from '@giga-pdf/pdf-engine';
import { fetchSessionPdfBytes } from '@/lib/document-bytes';
import { serverLogger } from '@/lib/server-logger';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ documentId: string; page: string; seq: string }> },
): Promise<Response> {
  const { documentId, page, seq } = await params;
  const pageNumber = Number(page);
  const ordinal = Number(seq);
  if (
    !documentId ||
    !Number.isInteger(pageNumber) ||
    pageNumber < 1 ||
    !Number.isInteger(ordinal) ||
    ordinal < 0
  ) {
    return NextResponse.json(
      { success: false, error: 'documentId, a 1-based page and a 0-based seq are required.' },
      { status: 400 },
    );
  }

  const fetched = await fetchSessionPdfBytes(documentId, {
    authorization: request.headers.get('Authorization'),
    cookie: request.headers.get('Cookie'),
  });
  if (!fetched.ok) {
    return NextResponse.json(
      { success: false, error: fetched.error },
      { status: fetched.status },
    );
  }

  try {
    const images = await extractImages(fetched.bytes, pageNumber, { includeDataUrls: true });
    const image = images.find((candidate) => candidate.source.resourceName === `img_${ordinal}`);
    const dataUrl = image?.source.dataUrl;
    if (!image || !dataUrl) {
      return NextResponse.json(
        { success: false, error: `No image ${ordinal} on page ${pageNumber}.` },
        { status: 404 },
      );
    }
    const comma = dataUrl.indexOf(',');
    const bytes = Buffer.from(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl, 'base64');
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': image.source.mimeType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err) {
    serverLogger.error('[api/pdf/images] Image extraction failed', {
      documentId,
      page: pageNumber,
      seq: ordinal,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { success: false, error: 'Could not extract the image from the document.' },
      { status: 422 },
    );
  }
}

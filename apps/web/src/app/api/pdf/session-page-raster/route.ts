/**
 * Raster d'une page de document de SESSION, rendu par le serveur.
 *
 * POST /api/pdf/session-page-raster
 *
 * Pourquoi : le navigateur télécharge normalement le binaire COMPLET pour
 * rasteriser le fond de page (renderer WASM). Sur un scan de plusieurs
 * centaines de Mo, c'est un mur : l'éditeur s'ouvre mais le canvas reste blanc
 * pendant tout le téléchargement. Ce endpoint rend la page **sans son texte**
 * (`renderPageNoText`, exactement le même raster que le fond de l'éditeur) et
 * renvoie un PNG : le client peut alors afficher page par page sans jamais
 * télécharger le binaire.
 *
 * Request (application/json) :
 *   { documentId: string, page: number, scale?: number }
 *   Authorization: Bearer <JWT>   (forwarded to Python backend)
 *
 * Response (200): image/png
 *   X-Image-Width / X-Image-Height — dimensions en pixels
 *
 * Error codes: 400, 401, 404, 422, 500, 502, 504
 */

import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { renderPageNoTextPng } from "@giga-pdf/pdf-engine";
import { serverLogger } from "@/lib/server-logger";
import { PYTHON_BACKEND_URL } from "@/lib/python-backend-url";

/** Maximum time (ms) to wait for Python to stream back the PDF bytes. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

const RequestBodySchema = z.object({
  documentId: z
    .string({ error: "documentId is required and must be a string" })
    .min(1, "documentId cannot be empty"),
  page: z.number().int("page must be an integer").min(1, "page must be >= 1"),
  scale: z.number().positive().max(4).optional().default(1.5),
});

export async function POST(request: NextRequest): Promise<Response> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return NextResponse.json(
      { success: false, error: "Missing or malformed Authorization header." },
      { status: 401 },
    );
  }

  let parsed: ReturnType<typeof RequestBodySchema.safeParse>;
  try {
    parsed = RequestBodySchema.safeParse(await request.json());
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 },
    );
  }
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid request body.", details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { documentId, page, scale } = parsed.data;
  const downloadUrl = `${PYTHON_BACKEND_URL}/api/v1/documents/${encodeURIComponent(
    documentId,
  )}/download`;

  let pdfBuffer: Buffer;
  try {
    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), DOWNLOAD_TIMEOUT_MS);
    let pythonResponse: globalThis.Response;
    try {
      pythonResponse = await fetch(downloadUrl, {
        method: "GET",
        headers: { Authorization: authHeader },
        signal: abortController.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (pythonResponse.status === 404) {
      return NextResponse.json(
        { success: false, error: "Document session not found." },
        { status: 404 },
      );
    }
    if (pythonResponse.status === 401 || pythonResponse.status === 403) {
      return NextResponse.json(
        { success: false, error: "Authentication rejected by backend." },
        { status: 401 },
      );
    }
    if (!pythonResponse.ok) {
      return NextResponse.json(
        { success: false, error: "Failed to retrieve PDF from backend." },
        { status: 502 },
      );
    }
    pdfBuffer = Buffer.from(await pythonResponse.arrayBuffer());
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      return NextResponse.json(
        { success: false, error: "Backend timed out while retrieving PDF." },
        { status: 504 },
      );
    }
    return NextResponse.json(
      { success: false, error: "Failed to connect to backend." },
      { status: 502 },
    );
  }

  try {
    const rendered = await renderPageNoTextPng(pdfBuffer, page, scale);
    if (!rendered) {
      return NextResponse.json(
        { success: false, error: `Page ${page} is out of range.` },
        { status: 422 },
      );
    }
    return new NextResponse(Buffer.from(rendered.bytes), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "X-Image-Width": String(rendered.width),
        "X-Image-Height": String(rendered.height),
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error: unknown) {
    serverLogger.error("[api/pdf/session-page-raster] render failed", {
      documentId,
      page,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { success: false, error: "Failed to render the page." },
      { status: 500 },
    );
  }
}

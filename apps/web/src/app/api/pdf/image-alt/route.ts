import "server-only";

import { NextResponse } from "next/server";
import { GigaPdfEngine, type GigaPdfDoc } from "@qrcommunication/gigapdf-lib";
import { requireSession } from "@/lib/auth-helpers";
import { sanitizeContentDisposition } from "@/lib/content-disposition";
import { serverLogger } from "@/lib/server-logger";
import { validatePdfFile } from "@/lib/request-validation";
import { isEncryptedPdfBytes, pdfEncryptedResponse } from "../encrypted-error";

let enginePromise: Promise<GigaPdfEngine> | null = null;
function getEngine(): Promise<GigaPdfEngine> {
  enginePromise ??= GigaPdfEngine.loadDefault();
  return enginePromise;
}

function badRequest(error: string): Response {
  return NextResponse.json({ success: false, error }, { status: 400 });
}

export async function POST(request: Request): Promise<Response> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    const form = await request.formData();
    const fileValidation = validatePdfFile(form.get("file"));
    if (!fileValidation.ok) return fileValidation.response;
    const file = fileValidation.file;

    const page = Number(form.get("page"));
    if (!Number.isInteger(page) || page < 1) {
      return badRequest("page must be a positive integer.");
    }
    const imageIndex = Number(form.get("imageIndex"));
    if (!Number.isInteger(imageIndex) || imageIndex < 0) {
      return badRequest("imageIndex must be a non-negative integer.");
    }
    const alt = form.get("alt");
    if (typeof alt !== "string" || !alt.trim()) {
      return badRequest("alt must be a non-empty description.");
    }
    if (alt.length > 2_000) {
      return badRequest("alt must not exceed 2000 characters.");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const giga = await getEngine();
    if (isEncryptedPdfBytes(giga, bytes)) return pdfEncryptedResponse();
    let doc: GigaPdfDoc | null = null;
    try {
      doc = giga.open(bytes);
      if (!doc.setImageAlt(page, imageIndex, alt.trim())) {
        return NextResponse.json(
          { success: false, error: "The page/index does not resolve to an image." },
          { status: 422 }
        );
      }
      const result = doc.toTagged({ pdfUa: true });
      return new Response(Buffer.from(result), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": sanitizeContentDisposition(file.name),
          "Content-Length": String(result.byteLength),
          "Cache-Control": "no-store",
        },
      });
    } finally {
      doc?.close();
    }
  } catch (error: unknown) {
    serverLogger.warn("api.pdf.image-alt.failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { success: false, error: "Failed to set the image alternative text." },
      { status: 422 }
    );
  }
}

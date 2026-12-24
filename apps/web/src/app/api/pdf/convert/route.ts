/**
 * HTML/URL to PDF Conversion route
 *
 * POST /api/pdf/convert
 * Converts HTML content or a URL to a PDF document using the in-house engine.
 *
 * Request body (JSON):
 * {
 *   source:              "html" | "url"  (required)
 *   html?:               string          (required when source="html")
 *   url?:                string          (required when source="url")
 *   format?:             "A4" | "Letter" | "Legal" | "Tabloid" (default: "A4")
 *   landscape?:          boolean         (default: false)
 *   margin?:             string | { top, right, bottom, left }  (default: "20mm")
 *   printBackground?:    boolean         (default: true)
 *   scale?:              number          (default: 1)
 *   waitForNetworkIdle?: boolean         (default: true)
 *   timeout?:            number          (ms, default: 15000, max enforced: 15000)
 *   fitToPage?:          boolean         (default: false, browser-like sizing)
 *   fitMinScale?:        number          (default: 2/3; 0.5 favours complete content)
 *   customCSS?:          string
 *   headers?:            Record<string, string>
 *   outputFilename?:     string          (default: "converted.pdf")
 * }
 *
 * Returns the generated PDF as application/pdf binary. When the engine reports
 * uncovered characters, `X-GigaPDF-Uncovered-Glyphs` carries their U+ code points.
 *
 * Security:
 *   - SSRF prevention: DNS pre-flight + per-fetch request guard (page, redirect
 *     hops, and every external sub-resource the engine asks the host to fetch)
 *   - Private/reserved IP ranges are blocked (RFC 1918, link-local, loopback, …)
 *   - Optional domain allowlist via URL_TO_PDF_DOMAIN_ALLOWLIST env var
 *   - URL fetch timeout capped at 15 s to limit resource abuse
 */

import { NextResponse } from "next/server";
import { htmlToPDF, readHtmlUncoveredGlyphs, urlToPDFSafe } from "@giga-pdf/pdf-engine";
import type { ConvertOptions } from "@giga-pdf/pdf-engine";
import {
  validateUrlForPdfConversion,
  shouldBlockFetchRequest,
  SsrfBlockedError,
} from "@/lib/security/url-validation";
import { serverLogger } from "@/lib/server-logger";
import { requireSession } from "@/lib/auth-helpers";
import { sanitizeContentDisposition } from "@/lib/content-disposition";

// Maximum fetch timeout for URL-to-PDF conversions.
// A generous per-user timeout is fine for HTML (no external fetch), but for
// URL mode we cap tightly to limit the attack surface and resource usage.
const URL_TO_PDF_TIMEOUT_MS = 15_000;

function readFitMinScale(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0 && parsed <= 1
    ? parsed
    : undefined;
}

export async function POST(request: Request): Promise<Response> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { success: false, error: "Request body must be valid JSON." },
        { status: 400 }
      );
    }

    const source = body.source as string | undefined;
    if (source !== "html" && source !== "url") {
      return NextResponse.json(
        { success: false, error: 'source must be "html" or "url".' },
        { status: 400 }
      );
    }

    const outputFilename = (body.outputFilename as string | undefined) ?? "converted.pdf";

    const options: ConvertOptions = {
      format: (body.format as ConvertOptions["format"]) ?? "A4",
      landscape: Boolean(body.landscape),
      margin: body.margin as ConvertOptions["margin"],
      printBackground: body.printBackground !== false,
      scale: typeof body.scale === "number" ? body.scale : 1,
      waitForNetworkIdle: body.waitForNetworkIdle !== false,
      timeout: typeof body.timeout === "number" ? body.timeout : 30000,
      fitToPage: body.fitToPage === true || body.fitToPage === "true",
      fitMinScale: readFitMinScale(body.fitMinScale),
      customCSS: body.customCSS as string | undefined,
      headers: body.headers as Record<string, string> | undefined,
    };

    let pdfBuffer: Buffer;

    if (source === "html") {
      const html = body.html as string | undefined;
      if (!html || typeof html !== "string" || html.trim() === "") {
        return NextResponse.json(
          { success: false, error: 'html is required when source is "html".' },
          { status: 400 }
        );
      }
      pdfBuffer = await htmlToPDF(html, options);
    } else {
      // -----------------------------------------------------------------------
      // URL → PDF: full SSRF prevention pipeline
      // -----------------------------------------------------------------------
      const url = body.url as string | undefined;
      if (!url || typeof url !== "string") {
        return NextResponse.json(
          { success: false, error: 'url is required when source is "url".' },
          { status: 400 }
        );
      }

      // Step 1 — Pre-flight: parse, protocol check, allowlist, DNS resolution.
      // Throws SsrfBlockedError for private/blocked targets, Error for bad URLs.
      try {
        await validateUrlForPdfConversion(url);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          serverLogger.warn("[SSRF-BLOCKED] Request rejected before fetch", {
            ip: err.blockedIp,
          });
          return NextResponse.json(
            { success: false, error: "The provided URL is not permitted." },
            { status: 422 }
          );
        }
        // Bad URL or DNS failure — surface as 400.
        return NextResponse.json(
          {
            success: false,
            error: err instanceof Error ? err.message : "Invalid URL.",
          },
          { status: 400 }
        );
      }

      // Step 2 — engine conversion (the host fetches the page + every external
      // sub-resource on the engine's behalf) with:
      //   • Hard timeout cap (15 s)
      //   • A per-fetch guard that blocks redirects/resources to private IPs
      const safeOptions = {
        ...options,
        // Cap timeout regardless of what the caller requested.
        timeout: Math.min(
          typeof options.timeout === "number" ? options.timeout : URL_TO_PDF_TIMEOUT_MS,
          URL_TO_PDF_TIMEOUT_MS
        ),
        // Block any request (including redirect targets) that resolve to a
        // private/reserved address — defence-in-depth against SSRF via redirects.
        shouldBlockRequest: async (requestUrl: string): Promise<boolean> => {
          if (shouldBlockFetchRequest(requestUrl)) return true;
          try {
            await validateUrlForPdfConversion(requestUrl);
            return false;
          } catch (error) {
            serverLogger.warn("[SSRF-BLOCKED] Host fetch intercepted", {
              requestUrl,
              reason: error instanceof Error ? error.message : "Unknown validation error",
            });
            return true;
          }
        },
      };

      pdfBuffer = await urlToPDFSafe(url, safeOptions);
    }

    const uncoveredGlyphs = await readHtmlUncoveredGlyphs(pdfBuffer);

    return new Response(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": sanitizeContentDisposition(outputFilename),
        "Content-Length": String(pdfBuffer.byteLength),
        ...(uncoveredGlyphs
          ? { "X-GigaPDF-Uncovered-Glyphs": uncoveredGlyphs }
          : {}),
      },
    });
  } catch (error: unknown) {
    serverLogger.error("[api/pdf/convert] Unhandled error", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { success: false, error: "Failed to convert to PDF." },
      { status: 500 }
    );
  }
}

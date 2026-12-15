/**
 * Editable-OCR pipeline — turns a scanned (image-only) PDF into one whose text
 * is BOTH visible and editable, by masking the scanned glyphs and laying real
 * OCR text on top.
 *
 * This is the ONLY OCR mode where masking the source pixels is acceptable
 * (product decision): the user explicitly asked to EDIT the recognized text, so
 * we replace the scanned background of each text zone with its local background
 * colour and place a fresh text run over it. Contrast with
 * {@link makeSearchablePdf}, which adds an INVISIBLE layer and never alters the
 * page's appearance (used for search/selection only — left untouched).
 *
 * Pipeline (offline, fully in the WASM engine):
 *   1. Select pages WITHOUT extractable text (or every page with `force`).
 *   2. Map the requested scripts to a single forced OCR-service recognizer
 *      (shared logic with the searchable pipeline via `scriptTokensToOcrModel`).
 *   3. For each page:
 *        a. `renderPage` → PNG (POST-rotation). The SAME PNG feeds OCR and
 *           background sampling, so image pixels align 1:1 with the word boxes.
 *        b. `getOcrWords(png)` → word boxes (image pixels, top-left origin, y
 *           down) from the host OCR microservice.
 *        c. Group words into LINES (fewer, cleaner masks than per-word; the fill
 *           stays homogeneous over a whole line).
 *        d. For each line: sample the local background colour from the RGBA ring
 *           around the line bbox (median of the perimeter pixels; white fallback)
 *           and paint an opaque rectangle over the line in PDF user space —
 *           hiding the scanned glyphs.
 *        e. For each word: draw a REAL VISIBLE text run with `addText` (render
 *           mode 0) in a genuine embedded Unicode font (`embedFont` + the bundled
 *           Liberation Sans TTF) — NOT the invisible `addTextLayer` (render mode 3)
 *           used by the searchable pipeline. The run is placed by
 *           `ocrWordToVisiblePlacement`, which fits the font's em-box to the bbox
 *           height (descenders inside the mask) and conservatively shrinks the font
 *           to fit the bbox width (`addText` has no horizontal-scale operand).
 *   4. After a re-parse, the engine surfaces these runs as ordinary editable text
 *      elements (visible + selectable), with NO scan showing through underneath.
 *
 * A line is only masked + re-drawn when the embedded font actually carries every
 * glyph of its words (checked via `webFontCoverage`, identified by the EXACT new
 * fontId — not a same-name homonym). Lines the font cannot render (e.g. CJK /
 * Arabic with the Latin bundled face) are left EXACTLY as scanned — no mask, no
 * text — so they never become white zones or `.notdef` tofu.
 *
 * Atomicity / no fake success: if no visible font can be embedded, or an `addText`
 * fails after its line was masked, the whole operation aborts and the EXACT original
 * bytes are restored (`status: "failed"`), never a partial PDF with a masked hole.
 * When nothing renderable was baked, the original bytes are returned untouched
 * (`status: "noop"`) without a rewrite. The mask fallback on a dark scan uses the
 * page background (not white) so it never paints a white zone over a dark page.
 *
 * Order matters: every mask rectangle is painted BEFORE the text of the same
 * page, so the content-stream paint order is [scan] → [masks] → [text].
 */

import type { GigaPdfEngine } from "@qrcommunication/gigapdf-lib";
import { getEngine } from "../wasm";
import { getOcrWords, scriptTokensToOcrModel, type NativeOcrWord } from "../ocr-engine";
import { engineLogger } from "../utils/logger";
import { loadBundledFontBytes } from "../utils/bundled-fonts";
import { extractPlainText } from "./structured-text";
import {
  filterPagesByRange,
  ocrWordToVisiblePlacement,
  type MakeSearchablePdfOptions,
  type OcrWordBox,
  type PdfPlacementContext,
} from "./ocr-searchable";
import { ocrWordToPdfBox, pdfBoxToImageRect } from "./ocr-blocks";

/** Options for {@link makeEditableOcrPdf} (same surface as the searchable mode). */
export type MakeEditableOcrPdfOptions = MakeSearchablePdfOptions;

export interface MakeEditableOcrPdfResult {
  bytes: Uint8Array;
  /** Number of pages that went through the OCR pipeline. */
  pagesProcessed: number;
  /** Number of OCR words written as editable text. */
  wordsAdded: number;
  /** Number of background masks painted (one per recognized line). */
  masksAdded: number;
  /**
   * Explicit outcome — never a fake success:
   *  - `ok`: visible text + masks were baked and saved.
   *  - `noop`: nothing was renderable/changed; `bytes` is the EXACT original input
   *    (no rewrite), counts are 0.
   *  - `failed`: the operation was aborted (no visible font, or an `addText` failed
   *    after masking); `bytes` is the EXACT original input restored atomically so
   *    no partial PDF with a masked hole is ever returned. See {@link error}.
   */
  status: "ok" | "noop" | "failed";
  /** Human-readable reason when `status === "failed"`. */
  error?: string;
}

/** A decoded raster page: raw RGBA pixels + dimensions (top-left origin). */
interface DecodedPage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** An axis-aligned image-pixel rectangle (top-left origin, y down). */
interface ImageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** White, used when the local background cannot be sampled. */
const WHITE_RGB = 0xffffff;

/** Black, the default ink colour when the glyph colour cannot be sampled. */
const BLACK_RGB = 0x000000;

/**
 * The real Unicode face embedded for the visible OCR text. Liberation Sans is a
 * glyf TrueType bundled with the package (`utils/bundled-fonts`); `embedFont`
 * turns it into an Identity-H Type0 font with a `/ToUnicode` CMap, so `addText`
 * draws genuine glyphs (render mode 0) that stay selectable and extractable.
 */
const OCR_FONT_FAMILY = "LiberationSans-Regular";

/**
 * Real vertical metrics of the bundled Liberation Sans Regular face (hhea table,
 * unitsPerEm 2048): ascent 1854, descent −434. Used to fit the visible em-box to
 * the OCR bbox height and to lift the baseline so descenders stay inside the mask.
 */
const OCR_FONT_ASCENT_RATIO = 1854 / 2048;
const OCR_FONT_DESCENT_RATIO = 434 / 2048;

/**
 * Minimum total per-channel contrast (vs the local background) for a pixel to
 * count as ink. Glyph cores contrast strongly; anti-aliased fringes and the
 * background itself fall below this and are excluded from the ink estimate.
 */
const INK_CONTRAST_THRESHOLD = 90;

/** Normalise a rotation angle to 0|90|180|270. */
function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const wrapped = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return (wrapped === 90 || wrapped === 180 || wrapped === 270 ? wrapped : 0) as 0 | 90 | 180 | 270;
}

/** Median of a numeric list (lower-middle for even counts). 0 for an empty list. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

/**
 * Sample the local background colour around an image-pixel rectangle by taking
 * the median of the opaque pixels on a thin ring just OUTSIDE the rect (so the
 * scanned glyphs inside the rect don't pollute the estimate). The ring is
 * clamped to the image; if no opaque sample is found (rect flush to an edge, or
 * fully transparent), returns `null` so the caller can fall back to white.
 *
 * Returns an `0xRRGGBB` colour (the encoding `addRectangle` expects). Pure —
 * unit-tested with inline RGBA fixtures.
 *
 * @param ring - ring thickness in pixels (defaults to 2).
 */
export function sampleBackgroundColor(
  image: DecodedPage,
  rect: ImageRect,
  ring = 2
): number | null {
  const { width: imgW, height: imgH, rgba } = image;
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) return null;

  const x0 = Math.round(rect.left);
  const y0 = Math.round(rect.top);
  const x1 = Math.round(rect.left + rect.width);
  const y1 = Math.round(rect.top + rect.height);

  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];

  const consider = (px: number, py: number): void => {
    // Skip the rect interior (the glyphs) — only sample the surrounding ring.
    if (px >= x0 && px < x1 && py >= y0 && py < y1) return;
    if (px < 0 || py < 0 || px >= imgW || py >= imgH) return;
    const idx = (py * imgW + px) * 4;
    if (rgba[idx + 3]! < 200) return; // ignore (semi-)transparent pixels
    reds.push(rgba[idx]!);
    greens.push(rgba[idx + 1]!);
    blues.push(rgba[idx + 2]!);
  };

  // Top & bottom bands (rings above and below the rect, spanning its width).
  for (let band = 1; band <= ring; band++) {
    for (let px = x0 - ring; px < x1 + ring; px++) {
      consider(px, y0 - band);
      consider(px, y1 - 1 + band);
    }
  }
  // Left & right bands (rings beside the rect, spanning its height).
  for (let band = 1; band <= ring; band++) {
    for (let py = y0; py < y1; py++) {
      consider(x0 - band, py);
      consider(x1 - 1 + band, py);
    }
  }

  if (reds.length === 0) return null;
  return (median(reds) << 16) | (median(greens) << 8) | median(blues);
}

/**
 * Estimate the ink colour of a word by taking the per-channel median of the
 * pixels INSIDE its image rect that contrast strongly with the local background
 * (`backgroundRgb`, the same colour painted by the line mask). Contrast — not
 * raw luminance — is the criterion, so this works for dark-on-light AND
 * light-on-dark scans and preserves coloured ink. Returns `null` when no
 * background image is available or no pixel contrasts (caller falls back to
 * black). Pure — unit-tested with inline RGBA fixtures.
 */
export function sampleInkColor(
  image: DecodedPage | null,
  rect: ImageRect,
  backgroundRgb: number
): number | null {
  if (!image) return null;
  const { width: imgW, height: imgH, rgba } = image;
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) return null;

  const br = (backgroundRgb >> 16) & 0xff;
  const bg = (backgroundRgb >> 8) & 0xff;
  const bb = backgroundRgb & 0xff;

  const x0 = Math.round(rect.left);
  const y0 = Math.round(rect.top);
  const x1 = Math.round(rect.left + rect.width);
  const y1 = Math.round(rect.top + rect.height);

  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  for (let py = y0; py < y1; py++) {
    if (py < 0 || py >= imgH) continue;
    for (let px = x0; px < x1; px++) {
      if (px < 0 || px >= imgW) continue;
      const idx = (py * imgW + px) * 4;
      if (rgba[idx + 3]! < 200) continue; // ignore (semi-)transparent pixels
      const r = rgba[idx]!;
      const g = rgba[idx + 1]!;
      const b = rgba[idx + 2]!;
      if (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) < INK_CONTRAST_THRESHOLD) {
        continue; // background-ish / anti-aliased fringe — not ink
      }
      reds.push(r);
      greens.push(g);
      blues.push(b);
    }
  }

  if (reds.length === 0) return null;
  return (median(reds) << 16) | (median(greens) << 8) | median(blues);
}

/**
 * Estimate the whole page's background colour as the per-channel median of a
 * coarse grid of opaque pixels. Used as the mask fallback when the per-line ring
 * sample fails (rect flush to an edge, transparent ring): on a DARK scan this
 * yields the dark background instead of white, so the mask never paints a white
 * zone over a dark page. `null` when no image is available / fully transparent
 * (caller then falls back to white). Pure — unit-tested with inline fixtures.
 */
export function samplePageBackground(image: DecodedPage | null): number | null {
  if (!image) return null;
  const { width: imgW, height: imgH, rgba } = image;
  if (imgW <= 0 || imgH <= 0 || rgba.length < imgW * imgH * 4) return null;

  const stepX = Math.max(1, Math.floor(imgW / 64));
  const stepY = Math.max(1, Math.floor(imgH / 64));
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  for (let py = 0; py < imgH; py += stepY) {
    for (let px = 0; px < imgW; px += stepX) {
      const idx = (py * imgW + px) * 4;
      if (rgba[idx + 3]! < 200) continue;
      reds.push(rgba[idx]!);
      greens.push(rgba[idx + 1]!);
      blues.push(rgba[idx + 2]!);
    }
  }
  if (reds.length === 0) return null;
  return (median(reds) << 16) | (median(greens) << 8) | median(blues);
}

/**
 * Whether the embedded font can render EVERY character of EVERY word in a line.
 * `covered` is the font's Unicode coverage set, or `null` when coverage could not
 * be determined (then we assume renderable — best effort, never silently skip).
 * A non-renderable line is left as scanned (no mask, no text) to avoid white
 * zones and `.notdef` tofu.
 */
function lineIsRenderable(line: NativeOcrWord[], covered: Set<number> | null): boolean {
  if (!covered) return true;
  return line.every((word) => {
    for (const ch of word.text) {
      if (!covered.has(ch.codePointAt(0)!)) return false;
    }
    return true;
  });
}

/**
 * Group recognized words into reading LINES. Words join a line when their
 * vertical centres fall within ~60% of the page's median word height — the same
 * robust left-to-right clustering used by the OCR-blocks extractor. Empty words
 * are dropped. Each returned line keeps its words in left-to-right order.
 */
function groupWordsIntoLines(words: NativeOcrWord[]): NativeOcrWord[][] {
  const nonEmpty = words.filter((w) => w.text.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  const heights = nonEmpty.map((w) => w.h).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] ?? 1;
  const lineTolerancePx = Math.max(medianH * 0.6, 1);

  const sorted = [...nonEmpty].sort((a, b) => a.y - b.y || a.x - b.x);

  const lines: NativeOcrWord[][] = [];
  for (const word of sorted) {
    const centreY = word.y + word.h / 2;
    const line = lines.find((group) => {
      const ref = group[group.length - 1]!;
      return Math.abs(centreY - (ref.y + ref.h / 2)) <= lineTolerancePx;
    });
    if (line) line.push(word);
    else lines.push([word]);
  }
  return lines.map((line) => [...line].sort((a, b) => a.x - b.x));
}

/** The union pixel bbox of a non-empty list of OCR words. */
function unionWordBox(line: NativeOcrWord[]): OcrWordBox {
  const left = Math.min(...line.map((w) => w.x));
  const top = Math.min(...line.map((w) => w.y));
  const right = Math.max(...line.map((w) => w.x + w.w));
  const bottom = Math.max(...line.map((w) => w.y + w.h));
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * OCR a scanned PDF into an EDITABLE one: mask each recognized line's scanned
 * background and lay real text on top. Pages that already contain extractable
 * text are skipped unless `force: true`. Returns the original bytes untouched
 * (pagesProcessed = 0) when no page needs OCR.
 */
export async function makeEditableOcrPdf(
  pdfBytes: Uint8Array,
  options: MakeEditableOcrPdfOptions = {}
): Promise<MakeEditableOcrPdfResult> {
  const { dpi = 144, force = false } = options;

  // 1. Page selection — only pages without extractable text, unless forced,
  //    then narrowed to the optional page range ("current page only" scope).
  const pageTexts = await extractPlainText(pdfBytes);
  const targetPages = filterPagesByRange(
    (force ? pageTexts : pageTexts.filter((p) => p.text.trim().length === 0)).map(
      (p) => p.pageNumber
    ),
    options.pageRange
  );

  if (targetPages.length === 0) {
    return { bytes: pdfBytes, pagesProcessed: 0, wordsAdded: 0, masksAdded: 0, status: "noop" };
  }

  const scale = dpi / 72;
  const model = scriptTokensToOcrModel(options.languages, options.handwriting);
  const giga = await getEngine();
  const doc = giga.open(pdfBytes);

  let pagesProcessed = 0;
  let wordsAdded = 0;
  let masksAdded = 0;

  try {
    // Embed a real Unicode font ONCE for the document and read its EXACT coverage.
    // Without a visible font we cannot lay editable text, and masking would only
    // create white zones — so abort and restore the original bytes (no fake success).
    const { fontObj, covered } = setupOcrFont(doc);
    if (fontObj === 0) {
      const error = "no visible font could be embedded";
      engineLogger.warn("ocr-editable: " + error + "; leaving scan untouched");
      return {
        bytes: pdfBytes,
        pagesProcessed: 0,
        wordsAdded: 0,
        masksAdded: 0,
        status: "failed",
        error,
      };
    }

    for (const pageNumber of targetPages) {
      const info = doc.pageInfo(pageNumber);
      const rotation = normalizeRotation(info.rotation);

      // The engine rasterises POST-rotation, so the image axes follow the
      // displayed page. Reconstruct the rasterised image dimensions.
      const displayedW = rotation === 90 || rotation === 270 ? info.height : info.width;
      const displayedH = rotation === 90 || rotation === 270 ? info.width : info.height;
      const ctx: PdfPlacementContext = {
        imageWidth: Math.round(displayedW * scale),
        imageHeight: Math.round(displayedH * scale),
        pageWidth: info.width,
        pageHeight: info.height,
        rotation,
      };

      // Rasterise once (POST-rotation): the SAME PNG feeds OCR recognition and
      // the background sampling, so image pixels align 1:1 with the word boxes.
      const png = doc.renderPage(pageNumber, scale);
      const words = await getOcrWords(png, model ? { model } : {});
      pagesProcessed += 1;

      const lines = groupWordsIntoLines(words);
      if (lines.length === 0) continue;

      // Decode the rendered page so we can sample backgrounds in pixels.
      // A decode failure is non-fatal: masks then fall back to white.
      const background = decodePage(giga, png);

      // 2a. Paint a background mask per RENDERABLE line (BEFORE the text, so text
      //     is on top). A line the embedded font cannot render keeps its scanned
      //     pixels — no mask, no text — so it never becomes a white zone or tofu.
      const maskedLines: { line: NativeOcrWord[]; fill: number }[] = [];
      for (const line of lines) {
        if (!lineIsRenderable(line, covered)) continue;
        const pixelBox = unionWordBox(line);
        const pdfBox = ocrWordToPdfBox(pixelBox, ctx);
        if (pdfBox.w < 0.5 || pdfBox.h < 0.5) continue;

        // Per-line ring sample, then the whole-page background (dark scans stay
        // dark — no white zone), then white only when no image could be decoded.
        const fill =
          sampleLineBackground(background, pdfBox, ctx) ??
          samplePageBackground(background) ??
          WHITE_RGB;
        // Pad the mask by ~10% of its height so anti-aliased glyph fringes from
        // the scan are fully covered (kept tight enough not to eat neighbours).
        const pad = Math.min(pdfBox.h * 0.1, 1.5);
        if (
          doc.addRectangle(
            pageNumber,
            pdfBox.x - pad,
            pdfBox.y - pad,
            pdfBox.w + pad * 2,
            pdfBox.h + pad * 2,
            null,
            fill,
            0,
            1
          )
        ) {
          masksAdded += 1;
          maskedLines.push({ line, fill });
        }
      }

      // 2b. Draw REAL VISIBLE text (render mode 0) on top of the masks, one run
      //     per word, in the embedded Unicode font. The VISIBLE placement fits the
      //     em-box to the bbox height (descenders inside the mask) and shrinks the
      //     font to fit the bbox width (no overflow / double text). Only words whose
      //     line mask succeeded are drawn. Ink colour is sampled from the scan
      //     (black fallback) to preserve the original text colour.
      for (const { line, fill } of maskedLines) {
        for (const word of line) {
          const wordRect = { left: word.x, top: word.y, width: word.w, height: word.h };
          // Helvetica's AFM advances are exact for Liberation Sans ASCII runs.
          // For non-ASCII text the core falls back to 556/1000 em and can badly
          // underestimate wide Cyrillic/Greek glyphs, so use a conservative 1.2 em
          // per non-ASCII code point and keep exact AFM widths for ASCII characters.
          const hasNonAscii = [...word.text].some((char) => char.codePointAt(0)! > 0x7e);
          const runWidthPerPt = hasNonAscii
            ? [...word.text].reduce((width, char) => {
                const codePoint = char.codePointAt(0)!;
                return width + (codePoint > 0x7e ? 1.2 : giga.helveticaWidth(100, char) / 100);
              }, 0)
            : giga.helveticaWidth(100, word.text) / 100;
          const placement = ocrWordToVisiblePlacement(wordRect, ctx, {
            ascentRatio: OCR_FONT_ASCENT_RATIO,
            descentRatio: OCR_FONT_DESCENT_RATIO,
            runWidthPerPt,
          });
          if (placement.fontSize < 1) {
            const error = `visible font size below 1pt for "${word.text}" on page ${pageNumber}`;
            engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
            return {
              bytes: pdfBytes,
              pagesProcessed: 0,
              wordsAdded: 0,
              masksAdded: 0,
              status: "failed",
              error,
            };
          }
          const ink = sampleInkColor(background, wordRect, fill) ?? BLACK_RGB;
          const ok = doc.addText(
            pageNumber,
            placement.x,
            placement.y,
            placement.fontSize,
            word.text,
            fontObj,
            ink,
            1,
            placement.rotation
          );
          if (!ok) {
            // A mask is already painted; a missing run would leave a masked hole.
            // Abort the WHOLE operation and restore the original bytes atomically
            // (the in-memory doc is discarded by close()) — never a partial PDF.
            const error = `addText failed for "${word.text}" on page ${pageNumber}`;
            engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
            return {
              bytes: pdfBytes,
              pagesProcessed: 0,
              wordsAdded: 0,
              masksAdded: 0,
              status: "failed",
              error,
            };
          }
          wordsAdded += 1;
        }
      }
    }

    // Finding (1): nothing renderable was baked → return the EXACT original bytes
    // without a rewrite (no saveCompressed), with coherent zero counts.
    if (wordsAdded === 0) {
      if (masksAdded > 0) {
        const error = "editable OCR painted masks without any visible text";
        engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
        return {
          bytes: pdfBytes,
          pagesProcessed: 0,
          wordsAdded: 0,
          masksAdded: 0,
          status: "failed",
          error,
        };
      }
      return { bytes: pdfBytes, pagesProcessed: 0, wordsAdded: 0, masksAdded: 0, status: "noop" };
    }

    const bytes = doc.saveCompressed();

    engineLogger.info("ocr-editable: editable OCR text + background masks added", {
      pagesProcessed,
      wordsAdded,
      masksAdded,
      dpi,
      inputBytes: pdfBytes.byteLength,
      outputBytes: bytes.byteLength,
    });

    return { bytes, pagesProcessed, wordsAdded, masksAdded, status: "ok" };
  } finally {
    doc.close();
  }
}

/** The document handle returned by `GigaPdfEngine.open`. */
type OcrDoc = ReturnType<GigaPdfEngine["open"]>;

/**
 * Embed the bundled Liberation Sans TTF as a real Unicode (Identity-H Type0) font
 * and read the EXACT coverage of the program we just added.
 *
 * Identification is by fontId diff (before vs after embed), NOT by family name: a
 * source PDF may already embed a different program under the same `/BaseFont`
 * (homonym), whose coverage would wrongly gate our lines. The new program is the
 * one whose fontId was absent before. Only when `embedFont` deduplicated onto an
 * existing identical program (no new fontId) do we fall back to the family name —
 * which then refers to that same program.
 *
 * Returns `{ fontObj: 0, covered: null }` on any failure so the caller aborts
 * safely. `covered` is `null` when coverage cannot be determined (caller assumes
 * renderable — best effort, never silently skip everything).
 */
function setupOcrFont(doc: OcrDoc): { fontObj: number; covered: Set<number> | null } {
  try {
    const before = new Set(doc.embeddedFontsV2().map((f) => f.fontId));
    const fontObj = doc.embedFont(OCR_FONT_FAMILY, loadBundledFontBytes("sans", "regular"));
    if (fontObj === 0) return { fontObj: 0, covered: null };

    const after = doc.embeddedFontsV2();
    const added = after.filter((f) => !before.has(f.fontId));
    const entry =
      added.find((f) => f.baseFonts.includes(OCR_FONT_FAMILY)) ??
      added[0] ??
      after.find((f) => f.baseFonts.includes(OCR_FONT_FAMILY));
    if (!entry) return { fontObj, covered: null };

    const coverage = doc.webFontCoverage(entry.fontId);
    return { fontObj, covered: coverage.length > 0 ? new Set(coverage) : null };
  } catch (err) {
    engineLogger.warn("ocr-editable: bundling the OCR font failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { fontObj: 0, covered: null };
  }
}

/** Decode a rendered page PNG to RGBA, or `null` if decoding fails. */
function decodePage(engine: GigaPdfEngine, png: Uint8Array): DecodedPage | null {
  try {
    const decoded = engine.decodePng(png);
    if (!decoded) return null;
    return { width: decoded.width, height: decoded.height, rgba: decoded.rgba };
  } catch {
    return null;
  }
}

/**
 * Sample a line's background colour: map its PDF-point bbox back into the decoded
 * image's pixels (honouring rotation) and read the perimeter ring. `null` when no
 * background image is available (decode failed) or no opaque sample is found.
 */
function sampleLineBackground(
  background: DecodedPage | null,
  pdfBox: { x: number; y: number; w: number; h: number },
  ctx: PdfPlacementContext
): number | null {
  if (!background) return null;
  const rect = pdfBoxToImageRect(pdfBox, {
    imageWidth: background.width,
    imageHeight: background.height,
    pageWidth: ctx.pageWidth,
    pageHeight: ctx.pageHeight,
    rotation: ctx.rotation,
  });
  return sampleBackgroundColor(background, rect);
}

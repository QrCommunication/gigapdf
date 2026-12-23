/**
 * Searchable-PDF OCR pipeline — adds an INVISIBLE text layer on top of
 * scanned (image-only) pages so the PDF becomes selectable/searchable
 * without altering its visual appearance.
 *
 * Strategy (ocrmypdf-style, fully offline via the WASM engine):
 *   1. Detect pages WITHOUT extractable text via the engine's structured text
 *      (`extractPlainText`). `force: true` processes every page.
 *   2. Rasterise the page to a PNG in the DISPLAYED frame (`renderPageForOcr` —
 *      the engine renders the UNROTATED `/MediaBox`, so a `/Rotate`d page is
 *      rotated losslessly first) and send the bitmap to the host OCR microservice,
 *      which returns recognized word boxes in PIXELS (top-left origin, y down).
 *      The requested writing systems pick the forced recognizer (`X-Ocr-Model`).
 *   4. Convert each word bbox from image pixels to PDF user space (bottom-left
 *      origin, y up), honouring /Rotate.
 *   5. Add each word via the WASM engine `addTextLayer` (text render mode 3 —
 *      invisible) in a SINGLE content append per page; glyphs stay part of the
 *      content stream so text extraction/search/selection finds them. The layer
 *      carries arbitrary Unicode (a glyphless Type0 font is embedded for
 *      non-WinAnsi runs), so non-Latin OCR text is searchable too.
 */

import { getEngine } from "../wasm";
import { getOcrWords, scriptTokensToOcrModel, type NativeOcrWord } from "../ocr-engine";
import { engineLogger } from "../utils/logger";
import { extractPlainText } from "./structured-text";

export interface MakeSearchablePdfOptions {
  /** Render DPI for the OCR rasterisation. Defaults to 144. */
  dpi?: 144 | 200 | 300;
  /**
   * OCR every page, even those that already contain extractable text.
   * Defaults to false (only image-only pages are processed).
   */
  force?: boolean;
  /**
   * Writing-system tokens to recognize, e.g. `['alpha']` (Latin), `['arabic']`,
   * `['cjk']`. Mapped to a single OCR-service recognizer that is FORCED via the
   * `X-Ocr-Model` header (see `scriptTokensToOcrModel`). When several scripts
   * are given, the first non-Latin one wins. Omit (or pass an empty list) to let
   * the service auto-select a recogniser per line.
   */
  languages?: readonly string[];
  /**
   * On-demand handwriting recognition for **Latin** scripts. When `true` (and no
   * non-Latin script is requested), the service's cursive-Latin recognizer
   * (`latin_hw`) is forced instead of the printed Latin model, so handwritten
   * Latin lines are read. This is the ONLY handwriting recognizer the service
   * exposes — it does not cover non-Latin scripts — and it is opt-in (never
   * auto-detected). Defaults to `false` (printed text only).
   */
  handwriting?: boolean;
  /**
   * Restrict OCR to a contiguous 1-based page range (inclusive) — e.g.
   * `{ from: 3, to: 3 }` to OCR only page 3 ("current page only"). Omit to
   * process the whole document (historical default). The range further narrows
   * the automatic selection (and `force`), so a page with extractable text is
   * still skipped unless `force` is set; it never widens it. Out-of-bounds or
   * inverted ranges are clamped, yielding zero pages (the original bytes are
   * returned untouched).
   */
  pageRange?: { from: number; to: number };
}

/**
 * Narrow a list of candidate 1-based page numbers to those inside an optional
 * inclusive `pageRange`. Returns the list unchanged when no range is given
 * (whole-document default). Shared by the searchable and editable pipelines so
 * the "current page only" scope behaves identically in both. Pure.
 */
export function filterPagesByRange(
  pages: number[],
  range?: { from: number; to: number }
): number[] {
  if (!range) return pages;
  const lo = Math.min(range.from, range.to);
  const hi = Math.max(range.from, range.to);
  return pages.filter((p) => p >= lo && p <= hi);
}

export interface MakeSearchablePdfResult {
  bytes: Uint8Array;
  /** Number of pages that went through the OCR pipeline. */
  pagesProcessed: number;
  /** Number of invisible words written into the PDF. */
  wordsAdded: number;
}

/** Avoid a whole-document text scan when the caller explicitly targets one page. */
export function textExtractionOptionsForOcr(
  range?: { from: number; to: number },
): { pages: number[] } | undefined {
  if (!range) return undefined;
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  return from === to ? { pages: [from] } : undefined;
}

/** One OCR word bounding box, in image pixels (top-left origin, y down). */
export interface OcrWordBox {
  /** Left edge in image pixels (top-left origin). */
  left: number;
  /** Top edge in image pixels (top-left origin, y down). */
  top: number;
  /** Width in image pixels. */
  width: number;
  /** Height in image pixels. */
  height: number;
}

export interface PdfPlacementContext {
  /** Rendered image width in pixels. */
  imageWidth: number;
  /** Rendered image height in pixels. */
  imageHeight: number;
  /** Page width in PDF points (user space, UNrotated MediaBox). */
  pageWidth: number;
  /** Page height in PDF points (user space, UNrotated MediaBox). */
  pageHeight: number;
  /**
   * Page /Rotate flag. The raster described by `imageWidth`/`imageHeight` must
   * show the page AS DISPLAYED (`/Rotate` applied) — {@link renderPageForOcr}
   * guarantees it.
   */
  rotation: 0 | 90 | 180 | 270;
}

export interface PdfWordPlacement {
  /** Baseline start X in PDF user space. */
  x: number;
  /** Baseline start Y in PDF user space. */
  y: number;
  /** Font size in points (≈ 90% of the bbox height). */
  fontSize: number;
  /** Rotation to apply to the drawn text (counterclockwise degrees). */
  rotation: 0 | 90 | 180 | 270;
}

/**
 * Convert an OCR word bbox (image pixels, top-left origin, y down)
 * into a drawText placement (PDF user space, bottom-left origin,
 * y up), accounting for the page /Rotate flag.
 *
 * scale = displayedPageWidthPt / imageWidthPx, where the displayed width is
 * pageHeight for /Rotate 90|270: the raster shows the page AS DISPLAYED, so the
 * image axes follow the displayed page, not the user-space MediaBox. The engine
 * renders the UNROTATED frame, so callers must go through {@link renderPageForOcr}.
 *
 * The baseline is anchored at the BOTTOM of the word bbox — close enough
 * for an invisible layer whose only job is search/selection geometry.
 * Pure function — unit-tested with inline fixtures.
 */
export function ocrWordToPdfPlacement(
  word: OcrWordBox,
  ctx: PdfPlacementContext
): PdfWordPlacement {
  const displayedWidth =
    ctx.rotation === 90 || ctx.rotation === 270 ? ctx.pageHeight : ctx.pageWidth;
  const scale = displayedWidth / ctx.imageWidth;
  const fontSize = word.height * scale * 0.9;
  const bottomPx = word.top + word.height;

  switch (ctx.rotation) {
    case 90:
      // image (px, py) → user (py·s, px·s); baseline runs along +y.
      return { x: bottomPx * scale, y: word.left * scale, fontSize, rotation: 90 };
    case 180:
      // image (px, py) → user (W − px·s, py·s); baseline runs along −x.
      return {
        x: ctx.pageWidth - word.left * scale,
        y: bottomPx * scale,
        fontSize,
        rotation: 180,
      };
    case 270:
      // image (px, py) → user (W − py·s, H − px·s); baseline runs along −y.
      return {
        x: ctx.pageWidth - bottomPx * scale,
        y: ctx.pageHeight - word.left * scale,
        fontSize,
        rotation: 270,
      };
    default:
      // image (px, py) → user (px·s, H − py·s); Y flip bottom-up.
      return {
        x: word.left * scale,
        y: ctx.pageHeight - bottomPx * scale,
        fontSize,
        rotation: 0,
      };
  }
}

/**
 * Real font metrics + measured advance needed to place a VISIBLE OCR run so it
 * stays inside its mask. `ascentRatio`/`descentRatio` are the face's ascent and
 * |descent| divided by unitsPerEm; `runWidthPerPt` is the run's advance width per
 * 1 pt of font size (e.g. `helveticaWidth(100, text) / 100` — exact for the
 * metric-compatible bundled Liberation Sans).
 */
export interface VisiblePlacementMetrics {
  ascentRatio: number;
  descentRatio: number;
  runWidthPerPt: number;
}

/**
 * VISIBLE-specific OCR placement (counterpart of {@link ocrWordToPdfPlacement},
 * which stays tuned for the INVISIBLE searchable layer and is left untouched).
 *
 * The invisible helper anchors the baseline at the bbox BOTTOM and sizes the font
 * at 0.9·height — fine for search geometry, but for real glyphs the descenders
 * then fall BELOW the mask and a wide run overflows the box. This helper instead:
 *   - sizes the font so the full ascent+descent em-box fits the bbox HEIGHT
 *     (`fontSize = heightPt / (ascentRatio + descentRatio)`);
 *   - raises the baseline by `descent·fontSize` (plus vertical centring) so the
 *     descenders sit at the bbox bottom, INSIDE the mask;
 *   - conservatively shrinks the font when the measured advance would exceed the
 *     bbox WIDTH. `addText` exposes no horizontal-scale (Tz) operand, so fitting
 *     the width by reducing the font size is the safe available strategy — it
 *     keeps the run inside the mask on BOTH axes (no overflow, no double text).
 *
 * The image→user-space mapping (incl. /Rotate) is identical to the searchable
 * helper; only the baseline anchor and font size differ. Pure.
 */
export function ocrWordToVisiblePlacement(
  word: OcrWordBox,
  ctx: PdfPlacementContext,
  metrics: VisiblePlacementMetrics
): PdfWordPlacement {
  const displayedWidth =
    ctx.rotation === 90 || ctx.rotation === 270 ? ctx.pageHeight : ctx.pageWidth;
  const scale = displayedWidth / ctx.imageWidth; // points per image pixel
  const heightPt = word.height * scale;
  const widthPt = word.width * scale;
  const emRatio = metrics.ascentRatio + metrics.descentRatio;

  // Vertical fit: the whole em-box (ascent + descent) fits the bbox height.
  let fontSize = emRatio > 0 ? heightPt / emRatio : heightPt;
  // Horizontal fit (conservative): shrink so the advance stays within the bbox.
  if (metrics.runWidthPerPt > 0 && fontSize > 0) {
    const advance = fontSize * metrics.runWidthPerPt;
    if (advance > widthPt) fontSize *= widthPt / advance;
  }

  // Centre the (possibly shrunk) em-box vertically, then lift the baseline by the
  // descent so descenders land on the bbox bottom rather than below it.
  const glyphHeight = emRatio * fontSize;
  const centreOffset = (heightPt - glyphHeight) / 2;
  const baselineAboveBottom = metrics.descentRatio * fontSize + centreOffset; // pt
  const baselinePy = word.top + word.height - baselineAboveBottom / scale;
  const leftPx = word.left;

  switch (ctx.rotation) {
    case 90:
      return { x: baselinePy * scale, y: leftPx * scale, fontSize, rotation: 90 };
    case 180:
      return {
        x: ctx.pageWidth - leftPx * scale,
        y: baselinePy * scale,
        fontSize,
        rotation: 180,
      };
    case 270:
      return {
        x: ctx.pageWidth - baselinePy * scale,
        y: ctx.pageHeight - leftPx * scale,
        fontSize,
        rotation: 270,
      };
    default:
      return {
        x: leftPx * scale,
        y: ctx.pageHeight - baselinePy * scale,
        fontSize,
        rotation: 0,
      };
  }
}

/** Normalise a rotation angle to 0|90|180|270. */
function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const wrapped = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return (wrapped === 90 || wrapped === 180 || wrapped === 270 ? wrapped : 0) as 0 | 90 | 180 | 270;
}

// ── Render frame ─────────────────────────────────────────────────────────────
//
// The OCR geometry below maps word boxes from the raster the recognizer saw to
// PDF user space, and every mapping assumes the raster shows the page AS
// DISPLAYED (`/Rotate` applied). The engine's `renderPage` does NOT do that: it
// rasterises the UNROTATED `/MediaBox` frame, so on a `/Rotate 90` page the boxes
// came back in a frame the mapping did not expect and the layer landed beside the
// text it was supposed to cover (measured: median 404 pt away, 0 % of runs within
// 10 pt of their ink).
//
// The frame is therefore DETECTED from the raster dimensions and the raster is
// rotated (losslessly — quarter turns permute pixels, nothing is resampled) when
// it is not the displayed one. A raster matching neither frame is refused instead
// of silently producing a misplaced layer.

/** The frame a page raster was rendered in, relative to the page `/Rotate`. */
export type OcrRasterFrame = "unrotated" | "displayed";

/** A decoded page raster: raw RGBA pixels + dimensions (top-left origin). */
export interface OcrRaster {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** How far a raster dimension may drift from the expected one (rounding). */
const FRAME_TOLERANCE_PX = 1;

/**
 * Which frame `raster` was rendered in.
 *
 * `displayed` means the raster already shows the page as a viewer displays it —
 * the frame every pixel→user-space mapping here expects. `unrotated` means it
 * shows the raw `/MediaBox` frame and must be rotated before recognition.
 *
 * The page's own `/Rotate` decides: the engine rasterises the UNROTATED frame, so
 * a `/Rotate`d page must be rotated. The dimensions are only an ARBITER, never
 * the primary signal — a square page renders to the same size in both frames, so
 * deciding from the dimensions alone would silently skip the rotation and place
 * the layer beside the ink. They still matter in two ways:
 *   - a raster matching neither frame is refused (fail closed): a layer written
 *     from an unknown frame would be misplaced, which is worse than no layer;
 *   - a raster matching ONLY the displayed frame cannot be the engine's unrotated
 *     render, so it was rasterised post-rotation and is kept as it is.
 *
 * Pure.
 */
export function detectOcrRasterFrame(
  page: { width: number; height: number; rotation: number },
  raster: { width: number; height: number },
  scale: number,
): OcrRasterFrame {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`detectOcrRasterFrame: invalid render scale ${String(scale)}`);
  }
  if (
    !Number.isInteger(raster.width) ||
    !Number.isInteger(raster.height) ||
    raster.width <= 0 ||
    raster.height <= 0
  ) {
    throw new Error(
      `detectOcrRasterFrame: invalid raster ${raster.width}x${raster.height}`,
    );
  }
  const rotation = normalizeRotation(page.rotation);
  const unrotatedWidth = Math.round(page.width * scale);
  const unrotatedHeight = Math.round(page.height * scale);
  const quarterTurn = rotation === 90 || rotation === 270;
  const displayedWidth = quarterTurn ? unrotatedHeight : unrotatedWidth;
  const displayedHeight = quarterTurn ? unrotatedWidth : unrotatedHeight;
  const matches = (width: number, height: number): boolean =>
    Math.abs(raster.width - width) <= FRAME_TOLERANCE_PX &&
    Math.abs(raster.height - height) <= FRAME_TOLERANCE_PX;

  const matchesUnrotated = matches(unrotatedWidth, unrotatedHeight);
  const matchesDisplayed = matches(displayedWidth, displayedHeight);
  if (!matchesUnrotated && !matchesDisplayed) {
    throw new Error(
      `detectOcrRasterFrame: the ${raster.width}x${raster.height} raster matches neither the ` +
        `unrotated (${unrotatedWidth}x${unrotatedHeight}) nor the displayed ` +
        `(${displayedWidth}x${displayedHeight}) frame of a ${page.width}x${page.height} pt page ` +
        `at scale ${scale} (/Rotate ${rotation})`,
    );
  }
  if (rotation === 0) return "displayed";
  // Only the displayed frame fits: the raster was produced post-rotation.
  if (!matchesUnrotated && matchesDisplayed) return "displayed";
  return "unrotated";
}

/**
 * Rotate a page raster so it shows the page AS DISPLAYED (`/Rotate` applied).
 *
 * Quarter turns are a pure pixel permutation — no resampling, no interpolation,
 * no colour change — so the rotated raster is pixel-exact. `/Rotate 90` displays
 * the page turned clockwise, hence the clockwise permutation here. Pure.
 */
export function rotateRasterToDisplayedFrame(
  raster: OcrRaster,
  rotation: 0 | 90 | 180 | 270,
): OcrRaster {
  const { width, height, rgba } = raster;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    rgba.length !== width * height * 4
  ) {
    throw new Error(
      `rotateRasterToDisplayedFrame: invalid raster ${width}x${height} (${rgba.length} bytes)`,
    );
  }
  if (rotation === 0) return raster;

  const quarterTurn = rotation === 90 || rotation === 270;
  const outWidth = quarterTurn ? height : width;
  const outHeight = quarterTurn ? width : height;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 4;
      let targetX: number;
      let targetY: number;
      if (rotation === 90) {
        // clockwise: (x, y) → (H-1-y, x)
        targetX = height - 1 - y;
        targetY = x;
      } else if (rotation === 270) {
        // counter-clockwise: (x, y) → (y, W-1-x)
        targetX = y;
        targetY = width - 1 - x;
      } else {
        targetX = width - 1 - x;
        targetY = height - 1 - y;
      }
      const target = (targetY * outWidth + targetX) * 4;
      out[target] = rgba[source]!;
      out[target + 1] = rgba[source + 1]!;
      out[target + 2] = rgba[source + 2]!;
      out[target + 3] = rgba[source + 3]!;
    }
  }
  return { width: outWidth, height: outHeight, rgba: out };
}

/** A page raster in one frame, with the geometry that maps its pixels to user space. */
export interface OcrFrameRaster {
  png: Uint8Array;
  width: number;
  height: number;
  /** Rotation of the frame this raster shows. */
  rotation: 0 | 90 | 180 | 270;
}

/** A page rasterised for OCR: the DISPLAYED frame plus the engine's own frame. */
export interface OcrPageRaster extends OcrFrameRaster {
  /**
   * The engine's own raster, in the frame it rendered. When it differs from the
   * displayed frame it is the fallback a page whose display reads sideways is
   * recognised in — see {@link recognizePageForOcr}.
   */
  source: OcrFrameRaster;
}

/**
 * Rasterise `pageNumber` for recognition and return the PNG in the DISPLAYED
 * frame, with the dimensions the pixel→user-space mappings must use.
 *
 * Throws (fail closed) when the raster cannot be decoded or its frame cannot be
 * determined — the caller must never write a text layer from an unknown frame.
 */
export function renderPageForOcr(
  giga: {
    decodePng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } | null;
    rgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array;
  },
  doc: {
    pageInfo(page: number): { width: number; height: number; rotation: number };
    renderPage(page: number, scale: number): Uint8Array;
  },
  pageNumber: number,
  scale: number,
): OcrPageRaster {
  const info = doc.pageInfo(pageNumber);
  const rotation = normalizeRotation(info.rotation);
  const png = doc.renderPage(pageNumber, scale);
  const decoded = giga.decodePng(png);
  if (!decoded) {
    throw new Error(`renderPageForOcr: the engine could not decode the raster of page ${pageNumber}`);
  }
  const frame = detectOcrRasterFrame(info, decoded, scale);
  const source: OcrFrameRaster = {
    png,
    width: decoded.width,
    height: decoded.height,
    rotation: frame === "unrotated" ? 0 : rotation,
  };
  if (frame === "displayed") {
    return { png, width: decoded.width, height: decoded.height, rotation, source };
  }
  const rotated = rotateRasterToDisplayedFrame(
    { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) },
    rotation,
  );
  const rotatedPng = giga.rgbaToPng(rotated.rgba, rotated.width, rotated.height);
  if (rotatedPng.length === 0) {
    throw new Error(
      `renderPageForOcr: the engine could not encode the rotated raster of page ${pageNumber}`,
    );
  }
  return { png: rotatedPng, width: rotated.width, height: rotated.height, rotation, source };
}

// ── Orientation fallback ─────────────────────────────────────────────────────
//
// A page can be AUTHORED upright in its /MediaBox and DISPLAYED sideways (or
// upside-down). The recognizer then reads the displayed frame as noise —
// measured on the real service with a 90° rotated scan: 20 words, 29 characters,
// mean confidence 0.814, against 38 words / 1571 characters / 0.960 upright.
//
// When the displayed frame reads poorly, the engine's own frame is recognised
// too and the better result is kept. A readable displayed frame never pays for
// a second pass, so the normal case is unchanged.

/**
 * Mean recognizer confidence below which a first pass is treated as suspect.
 *
 * Measured on a 21-page corpus (11 real documents + 10 generated pages with
 * varied faces and layouts) read in the four orientations: a readable frame
 * scores 0.884 – 0.996, a misread one 0.519 – 0.907. **The bands overlap** — a
 * frame read upside-down can outrank the weakest readable frame on confidence
 * alone — so no threshold separates them. The value is chosen on the curve:
 *
 *   threshold   readable pages paying a 2nd pass   misread frames missed
 *   0.88        0 / 21                             1 / 63  (an upside-down reading
 *                                                            at 92 % of the correct score)
 *   0.90        1 / 21                             1 / 63
 *   0.91        1 / 21                             0 / 63
 *   0.92        2 / 21                             0 / 63
 *
 * 0.88 keeps the guarantee that matters — a page whose correct frame reads never
 * pays for a second pass — and lets through only a reading that is nearly as
 * good as the correct one. The volume criterion below carries the robust part of
 * the decision (its own band does not overlap).
 */
export const ORIENTATION_FALLBACK_CONFIDENCE = 0.88;

/**
 * Mean token length (characters per recognized word) below which a first pass
 * is treated as suspect. This is the criterion that decides when the service
 * returns NO confidence at all — and it also catches a misread frame that comes
 * back confident.
 *
 * Same 21-page corpus: a readable frame returns 4.9 – 70.8 characters per word, a
 * frame read at 90°/270° returns 1.0 – 1.8 — a 2.7× gap that does NOT overlap,
 * unlike the confidence bands. The threshold is the geometric middle of that
 * band. A page whose tokens are genuinely short (numbers, codes) may pay one
 * extra pass; the better result is kept, so only time is spent, never quality.
 */
export const ORIENTATION_FALLBACK_CHARS_PER_WORD = 3;

/**
 * Confidence-weighted volume of recognized text (0 for an empty result). The
 * service may omit confidence (every word at 0); the score then falls back to
 * the raw character count instead of scoring both frames 0.
 */
export function recognitionScore(words: readonly NativeOcrWord[]): number {
  const characters = words.reduce((total, word) => total + word.text.trim().length, 0);
  if (characters === 0) return 0;
  const meanConfidence = words.reduce((total, word) => total + word.confidence, 0) / words.length;
  return characters * (meanConfidence > 0 ? meanConfidence : 1);
}

/**
 * Whether a recognition looks too weak to trust for the frame it was read in.
 *
 * An empty result always is. Otherwise the mean confidence decides when the
 * service reports one, and the mean token length decides when it does not (or
 * when a misread frame still comes back confident). Both thresholds come from
 * the corpus measurement quoted above.
 */
export function recognitionIsWeak(words: readonly NativeOcrWord[]): boolean {
  if (words.length === 0) return true;
  const characters = words.reduce((total, word) => total + word.text.trim().length, 0);
  if (characters === 0) return true;
  const meanConfidence = words.reduce((total, word) => total + word.confidence, 0) / words.length;
  if (meanConfidence > 0 && meanConfidence < ORIENTATION_FALLBACK_CONFIDENCE) return true;
  return characters / words.length < ORIENTATION_FALLBACK_CHARS_PER_WORD;
}

/** Recognized words plus the geometry of the frame they were read in. */
export interface OcrRecognition {
  words: NativeOcrWord[];
  imageWidth: number;
  imageHeight: number;
  rotation: 0 | 90 | 180 | 270;
  /** Which frame the kept words were read in. */
  frame: "displayed" | "source";
}

/**
 * Whether the service reported NO confidence at all — every word at 0. The
 * contract makes confidence optional; a result without it can only be judged on
 * its volume of text.
 */
export function recognitionHasNoConfidence(words: readonly NativeOcrWord[]): boolean {
  return words.length > 0 && words.every((word) => !(word.confidence > 0));
}

/**
 * Recognise `raster`, falling back to the engine's own frame when the displayed
 * frame reads poorly (see the orientation-fallback note above). The returned
 * geometry describes the frame the kept boxes are expressed in — the caller must
 * map the boxes with it, never with the page's `/Rotate`.
 *
 * A ROTATED page the service reports no confidence on always compares both
 * frames: an upside-down frame still returns 88 – 95 % of the characters, which
 * volume alone cannot tell apart from a readable one. A straight page never
 * reaches that branch, so it never pays for a second pass.
 */
export async function recognizePageForOcr(
  raster: OcrPageRaster,
  recognise: (png: Uint8Array) => Promise<NativeOcrWord[]>,
): Promise<OcrRecognition> {
  const words = await recognise(raster.png);
  const displayed: OcrRecognition = {
    words,
    imageWidth: raster.width,
    imageHeight: raster.height,
    rotation: raster.rotation,
    frame: "displayed",
  };
  // Same frame on both sides (a straight page, or an engine that already
  // rasterises post-rotation): there is nothing else to try.
  if (raster.source.rotation === raster.rotation) return displayed;
  if (!recognitionHasNoConfidence(words) && !recognitionIsWeak(words)) return displayed;

  const alternative = await recognise(raster.source.png);
  if (recognitionScore(alternative) <= recognitionScore(words)) return displayed;
  return {
    words: alternative,
    imageWidth: raster.source.width,
    imageHeight: raster.source.height,
    rotation: raster.source.rotation,
    frame: "source",
  };
}

// Recognition moved host-side: there is no longer a per-script model registry to
// preload. The requested writing systems are mapped to a single service model
// (forced via `X-Ocr-Model`) at call time by `scriptTokensToOcrModel`.

/**
 * Add an invisible (opacity 0) text layer to every image-only page of the
 * PDF, making it searchable and selectable. Pages that already contain
 * extractable text are left untouched unless `force: true`.
 *
 * Returns the original bytes untouched (pagesProcessed = 0) when no page
 * needs OCR.
 */
export async function makeSearchablePdf(
  pdfBytes: Uint8Array,
  options: MakeSearchablePdfOptions = {}
): Promise<MakeSearchablePdfResult> {
  const { dpi = 144, force = false } = options;

  // 1. Page selection — only pages without extractable text, unless forced,
  //    then narrowed to the optional page range ("current page only" scope).
  const pageTexts = await extractPlainText(pdfBytes, textExtractionOptionsForOcr(options.pageRange));
  const targetPages = filterPagesByRange(
    (force ? pageTexts : pageTexts.filter((p) => p.text.trim().length === 0)).map(
      (p) => p.pageNumber
    ),
    options.pageRange
  );

  if (targetPages.length === 0) {
    return { bytes: pdfBytes, pagesProcessed: 0, wordsAdded: 0 };
  }

  // 2. OCR + invisible text layer. The main engine rasterises the page POST-
  //    rotation to a PNG; the host OCR service returns word boxes in image
  //    pixels; `addTextLayer` writes glyphs in render mode 3 (invisible) — one
  //    batched call per page. The requested scripts pick the forced recogniser.
  const scale = dpi / 72;
  const model = scriptTokensToOcrModel(options.languages, options.handwriting);
  const giga = await getEngine();
  const doc = giga.open(pdfBytes);

  let pagesProcessed = 0;
  let wordsAdded = 0;

  try {
    for (const pageNumber of targetPages) {
      const info = doc.pageInfo(pageNumber);

      // Rasterise in the DISPLAYED frame: the recognizer must read the page as a
      // viewer shows it, and the mappings below expect displayed-frame pixels.
      // A page whose display reads sideways falls back to the engine's own frame
      // (see recognizePageForOcr) — the geometry follows the frame that was kept.
      const rendered = renderPageForOcr(giga, doc, pageNumber, scale);
      const recognition = await recognizePageForOcr(rendered, (png) =>
        getOcrWords(png, model ? { model } : {}),
      );
      const words = recognition.words;
      pagesProcessed += 1;

      const ctx: PdfPlacementContext = {
        imageWidth: recognition.imageWidth,
        imageHeight: recognition.imageHeight,
        pageWidth: info.width,
        pageHeight: info.height,
        rotation: recognition.rotation,
      };

      const runs: { x: number; y: number; size: number; text: string; rotation: number }[] = [];
      for (const word of words) {
        if (word.text.trim().length === 0) continue;
        const placement = ocrWordToPdfPlacement(
          { left: word.x, top: word.y, width: word.w, height: word.h },
          ctx
        );
        if (placement.fontSize < 1) continue;
        runs.push({
          x: placement.x,
          y: placement.y,
          size: placement.fontSize,
          text: word.text,
          rotation: placement.rotation,
        });
      }
      // addTextLayer embeds a glyphless Type0 font for non-WinAnsi runs, so any
      // script is written; it returns the count actually added.
      if (runs.length > 0) {
        wordsAdded += doc.addTextLayer(pageNumber, runs);
      }
    }

    const bytes = doc.saveCompressed();

    engineLogger.info("ocr-searchable: invisible text layer added", {
      pagesProcessed,
      wordsAdded,
      dpi,
      inputBytes: pdfBytes.byteLength,
      outputBytes: bytes.byteLength,
    });

    return { bytes, pagesProcessed, wordsAdded };
  } finally {
    doc.close();
  }
}

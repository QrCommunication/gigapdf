/**
 * Editable-OCR pipeline — turns a scanned (image-only) PDF into one whose text
 * is BOTH visible and editable, by reconstructing the scanned glyphs' background
 * and laying real OCR text on top.
 *
 * This is the ONLY OCR mode where replacing source pixels is acceptable (product
 * decision): the user explicitly asked to EDIT the recognized text. Contrast with
 * {@link makeSearchablePdf}, which adds an INVISIBLE layer and never alters the
 * page's appearance.
 *
 * Pipeline:
 *   1. Select pages WITHOUT extractable text (or every page with `force`).
 *   2. Map the requested scripts to a single forced OCR-service recognizer.
 *   3. For each page:
 *        a. `renderPageForOcr` + `recognizePageForOcr` — the SAME recognition
 *           the searchable mode runs: the displayed frame first, the engine's
 *           own frame when the displayed one reads poorly. The frame that was
 *           kept feeds BOTH the word boxes and the background sampling, so image
 *           pixels align with the boxes. On a `/Rotate`d page the synthesised
 *           patch is turned back to the page's own frame before `addImage`
 *           (which paints an unrotated bitmap) places it.
 *        b. `recognizePageForOcr` already returned the word boxes, in the pixels
 *           of the frame it kept.
 *        c. Group words into LINES.
 *        d. For each line, synthesise a pixel-aligned crop from four robust median
 *           half-profile colours. Bilinear interpolation follows smooth gradients
 *           without dragging glyph pixels into streaks; long near-uniform form rules
 *           are restored directly from the original crop.
 *           Each completed patch updates the shared raster so overlapping lines
 *           never restore glyphs from an earlier patch.
 *        e. For each word, draw a REAL VISIBLE text run with `addText` in the
 *           bundled Liberation Sans font. `ocrWordToVisiblePlacement` fits the
 *           em-box to the bbox height and shrinks wide runs to fit the bbox width.
 *   4. After a re-parse, the runs surface as ordinary editable text elements.
 *
 * A line is patched + redrawn only when the embedded font carries every glyph AND
 * the patch passes {@link assessRasterPatch} AND the replacement can be drawn at a
 * credible size. Every other line keeps its exact scanned pixels — no `.notdef`
 * tofu, no blank zone, no half-erased glyph, no rectangle painted over a stamp or
 * a signature. Such lines are counted in `linesSkipped`.
 * The ring/page background samples are retained as contrast references for ink
 * colour estimation; they are no longer painted over the scan.
 *
 * Atomicity: font, decode, patch or text failures return the EXACT original bytes
 * with `status: "failed"`, never a partial PDF. When nothing renderable was baked,
 * the original bytes are returned untouched (`status: "noop"`).
 * Every patch is painted BEFORE the visible text of the same page.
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
  recognizePageForOcr,
  renderPageForOcr,
  rotateRasterToDisplayedFrame,
  textExtractionOptionsForOcr,
  type MakeSearchablePdfOptions,
  type OcrPageRaster,
  type OcrWordBox,
  type PdfPlacementContext,
  type PdfWordPlacement,
} from "./ocr-searchable";
import { ocrWordToPdfBox, pdfBoxToImageRect } from "./ocr-blocks";
import { synthesizeAxisAlignedRasterPatch } from "../render/raster-patch";

/** Options for {@link makeEditableOcrPdf} (same surface as the searchable mode). */
export type MakeEditableOcrPdfOptions = MakeSearchablePdfOptions;

export interface MakeEditableOcrPdfResult {
  bytes: Uint8Array;
  /** Number of pages that went through the OCR pipeline. */
  pagesProcessed: number;
  /** Number of OCR words written as editable text. */
  wordsAdded: number;
  /** Number of reconstructed background patches (legacy field name retained for API compatibility). */
  masksAdded: number;
  /**
   * Recognized lines left as scanned pixels because they could not be replaced
   * safely — a box the recognizer merged with the line under it (which would
   * otherwise be erased and redrawn two to four times too tall), a patch that
   * would paint over a stamp, a signature or a graphic zone, a patch that would
   * leave ink behind or darken the paper into a halo, or a replacement that
   * could only be drawn far smaller than the scanned glyphs. The page is intact
   * but those lines are NOT editable, so a caller that reports a success must
   * surface this count instead of implying full editability.
   */
  linesSkipped: number;
  /**
   * Explicit outcome — never a fake success:
   *  - `ok`: visible text + reconstructed patches were baked and saved.
   *  - `noop`: nothing was renderable/changed; `bytes` is the EXACT original input
   *    (no rewrite), counts are 0 — except `linesSkipped`, which reports how many
   *    recognized lines were left as scanned pixels.
   *  - `failed`: the operation was aborted; `bytes` is the EXACT original input
   *    restored atomically so no partial PDF is ever returned. See {@link error}.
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
 * the OCR bbox height and to lift the baseline so descenders stay inside the patch.
 */
/** Luma below which a pixel counts as ink when measuring a line's bands. */
const INK_LUMA_THRESHOLD = 128;

/**
 * Slack above the line-level width fit before a run's own height fit is
 * trusted. A real line's box is about as tall as the text it holds (ratio ~1);
 * a recognizer box merging a label and the value under it measures 2–5.
 */
const LINE_ASPECT_TOLERANCE = 1.35;

/**
 * How small a merged line's replacement may be drawn, relative to the band's own
 * text size, before the line is left as scanned pixels. Below this the merged
 * text is unreadable and overlaps its neighbour.
 */
const MERGED_MIN_SIZE_RATIO = 0.6;

const OCR_FONT_ASCENT_RATIO = 1854 / 2048;
const OCR_FONT_DESCENT_RATIO = 434 / 2048;

/**
 * Minimum total per-channel contrast (vs the local background) for a pixel to
 * count as ink. Glyph cores contrast strongly; anti-aliased fringes and the
 * background itself fall below this and are excluded from the ink estimate.
 */
const INK_CONTRAST_THRESHOLD = 90;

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
 * Returns an `0xRRGGBB` colour used as the ink-contrast reference. Pure —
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
 * pixels INSIDE its image rect that contrast strongly with the representative
 * local background (`backgroundRgb`). Contrast — not raw luminance — is the
 * criterion, so this works for dark-on-light AND light-on-dark scans and preserves
 * coloured ink. Returns `null` when no background image is available or no pixel
 * contrasts (caller falls back to black). Pure — unit-tested with inline fixtures.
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
 * coarse grid of opaque pixels. It provides the ink-contrast reference when the
 * per-line ring sample fails (rect flush to an edge or transparent ring). `null`
 * when no image is available or the page is fully transparent. Pure — unit-tested
 * with inline fixtures.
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

// ── Patch safety (D5) ────────────────────────────────────────────────────────
//
// Measured on a real scan before these gates existed: `status: "ok"` with 33
// patches, yet a 387 px ink residue inside the stamp, a grey halo, and background
// rectangles painted over the stamp and the handwritten signature with wrong text
// on top. A patch is therefore VERIFIED before it is written; a line whose patch
// cannot be verified clean is left as scanned pixels (`linesSkipped`) instead of
// being damaged.

/**
 * How far a pixel may sit from the page paper and still count as CLEAN paper
 * (anti-aliased glyph edges are further away and are erased on purpose).
 */
const CLEAN_PAPER_TOLERANCE = 12;

/** Luma shift on clean paper above which the patch paints a visible halo. */
const HALO_DELTA_LUMA = 24;

/** A patch may not leave a single original ink pixel behind. */
const MAX_RESIDUAL_INK_PX = 0;

/** A patch may not shift a single clean-paper pixel into a halo. */
const MAX_HALO_PX = 0;

/**
 * Largest connected ink blob a TEXT line may hold, as a share of the patch height
 * squared. Glyph strokes stay far below this (measured: ≤ 0.14); a stamp or a
 * signature flourish blows past it (measured: 0.37 – 0.80). Form rules (solid ink
 * runs across the whole patch) are excluded — they are restored on purpose.
 */
const MAX_BLOB_AREA_RATIO = 0.25;

/**
 * Ink share of the patch above which the zone is a solid graphic rather than a
 * text line. Measured on the reference scan: text lines 5 – 26 %, stamp 42 %.
 */
const MAX_INK_COVERAGE = 0.35;

/** Median channel spread above which the ink is not a plain print/pen black. */
const MAX_INK_CHROMA = 40;

/**
 * Ink share above which COLOURED ink is treated as a stamp or a signature rather
 * than coloured text: a blue-pen text line stays thin (measured ≤ 14 %), a stamp
 * does not. Coloured text below this share keeps being replaced, as before.
 */
const COLOURED_INK_MIN_COVERAGE = 0.15;

/** How far the patch paper may sit from the page paper (tinted zone → graphic). */
const MAX_PAPER_DEVIATION = 20;

/** Paper texture (luma std-dev) above which the zone is not plain paper. */
const MAX_PAPER_LUMA_SD = 25;

/**
 * Smallest replacement size, relative to the size the scanned box implies
 * (`boxHeightPt / emRatio`). Below this the replacement is visibly smaller than
 * the glyphs it replaces (measured worst case: 0.73).
 */
export const MIN_REPLACEMENT_SIZE_RATIO = 0.9;

/** Why a candidate patch was refused. */
export type PatchRefusalReason = "graphic-zone" | "residual-ink" | "halo";

/** The verdict of {@link assessRasterPatch}, with every measured quantity. */
export interface PatchAssessment {
  /** Whether the patch may be written. */
  safe: boolean;
  /** First failing check, when `safe` is false. */
  reason?: PatchRefusalReason;
  /** Original ink pixels that survive inside the patch. */
  residualInk: number;
  /** Paper pixels the patch turns grey. */
  haloPixels: number;
  /** Largest connected ink blob ÷ patch height² (form rules excluded). */
  largestBlobRatio: number;
  /** Share of the patch covered by ink. */
  inkCoverage: number;
  /** Median (max − min) channel spread of the ink inside the patch. */
  inkChroma: number;
  /** Mean luma of the non-ink pixels inside the patch. */
  paperLuma: number;
  /** Std-dev of the luma of the non-ink pixels inside the patch. */
  paperLumaSd: number;
}

/** Mean of a numeric list (0 for an empty list). */
function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** Population standard deviation of a numeric list (0 for fewer than 2 values). */
function standardDeviation(values: number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  let sum = 0;
  for (const value of values) sum += (value - average) ** 2;
  return Math.sqrt(sum / values.length);
}

/** Luma (0..255) of an `0xRRGGBB` colour. */
function rgbLuma(rgb: number): number {
  return (((rgb >> 16) & 0xff) + ((rgb >> 8) & 0xff) + (rgb & 0xff)) / 3;
}

/**
 * Decide whether a synthesised patch may be painted over `rect`.
 *
 * `page` is the raster the patch will REPLACE (the current page state, so a
 * later line sees the reconstruction of an earlier one), `patch` the candidate
 * crop (RGBA, `rect.width × rect.height`) and `pageBackgroundLuma` the page's
 * paper luma. Pure — unit-tested with inline fixtures.
 *
 * Refuses, in this order:
 *   - `graphic-zone` — the zone is not text on paper: a blob far larger than any
 *     glyph (stamp, signature flourish, solid graphic), an ink share no text line
 *     reaches, dense coloured ink (a stamp or a signature — thin coloured text is
 *     still replaced), a tinted paper, or a paper texture the reconstruction
 *     could not reproduce;
 *   - `residual-ink` — the patch leaves original ink behind (half-erased glyphs).
 *     Rows/columns that are a solid ink run across the whole rect in `page` are
 *     excluded: those are form rules the reconstruction restores on purpose;
 *   - `halo` — the patch moves a clean paper pixel visibly away from the paper.
 *
 * Ink is read against the page polarity, so a dark scan (light glyphs) is
 * assessed like a light one. Throws on malformed input rather than assessing
 * garbage.
 */
export function assessRasterPatch(
  page: { width: number; height: number; rgba: Uint8Array },
  patch: Uint8Array,
  rect: { left: number; top: number; width: number; height: number },
  pageBackgroundLuma: number,
): PatchAssessment {
  const { left, top, width, height } = rect;
  const integers = [left, top, width, height].every((value) => Number.isInteger(value));
  if (
    !integers ||
    width <= 0 ||
    height <= 0 ||
    left < 0 ||
    top < 0 ||
    left + width > page.width ||
    top + height > page.height
  ) {
    throw new Error(
      `assessRasterPatch: the rect ${left},${top} ${width}x${height} leaves the ${page.width}x${page.height} raster`,
    );
  }
  if (patch.length !== width * height * 4) {
    throw new Error(
      `assessRasterPatch: the patch holds ${patch.length} bytes, expected ${width * height * 4}`,
    );
  }
  if (!Number.isFinite(pageBackgroundLuma)) {
    throw new Error("assessRasterPatch: the page background luma must be finite");
  }

  const pageLumaAt = (x: number, y: number): number => {
    const i = (y * page.width + x) * 4;
    return (page.rgba[i]! + page.rgba[i + 1]! + page.rgba[i + 2]!) / 3;
  };
  const patchLumaAt = (x: number, y: number): number => {
    const i = (y * width + x) * 4;
    return (patch[i]! + patch[i + 1]! + patch[i + 2]!) / 3;
  };

  // Ink is read against the page polarity: dark glyphs on light paper, or light
  // glyphs on a dark scan (both are supported by the pipeline).
  const darkPage = pageBackgroundLuma < INK_LUMA_THRESHOLD;
  const isInkLuma = (luma: number): boolean =>
    darkPage ? luma > INK_LUMA_THRESHOLD : luma < INK_LUMA_THRESHOLD;

  // A row/column that is ink across the WHOLE rect in the page is a form rule:
  // restoring it is intentional, so it must not count as residue.
  const ruleRow = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    let solid = true;
    for (let x = 0; x < width && solid; x++) {
      if (!isInkLuma(pageLumaAt(left + x, top + y))) solid = false;
    }
    ruleRow[y] = solid ? 1 : 0;
  }
  const ruleColumn = new Uint8Array(width);
  for (let x = 0; x < width; x++) {
    let solid = true;
    for (let y = 0; y < height && solid; y++) {
      if (!isInkLuma(pageLumaAt(left + x, top + y))) solid = false;
    }
    ruleColumn[x] = solid ? 1 : 0;
  }

  let residualInk = 0;
  let haloPixels = 0;
  let inkPixels = 0;
  let largestBlob = 0;
  const chromas: number[] = [];
  const paperLumas: number[] = [];
  const visited = new Uint8Array(width * height);

  /** Ink that is NOT part of a form rule (rules are restored on purpose). */
  const isGlyphInk = (x: number, y: number): boolean =>
    isInkLuma(pageLumaAt(left + x, top + y)) && !ruleRow[y] && !ruleColumn[x];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pageIndex = ((top + y) * page.width + (left + x)) * 4;
      const red = page.rgba[pageIndex]!;
      const green = page.rgba[pageIndex + 1]!;
      const blue = page.rgba[pageIndex + 2]!;
      const luma = (red + green + blue) / 3;
      const patched = patchLumaAt(x, y);

      if (isInkLuma(luma)) {
        inkPixels++;
        // A form rule is restored on purpose, so its colour must not make the
        // line look like a coloured stamp.
        if (!ruleRow[y] && !ruleColumn[x]) {
          chromas.push(Math.max(red, green, blue) - Math.min(red, green, blue));
        }
        if (isInkLuma(patched) && !ruleRow[y] && !ruleColumn[x]) residualInk++;

        // Largest 4-connected ink blob (iterative flood fill).
        const seed = y * width + x;
        if (!visited[seed] && isGlyphInk(x, y)) {
          visited[seed] = 1;
          let size = 0;
          const stack: number[] = [seed];
          while (stack.length > 0) {
            const index = stack.pop()!;
            size++;
            const cx = index % width;
            const cy = (index - cx) / width;
            const neighbours = [
              cx > 0 ? index - 1 : -1,
              cx < width - 1 ? index + 1 : -1,
              cy > 0 ? index - width : -1,
              cy < height - 1 ? index + width : -1,
            ];
            for (const neighbour of neighbours) {
              if (neighbour < 0 || visited[neighbour]) continue;
              const nx = neighbour % width;
              const ny = (neighbour - nx) / width;
              if (!isGlyphInk(nx, ny)) continue;
              visited[neighbour] = 1;
              stack.push(neighbour);
            }
          }
          if (size > largestBlob) largestBlob = size;
        }
      } else {
        paperLumas.push(luma);
        // Halo: the patch moved a CLEAN paper pixel visibly away from the paper.
        // Anti-aliased glyph edges are not clean paper — erasing them is correct.
        if (
          Math.abs(luma - pageBackgroundLuma) <= CLEAN_PAPER_TOLERANCE &&
          Math.abs(patched - luma) > HALO_DELTA_LUMA
        ) {
          haloPixels++;
        }
      }
    }
  }

  const paperLuma = mean(paperLumas);
  const paperLumaSd = standardDeviation(paperLumas);
  const inkChroma = median(chromas);
  const largestBlobRatio = largestBlob / (height * height);
  const inkCoverage = inkPixels / (width * height);

  const graphicZone =
    largestBlobRatio > MAX_BLOB_AREA_RATIO ||
    inkCoverage > MAX_INK_COVERAGE ||
    (inkChroma > MAX_INK_CHROMA && inkCoverage > COLOURED_INK_MIN_COVERAGE) ||
    Math.abs(paperLuma - pageBackgroundLuma) > MAX_PAPER_DEVIATION ||
    paperLumaSd > MAX_PAPER_LUMA_SD;
  const residual = residualInk > MAX_RESIDUAL_INK_PX;
  const halo = haloPixels > MAX_HALO_PX;

  const assessment: PatchAssessment = {
    safe: !graphicZone && !residual && !halo,
    residualInk,
    haloPixels,
    largestBlobRatio,
    inkCoverage,
    inkChroma,
    paperLuma,
    paperLumaSd,
  };
  if (graphicZone) assessment.reason = "graphic-zone";
  else if (residual) assessment.reason = "residual-ink";
  else if (halo) assessment.reason = "halo";
  return assessment;
}

/**
 * Whether the embedded font can render EVERY character of EVERY word in a line.
 * `covered` is the font's Unicode coverage set, or `null` when coverage could not
 * be determined (then we assume renderable — best effort, never silently skip).
 * A non-renderable line is left as scanned (no patch, no text) to avoid blank
 * zones and `.notdef` tofu.
 */
/**
 * How many distinct ink bands (contiguous rows carrying ink) a line's pixel box
 * holds.
 *
 * The recognizer returns ONE box per recognized line, and that box is normally
 * tight. It sometimes merges a printed label with the value written under it:
 * the box then spans two visual lines, and fitting the replacement to its height
 * drew the text two to four times too tall, over the neighbouring content — the
 * original pixels were erased and replaced by oversized text. A single band is a
 * real line; several bands mean the box is not one line.
 */
function inkBands(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Array<{ top: number; height: number }> {
  const x0 = Math.max(0, Math.floor(left));
  const y0 = Math.max(0, Math.floor(top));
  const x1 = Math.min(width, Math.ceil(right));
  const y1 = Math.min(height, Math.ceil(bottom));
  if (x1 <= x0 || y1 <= y0) return [];
  // Row ink profile first: a row counts as ink when it is within reach of the
  // box's DENSEST row, not against a fixed share of its width. A box holding two
  // text lines has a lighter gap between them; a fixed threshold that is low
  // enough to catch thin serifs is also low enough to call that gap ink, and the
  // two lines then read as one tall band.
  const profile: number[] = [];
  let peak = 0;
  for (let y = y0; y < y1; y++) {
    let ink = 0;
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if ((rgba[i]! + rgba[i + 1]! + rgba[i + 2]!) / 3 < INK_LUMA_THRESHOLD) ink++;
    }
    profile.push(ink);
    if (ink > peak) peak = ink;
  }
  if (peak === 0) return [];
  const minInk = Math.max(2, Math.round(peak * 0.25));
  const bands: Array<{ top: number; height: number }> = [];
  let bandTop = -1;
  for (let y = y0; y < y1; y++) {
    const ink = profile[y - y0]!;
    if (ink >= minInk) {
      if (bandTop < 0) bandTop = y;
    } else if (bandTop >= 0) {
      // A form rule or a dotted leader is only 1–3 rows tall; only a real text
      // line counts, so a line sitting on a rule is not mistaken for two lines.
      if (y - bandTop >= 4) bands.push({ top: bandTop, height: y - bandTop });
      bandTop = -1;
    }
  }
  if (bandTop >= 0 && y1 - bandTop >= 4) bands.push({ top: bandTop, height: y1 - bandTop });
  return bands;
}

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
 * OCR a scanned PDF into an EDITABLE one: reconstruct each recognized line's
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
  const pageTexts = await extractPlainText(pdfBytes, textExtractionOptionsForOcr(options.pageRange));
  const targetPages = filterPagesByRange(
    (force ? pageTexts : pageTexts.filter((p) => p.text.trim().length === 0)).map(
      (p) => p.pageNumber
    ),
    options.pageRange
  );

  if (targetPages.length === 0) {
    return { bytes: pdfBytes, pagesProcessed: 0, wordsAdded: 0, masksAdded: 0, linesSkipped: 0, status: "noop" };
  }

  const scale = dpi / 72;
  const model = scriptTokensToOcrModel(options.languages, options.handwriting);
  const giga = await getEngine();
  const doc = giga.open(pdfBytes);

  let pagesProcessed = 0;
  let wordsAdded = 0;
  let masksAdded = 0;
  let linesSkipped = 0;

  try {
    // Embed a real Unicode font ONCE for the document and read its EXACT coverage.
    // Without a visible font we cannot lay editable text, and patching would only
    // remove scanned content — so abort and restore the original bytes.
    const { fontObj, covered } = setupOcrFont(doc);
    if (fontObj === 0) {
      const error = "no visible font could be embedded";
      engineLogger.warn("ocr-editable: " + error + "; leaving scan untouched");
      return {
        bytes: pdfBytes,
        pagesProcessed: 0,
        wordsAdded: 0,
        masksAdded: 0,
        linesSkipped: 0,
        status: "failed",
        error,
      };
    }

    for (const pageNumber of targetPages) {
      const info = doc.pageInfo(pageNumber);

      // Rasterise and recognise exactly like the searchable mode: the displayed
      // frame first, the engine's own frame when the displayed one reads poorly.
      // The frame that was kept drives BOTH the geometry and the raster the
      // patches are synthesised from, so pixels align 1:1 with the word boxes.
      let rendered: OcrPageRaster;
      try {
        rendered = renderPageForOcr(giga, doc, pageNumber, scale);
      } catch (err) {
        const error = `page ${pageNumber}: ${err instanceof Error ? err.message : String(err)}`;
        engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
        return {
          bytes: pdfBytes,
          pagesProcessed: 0,
          wordsAdded: 0,
          masksAdded: 0,
          linesSkipped: 0,
          status: "failed",
          error,
        };
      }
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

      const lines = groupWordsIntoLines(words);
      if (lines.length === 0) continue;

      // Decode the raster of the frame the boxes were read in — every line patch
      // is synthesised from it, so reconstruction adds no extra full-page renders.
      const framePng = recognition.frame === "displayed" ? rendered.png : rendered.source.png;
      const background = decodePage(giga, framePng);
      if (!background) {
        const error = `could not decode rendered page ${pageNumber} for background reconstruction`;
        engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
        return {
          bytes: pdfBytes,
          pagesProcessed: 0,
          wordsAdded: 0,
          masksAdded: 0,
          linesSkipped: 0,
          status: "failed",
          error,
        };
      }

      // The decoded raster must be the frame the boxes are expressed in: any
      // other raster would place every patch and run beside the scan.
      if (background.width !== ctx.imageWidth || background.height !== ctx.imageHeight) {
        const error =
          `page ${pageNumber}: the ${background.width}x${background.height} raster does not match the ` +
          `${ctx.imageWidth}x${ctx.imageHeight} frame the words were recognized in`;
        engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
        return {
          bytes: pdfBytes,
          pagesProcessed: 0,
          wordsAdded: 0,
          masksAdded: 0,
          linesSkipped: 0,
          status: "failed",
          error,
        };
      }

      const pageBackgroundLuma = rgbLuma(samplePageBackground(background) ?? WHITE_RGB);

      // 2a. Read every line's background/ink from the ORIGINAL raster before any
      //     patch mutates it, then reconstruct each renderable line. This preserves
      //     coloured ink even when padded line rectangles overlap.
      const pendingLines: {
        line: NativeOcrWord[];
        pdfBox: ReturnType<typeof ocrWordToPdfBox>;
        inkByWord: Map<NativeOcrWord, number>;
        placements: Map<NativeOcrWord, PdfWordPlacement>;
      }[] = [];
      for (const line of lines) {
        if (!lineIsRenderable(line, covered)) continue;
        const rawBox = unionWordBox(line);
        // A box holding several ink bands is not ONE line: the recognizer merged
        // two visual lines. Fitting the replacement to the whole box drew it two
        // to four times too tall over the neighbouring content, so such a line
        // used to be left as scanned pixels — which cost most of a dense form's
        // text its editability (measured on the reference scan: 43 of 151 words).
        //
        // Instead, place the replacement in the TALLEST band alone and patch only
        // that band: the other visual lines keep their pixels, so nothing is
        // erased without a replacement, and the line still becomes editable. The
        // recognizer's text is the concatenation of the merged lines, so it is
        // fitted to the band's own width and may read as one line where there
        // were two — the recognizer's doing, not the pipeline's.
        const bands = inkBands(
          background.rgba,
          background.width,
          background.height,
          rawBox.left,
          rawBox.top,
          rawBox.left + rawBox.width,
          rawBox.top + rawBox.height,
        );
        let linesMergedHere = false;
        if (bands.length > 1) {
          const tallest = bands.reduce((a, b) => (b.height > a.height ? b : a));
          for (const word of line) {
            word.y = tallest.top;
            word.h = tallest.height;
          }
          linesMergedHere = true;
        }
        // The patch and the placement both follow the (possibly narrowed) words,
        // so a merged line only erases the band it redraws.
        const pixelBox = unionWordBox(line);
        const pdfBox = ocrWordToPdfBox(pixelBox, ctx);
        if (pdfBox.w < 0.5 || pdfBox.h < 0.5) continue;
        // The size at which the WHOLE line's text fits its box. A recognizer box
        // that spans a label and the value written under it is far taller than
        // its own text needs, and fitting the replacement to that height drew it
        // two to four times too tall, over the neighbouring content. Capping
        // every run at the line-level width fit keeps the replacement inside the
        // line's real extent without dropping the line.
        // The line's extent ALONG the text direction and ACROSS it, in user space.
        // For a rotated frame the two swap: with /Rotate 90 the text runs along
        // user +y, so the axis-aligned box's height is the line's length.
        const quarterTurn = ctx.rotation === 90 || ctx.rotation === 270;
        const alongPt = quarterTurn ? pdfBox.h : pdfBox.w;
        const acrossPt = quarterTurn ? pdfBox.w : pdfBox.h;

        const lineRunWidth = line.reduce((width, word) => {
          const hasNonAscii = [...word.text].some((char) => char.codePointAt(0)! > 0x7e);
          return (
            width +
            (hasNonAscii
              ? [...word.text].reduce(
                  (w, char) =>
                    w + (char.codePointAt(0)! > 0x7e ? 1.2 : giga.helveticaWidth(100, char) / 100),
                  0,
                )
              : giga.helveticaWidth(100, word.text) / 100)
          );
        }, 0);
        const lineFontSizeCap =
          lineRunWidth > 0
            ? (alongPt / lineRunWidth) * (linesMergedHere ? 1 : LINE_ASPECT_TOLERANCE)
            : Number.POSITIVE_INFINITY;
        // A merged line's text is the concatenation of two visual lines, so it
        // rarely fits the single band it is drawn into. When it only fits at a
        // fraction of the band's own text size the replacement is unreadable and
        // spills over the neighbouring line's pixels — worse than leaving the
        // pixels alone. Keep the line only when it still reads at a credible size.
        const emRatio = OCR_FONT_ASCENT_RATIO + OCR_FONT_DESCENT_RATIO;
        if (linesMergedHere && emRatio > 0) {
          const bandSize = acrossPt / emRatio;
          if (lineFontSizeCap < MERGED_MIN_SIZE_RATIO * bandSize) {
            linesSkipped += 1;
            continue;
          }
        }

        // Sample the line background and every word's ink from the ORIGINAL raster
        // (before any patch mutates it), so coloured ink survives even when padded
        // line rectangles overlap.
        const fill =
          sampleLineBackground(background, pdfBox, ctx) ??
          samplePageBackground(background) ??
          WHITE_RGB;
        const inkByWord = new Map<NativeOcrWord, number>();
        const wordHasInk = new Map<NativeOcrWord, boolean>();
        for (const word of line) {
          const wordRect = { left: word.x, top: word.y, width: word.w, height: word.h };
          const sampled = sampleInkColor(background, wordRect, fill);
          wordHasInk.set(word, sampled !== null);
          inkByWord.set(word, sampled ?? BLACK_RGB);
        }

        // Place every word BEFORE patching, so a line whose replacement could not
        // be drawn at a credible size is refused without touching a pixel.
        // Points per image pixel of the frame the boxes were read in — the
        // displayed width is the page HEIGHT for a quarter turn.
        const pointsPerPixel =
          (ctx.rotation === 90 || ctx.rotation === 270 ? ctx.pageHeight : ctx.pageWidth) /
          ctx.imageWidth;
        const placements = new Map<NativeOcrWord, PdfWordPlacement>();
        let tooSmall = false;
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
          if (placement.fontSize > lineFontSizeCap) {
            placement.fontSize = lineFontSizeCap;
          }
          if (placement.fontSize < 1) {
            const error = `visible font size below 1pt for "${word.text}" on page ${pageNumber}`;
            engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
            return {
              bytes: pdfBytes,
              pagesProcessed: 0,
              wordsAdded: 0,
              masksAdded: 0,
              linesSkipped: 0,
              status: "failed",
              error,
            };
          }
          // The size the scanned box implies — the replacement must not be drawn
          // visibly smaller than the glyphs it replaces. A word box holding no
          // scanned ink has no glyph size to respect.
          const impliedSize = emRatio > 0 ? (word.h * pointsPerPixel) / emRatio : 0;
          if (
            wordHasInk.get(word) === true &&
            impliedSize > 0 &&
            placement.fontSize / impliedSize < MIN_REPLACEMENT_SIZE_RATIO
          ) {
            tooSmall = true;
            break;
          }
          placements.set(word, placement);
        }
        if (tooSmall) {
          engineLogger.info("ocr-editable: line left as scanned pixels (replacement too small)", {
            pageNumber,
            text: line.map((word) => word.text).join(" "),
          });
          linesSkipped += 1;
          continue;
        }

        pendingLines.push({ line, pdfBox, inkByWord, placements });
      }

      const patchedLines: {
        line: NativeOcrWord[];
        inkByWord: Map<NativeOcrWord, number>;
        placements: Map<NativeOcrWord, PdfWordPlacement>;
      }[] = [];
      for (const { line, pdfBox, inkByWord, placements } of pendingLines) {
        const quarterTurn = ctx.rotation === 90 || ctx.rotation === 270;
        const pad = Math.min((quarterTurn ? pdfBox.w : pdfBox.h) * 0.1, 1.5);
        const paddedBox = {
          x: pdfBox.x - pad,
          y: pdfBox.y - pad,
          w: pdfBox.w + pad * 2,
          h: pdfBox.h + pad * 2,
        };
        const imageRect = pdfBoxToImageRect(paddedBox, ctx);
        const left = Math.max(0, Math.floor(imageRect.left));
        const top = Math.max(0, Math.floor(imageRect.top));
        const right = Math.min(background.width, Math.ceil(imageRect.left + imageRect.width));
        const bottom = Math.min(background.height, Math.ceil(imageRect.top + imageRect.height));
        if (right <= left || bottom <= top) continue;

        try {
          const patch = synthesizeAxisAlignedRasterPatch(
            background.rgba,
            background.width,
            background.height,
            left,
            top,
            right - left,
            bottom - top,
          );
          // Verify the reconstruction BEFORE writing it: a patch that would paint
          // over a stamp or a signature, leave a glyph fragment behind or darken
          // the paper into a grey rectangle is refused, and the line keeps its
          // scanned pixels (nothing is erased without a clean replacement).
          const assessment = assessRasterPatch(
            background,
            patch,
            { left, top, width: right - left, height: bottom - top },
            pageBackgroundLuma,
          );
          if (!assessment.safe) {
            engineLogger.info("ocr-editable: line left as scanned pixels (unsafe patch)", {
              pageNumber,
              reason: assessment.reason,
              residualInk: assessment.residualInk,
              haloPixels: assessment.haloPixels,
              largestBlobRatio: assessment.largestBlobRatio,
              text: line.map((word) => word.text).join(" "),
            });
            linesSkipped += 1;
            continue;
          }
          // `addImage` paints an UNROTATED bitmap: when the boxes were read in the
          // displayed frame, the patch must be turned back to the page's own
          // frame before it is placed. The placement box comes from the same
          // mapping, so the pixels land exactly on the glyphs they replace.
          const placed =
            ctx.rotation === 0
              ? { rgba: patch, width: right - left, height: bottom - top }
              : rotateRasterToDisplayedFrame(
                  { rgba: patch, width: right - left, height: bottom - top },
                  ((360 - ctx.rotation) % 360) as 0 | 90 | 180 | 270,
                );
          const patchPng = giga.rgbaToPng(placed.rgba, placed.width, placed.height);
          if (patchPng.length === 0) throw new Error("the engine returned an empty patch PNG");
          const patchBox = ocrWordToPdfBox(
            { left, top, width: right - left, height: bottom - top },
            ctx,
          );
          if (
            !doc.addImage(
              pageNumber,
              patchPng,
              patchBox.x,
              patchBox.y,
              patchBox.w,
              patchBox.h,
              1,
            )
          ) {
            throw new Error("the engine refused to place the reconstructed patch");
          }
          // Later overlapping lines must see this reconstruction, not the original
          // glyphs, and their patches must reproduce the same pixels in the overlap.
          for (let y = 0; y < bottom - top; y++) {
            const source = y * (right - left) * 4;
            const target = ((top + y) * background.width + left) * 4;
            background.rgba.set(
              patch.subarray(source, source + (right - left) * 4),
              target,
            );
          }
        } catch (err) {
          const error = `background reconstruction failed on page ${pageNumber}: ${err instanceof Error ? err.message : String(err)}`;
          engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
          return {
            bytes: pdfBytes,
            pagesProcessed: 0,
            wordsAdded: 0,
            masksAdded: 0,
            linesSkipped: 0,
            status: "failed",
            error,
          };
        }
        masksAdded += 1;
        patchedLines.push({ line, inkByWord, placements });
      }

      // 2b. Draw REAL VISIBLE text (render mode 0) on top of the patches, one run
      //     per word, in the embedded Unicode font. The placement fits the em-box
      //     to the bbox height (descenders inside the patch) and shrinks the font
      //     to fit the bbox width. Only words whose line patch was verified clean
      //     are drawn. Ink colours come from the immutable pre-patch samples above.
      for (const { line, inkByWord, placements } of patchedLines) {
        for (const word of line) {
          const placement = placements.get(word);
          if (!placement) {
            const error = `no placement for "${word.text}" on page ${pageNumber}`;
            engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
            return {
              bytes: pdfBytes,
              pagesProcessed: 0,
              wordsAdded: 0,
              masksAdded: 0,
              linesSkipped: 0,
              status: "failed",
              error,
            };
          }
          const ink = inkByWord.get(word) ?? BLACK_RGB;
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
            // A patch is already placed; a missing run would leave removed glyphs.
            // Abort the WHOLE operation and restore the original bytes atomically.
            const error = `addText failed for "${word.text}" on page ${pageNumber}`;
            engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
            return {
              bytes: pdfBytes,
              pagesProcessed: 0,
              wordsAdded: 0,
              masksAdded: 0,
              linesSkipped: 0,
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
        const error = "editable OCR placed patches without any visible text";
        engineLogger.error("ocr-editable: " + error + "; rolling back to original bytes");
        return {
          bytes: pdfBytes,
          pagesProcessed: 0,
          wordsAdded: 0,
          masksAdded: 0,
          linesSkipped: 0,
          status: "failed",
          error,
        };
      }
      return { bytes: pdfBytes, pagesProcessed: 0, wordsAdded: 0, masksAdded: 0, linesSkipped, status: "noop" };
    }

    const bytes = doc.saveCompressed();

    engineLogger.info("ocr-editable: editable OCR text + background patches added", {
      pagesProcessed,
      wordsAdded,
      masksAdded,
      linesSkipped,
      dpi,
      inputBytes: pdfBytes.byteLength,
      outputBytes: bytes.byteLength,
    });

    return { bytes, pagesProcessed, wordsAdded, masksAdded, linesSkipped, status: "ok" };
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
    return { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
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

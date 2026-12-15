/**
 * Legacy-OCR overlay detection — identifies pages produced by the OLD editable
 * OCR pipeline: a full-page scan image whose glyphs are hidden under opaque
 * background rectangles, with an INVISIBLE OCR text layer (render mode 3) on
 * top. Such a page looks editable but its "text" is only a hidden hit-target
 * over masked scan pixels, so consumers may offer to re-run the modern OCR.
 *
 * Signature (all conditions required):
 *   - ≥ 3 non-empty text runs, and EVERY non-empty run is render mode 3
 *     (invisible). Any visible run (mode 0 / undefined) disqualifies the page.
 *   - At least one image, and EVERY image covers ≥ 90% of the page area
 *     (a full-page scan, not a logo or a photo).
 *   - ≥ 3 opaque, stroke-less mask rectangles whose height is ≤ 3× the median
 *     run font size, together containing ≥ 80% of the runs (each run counts as
 *     contained when its bounds fit a mask expanded by 2 pt on every side).
 *
 * Pure — no engine, no I/O; unit-tested with inline element fixtures.
 */

import type { Element, ImageElement, ShapeElement, TextElement } from "@giga-pdf/types";

/** Minimum number of non-empty invisible text runs. */
const MIN_TEXT_RUNS = 3;
/** Minimum number of qualifying mask rectangles. */
const MIN_MASKS = 3;
/** Fraction of runs that must sit inside the masks (inclusive). */
const MIN_COVERED_RATIO = 0.8;
/** Containment slack on each side of a mask, in PDF points. */
const CONTAINMENT_TOLERANCE_PT = 2;
/** Minimum fraction of the page area EVERY image must cover (inclusive). */
const MIN_IMAGE_AREA_RATIO = 0.9;
/** A mask taller than this multiple of the median font size is not a mask. */
const MAX_MASK_HEIGHT_FACTOR = 3;

export interface LegacyOcrPageInput {
  /** Page width in PDF points (same coordinate space as the element bounds). */
  pageWidth: number;
  /** Page height in PDF points. */
  pageHeight: number;
  /** The page's parsed elements (text, image, shape, …). */
  elements: readonly Element[];
}

/** Median of a numeric list (lower-middle for even counts). 0 for an empty list. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

/** Whether a run's bounds fit inside a mask expanded by the tolerance. */
function containsRun(mask: ShapeElement, run: TextElement, tolerance: number): boolean {
  const m = mask.bounds;
  const r = run.bounds;
  return (
    r.x >= m.x - tolerance &&
    r.y >= m.y - tolerance &&
    r.x + r.width <= m.x + m.width + tolerance &&
    r.y + r.height <= m.y + m.height + tolerance
  );
}

/**
 * Whether a shape is an opaque, stroke-less background mask rectangle no taller
 * than `maxHeight` (3× the median run font size).
 */
function isMaskRectangle(shape: ShapeElement, maxHeight: number): boolean {
  const s = shape.style;
  const noStroke = s.strokeColor === null || s.strokeWidth <= 0 || s.strokeOpacity <= 0;
  return (
    shape.shapeType === "rectangle" &&
    s.fillColor !== null &&
    s.fillOpacity >= 1 &&
    noStroke &&
    shape.bounds.height <= maxHeight
  );
}

/**
 * Detect the legacy editable-OCR overlay signature on a parsed page.
 * See the module doc for the exact conditions. Pure.
 */
export function detectLegacyOcrOverlay(input: LegacyOcrPageInput): boolean {
  const { pageWidth, pageHeight, elements } = input;
  const pageArea = pageWidth * pageHeight;
  if (pageArea <= 0) return false;

  const runs = elements.filter(
    (el): el is TextElement => el.type === "text" && el.content.trim().length > 0
  );
  if (runs.length < MIN_TEXT_RUNS) return false;
  // Every non-empty run must be invisible (mode 3); undefined ⇒ fill (0).
  if (!runs.every((run) => run.style.renderingMode === 3)) return false;

  const images = elements.filter((el): el is ImageElement => el.type === "image");
  if (images.length === 0) return false;
  if (
    !images.every((img) => img.bounds.width * img.bounds.height >= MIN_IMAGE_AREA_RATIO * pageArea)
  ) {
    return false;
  }

  const medianFontSize = median(runs.map((run) => run.style.fontSize));
  const masks = elements.filter(
    (el): el is ShapeElement =>
      el.type === "shape" && isMaskRectangle(el, MAX_MASK_HEIGHT_FACTOR * medianFontSize)
  );
  if (masks.length < MIN_MASKS) return false;

  const covered = runs.filter((run) =>
    masks.some((mask) => containsRun(mask, run, CONTAINMENT_TOLERANCE_PT))
  );
  return covered.length / runs.length >= MIN_COVERED_RATIO;
}

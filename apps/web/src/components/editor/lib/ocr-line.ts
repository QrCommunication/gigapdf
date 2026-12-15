/**
 * ocr-line.ts
 *
 * Pure foundations for editing ONE invisible OCR line on a scanned page.
 *
 * A searchable OCR PDF carries its recognized text as INVISIBLE runs (PDF text
 * rendering mode 3, ISO 32000-1 §9.3.6) laid over the scan pixels. Editing a
 * single line means: remove that line's invisible runs, paint an opaque mask
 * over the line's scanned glyphs, and lay a REAL VISIBLE replacement run on top
 * — without touching any other line or any pixel outside the line's bbox.
 *
 * This module owns the three pure steps shared by the (future) editor UI and the
 * engine proof (`packages/pdf-engine/__tests__/render/ocr-line-commit.test.ts`):
 *
 *   - {@link isOcrInvisibleRun}   — predicate for a non-empty Tr3 text run;
 *   - {@link collectOcrLineRuns}  — band the page's invisible runs into the seed's
 *                                   visual line (centreY ±0.6·medianH), sorted X;
 *   - {@link buildOcrLineCommit}  — build the ordered `ElementOperation[]` baked by
 *                                   the EXISTING `/api/pdf/apply-elements` pipeline
 *                                   (`applyOperations`): delete(index) per run →
 *                                   add mask rectangle → add visible text.
 *
 * No binary API change, no engine import, no DOM — only types. The deletes carry
 * the engine run `index` so `applyOperations` fires the lossless in-place
 * `removeElement` (never a redaction, which would destroy scan pixels). The mask
 * is added BEFORE the text so the paint order is [scan] → [mask] → [text].
 *
 * Scope of this tranche: rotation 0 ONLY (an explicit gate refuses rotated pages
 * and rotated runs) and Latin replacement text ONLY (non-Latin content is refused
 * honestly rather than baked as `.notdef` tofu). The visible run uses the bundled
 * Liberation Sans Regular face; its size fits the line's em-box to the union bbox
 * height via the real hhea metrics (ascent 1854, descent 434, unitsPerEm 2048).
 */

import type { Bounds, Element, ShapeElement, TextElement } from "@giga-pdf/types";
import type { ElementOperation } from "@giga-pdf/editor";

/** PDF text rendering mode 3 = invisible (the searchable OCR layer). */
const OCR_INVISIBLE_RENDERING_MODE = 3;

/** The bundled metric-compatible face used for the visible replacement run. */
export const OCR_LINE_FONT_FAMILY = "LiberationSans-Regular";

/** Real Liberation Sans Regular hhea metrics (unitsPerEm 2048). */
const ASCENT_RATIO = 1854 / 2048;
const DESCENT_RATIO = 434 / 2048;
const EM_RATIO = ASCENT_RATIO + DESCENT_RATIO;

/** Mask padding: ~10% of the line height, capped so it never eats neighbours. */
const PAD_HEIGHT_RATIO = 0.1;
const PAD_MAX_PT = 1.5;

/** Default mask fill (white) and ink (black) when the caller supplies none. */
const DEFAULT_MASK_COLOR = "#ffffff";
const DEFAULT_TEXT_COLOR = "#000000";

/** Whether a parsed element is a non-empty INVISIBLE (Tr3) OCR text run. */
export function isOcrInvisibleRun(element: Element): element is TextElement {
  return (
    element.type === "text" &&
    element.style.renderingMode === OCR_INVISIBLE_RENDERING_MODE &&
    element.content.trim().length > 0
  );
}

/** Median of a numeric list (lower-middle for even counts). 0 for an empty list. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

/** Vertical centre of a web-space (Y-down) box. */
function centreY(bounds: Bounds): number {
  return bounds.y + bounds.height / 2;
}

/**
 * Collect the invisible OCR runs sharing the seed run's visual line.
 *
 * Candidates are the page's non-empty Tr3 runs; the line band is the seed's
 * centreY ±0.6·medianH (medianH over the candidates' heights — robust to a stray
 * tall run, mirroring the OCR word→line grouping). The returned runs are sorted
 * left→right by X. Returns `[]` when the seed is not itself an invisible run.
 */
export function collectOcrLineRuns(
  elements: readonly Element[],
  seed: TextElement
): TextElement[] {
  if (!isOcrInvisibleRun(seed)) return [];
  const candidates = elements.filter(isOcrInvisibleRun);
  const medianH = median(candidates.map((r) => r.bounds.height));
  const tolerance = medianH * 0.6;
  const seedCentre = centreY(seed.bounds);
  return candidates
    .filter((r) => Math.abs(centreY(r.bounds) - seedCentre) <= tolerance)
    .sort((a, b) => a.bounds.x - b.bounds.x);
}

/** Why {@link buildOcrLineCommit} refused to build a commit (honest, never silent). */
export type OcrLineCommitRejection =
  | "empty-line"
  | "not-invisible"
  | "rotated-page"
  | "rotated-run"
  | "missing-index"
  | "empty-text"
  | "non-latin-text";

export interface OcrLineCommitOptions {
  /** 1-based page the line lives on. */
  pageNumber: number;
  /** The page's `/Rotate` flag. This tranche accepts 0 (or absent) only. */
  pageRotation?: number;
  /** Mask fill colour (hex). Defaults to white; the UI may sample the scan bg. */
  maskColor?: string;
  /** Replacement ink colour (hex). Defaults to the seed run's colour, else black. */
  textColor?: string;
}

export type OcrLineCommitResult =
  | {
      ok: true;
      /** Ordered ops: delete(index) per run → add mask → add visible text. */
      operations: ElementOperation[];
      /** Web-space mask rectangle (union bbox + pad). */
      maskBounds: Bounds;
      /** Web-space box of the visible replacement run (height = fontSize). */
      textBounds: Bounds;
      /** Replacement font size in points (em-box fitted to the union height). */
      fontSize: number;
      /** Engine run indexes deleted, descending (the in-place remove order). */
      deletedIndexes: number[];
    }
  | { ok: false; reason: OcrLineCommitRejection };

/**
 * Whether every code point of `text` is Latin script (or the typographic
 * punctuation / euro sign that accompanies Western European text). The bundled
 * Liberation Sans face covers these; anything else (CJK, Arabic, Cyrillic, Greek,
 * emoji, …) is refused honestly rather than baked as tofu.
 */
function isLatinText(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const latin =
      (cp >= 0x00 && cp <= 0x24f) || // Basic Latin … Latin Extended-B
      (cp >= 0x2000 && cp <= 0x206f) || // General Punctuation (quotes, dashes, …)
      cp === 0x20ac; // €
    if (!latin) return false;
  }
  return true;
}

/** Whether a run carries a valid engine index for a lossless in-place delete. */
function hasValidIndex(run: TextElement): boolean {
  const index = run.index;
  return (
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < 2 ** 31
  );
}

/** Union web-space bbox of a non-empty run list. */
function unionBounds(runs: readonly TextElement[]): Bounds {
  const x = Math.min(...runs.map((r) => r.bounds.x));
  const y = Math.min(...runs.map((r) => r.bounds.y));
  const right = Math.max(...runs.map((r) => r.bounds.x + r.bounds.width));
  const bottom = Math.max(...runs.map((r) => r.bounds.y + r.bounds.height));
  return { x, y, width: right - x, height: bottom - y };
}

const IDENTITY_TRANSFORM = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

/**
 * Build the ordered operations that commit an edit of ONE invisible OCR line.
 *
 * Geometry (web space, Y-down, points): the mask is the union of the line's run
 * bounds padded by min(10%·height, 1.5pt). The visible run's font size fits the
 * full ascent+descent em-box to the union HEIGHT (`height / EM_RATIO`); its box
 * height equals the font size and its top is lifted so the em-box ascent lands on
 * the union top — `addText` anchors the baseline one fontSize below the box top,
 * so descenders then sit at the union bottom, INSIDE the mask.
 *
 * Refuses (honestly, `{ ok:false, reason }`) an empty/non-invisible line, a rotated
 * page or run, a run without a valid engine index, empty replacement text, or
 * non-Latin replacement text. Never produces a partial or tofu commit.
 */
export function buildOcrLineCommit(
  lineRuns: readonly TextElement[],
  newText: string,
  options: OcrLineCommitOptions
): OcrLineCommitResult {
  const { pageNumber, pageRotation = 0, maskColor = DEFAULT_MASK_COLOR } = options;

  if (lineRuns.length === 0) return { ok: false, reason: "empty-line" };
  if (!lineRuns.every(isOcrInvisibleRun)) return { ok: false, reason: "not-invisible" };
  if (pageRotation !== 0) return { ok: false, reason: "rotated-page" };
  if (lineRuns.some((r) => r.transform.rotation !== 0)) {
    return { ok: false, reason: "rotated-run" };
  }
  if (!lineRuns.every(hasValidIndex)) return { ok: false, reason: "missing-index" };
  if (newText.trim().length === 0) return { ok: false, reason: "empty-text" };
  if (!isLatinText(newText)) return { ok: false, reason: "non-latin-text" };

  const union = unionBounds(lineRuns);
  const pad = Math.min(union.height * PAD_HEIGHT_RATIO, PAD_MAX_PT);
  const maskBounds: Bounds = {
    x: union.x - pad,
    y: union.y - pad,
    width: union.width + pad * 2,
    height: union.height + pad * 2,
  };

  const fontSize = union.height / EM_RATIO;
  // Lift the box top so the em-box ascent (fontSize·ASCENT_RATIO above the
  // baseline, baseline one fontSize below the box top) lands on the union top.
  const textBounds: Bounds = {
    x: union.x,
    y: union.y - fontSize * (1 - ASCENT_RATIO),
    width: union.width,
    height: fontSize,
  };

  const textColor = options.textColor ?? lineRuns[0]!.style.color ?? DEFAULT_TEXT_COLOR;
  const seedId = lineRuns[0]!.elementId;

  // Deletes in DESCENDING index order: a remove only invalidates higher indexes,
  // so a sequential applier never disturbs a not-yet-removed lower index (the
  // engine's own in-place pass enforces the same rule).
  const deletes = [...lineRuns].sort((a, b) => b.index! - a.index!);
  const deletedIndexes = deletes.map((r) => r.index!);
  const deleteOps: ElementOperation[] = deletes.map((run) => ({
    action: "delete",
    pageNumber,
    element: {
      type: "text",
      elementId: run.elementId,
      bounds: run.bounds,
      index: run.index,
    },
  }));

  const maskElement: ShapeElement = {
    elementId: `ocr-mask-${seedId}`,
    type: "shape",
    shapeType: "rectangle",
    bounds: maskBounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    geometry: { points: [], pathData: null, cornerRadius: 0 },
    style: {
      fillColor: maskColor,
      fillOpacity: 1,
      strokeColor: null,
      strokeWidth: 0,
      strokeOpacity: 0,
      strokeDashArray: [],
    },
  };

  const textElement: TextElement = {
    elementId: `ocr-text-${seedId}`,
    type: "text",
    bounds: textBounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    content: newText,
    style: {
      fontFamily: OCR_LINE_FONT_FAMILY,
      fontSize,
      fontWeight: "normal",
      fontStyle: "normal",
      color: textColor,
      opacity: 1,
      textAlign: "left",
      lineHeight: 1.2,
      letterSpacing: 0,
      writingMode: "horizontal-tb",
      underline: false,
      strikethrough: false,
      backgroundColor: null,
      verticalAlign: "baseline",
      originalFont: null,
      renderingMode: 0,
    },
    ocrConfidence: null,
    linkUrl: null,
    linkPage: null,
  };

  return {
    ok: true,
    operations: [
      ...deleteOps,
      { action: "add", pageNumber, element: maskElement },
      { action: "add", pageNumber, element: textElement },
    ],
    maskBounds,
    textBounds,
    fontSize,
    deletedIndexes,
  };
}
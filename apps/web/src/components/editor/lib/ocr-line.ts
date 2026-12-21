/**
 * ocr-line.ts
 *
 * Pure foundations for editing ONE invisible OCR line on a scanned page.
 *
 * A searchable OCR PDF carries its recognized text as INVISIBLE runs (PDF text
 * rendering mode 3, ISO 32000-1 §9.3.6) laid over the scan pixels. Editing a
 * single line means: remove that line's invisible runs, restore the scanned
 * background with a bounded raster patch, and lay a REAL VISIBLE replacement run
 * on top — without touching any other line or any pixel outside the patch.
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
 *                                   add restored raster patch → add visible text.
 *
 * No binary API change, no engine import, no DOM — only types. The deletes carry
 * the engine run `index` so `applyOperations` fires the lossless in-place
 * `removeElement`, plus the Tr3 `style.renderingMode` metadata its fail-closed
 * guard keys on (never a redaction, which would destroy scan pixels). The patch
 * is added BEFORE the text so the paint order is [scan] → [patch] → [text].
 *
 * Scope of this tranche: arbitrary run rotation in degrees (including mixed
 * small OCR deskew angles) and single-line Latin replacement text. A rotated page `/Rotate`
 * is still refused because its binary coordinate transform is separate. The
 * visible run defaults to the bundled Liberation Sans Regular face; the editing
 * toolbar can select any bundled family, weight and italic style. Its size fits the
 * line's em-box to the oriented union height via the real hhea metrics (ascent
 * 1854, descent 434, unitsPerEm 2048).
 */

import type { Bounds, Element, TextElement } from "@giga-pdf/types";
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

/** Default ink when the caller supplies none. */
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
 * Candidates are the page's non-empty Tr3 runs; the line band is measured on
 * the normal of the seed's angle (centreY for horizontal text), with tolerance
 * ±0.6·medianH (medianH over the candidates' heights — robust to a stray tall
 * run, mirroring the OCR word→line grouping). The returned runs are sorted along
 * the line axis. Returns `[]` when the seed is not itself an invisible run.
 */
export function collectOcrLineRuns(
  elements: readonly Element[],
  seed: TextElement
): TextElement[] {
  if (!isOcrInvisibleRun(seed)) return [];
  const candidates = elements.filter(isOcrInvisibleRun);
  const medianH = median(candidates.map((r) => r.bounds.height));
  const tolerance = medianH * 0.6;
  const angle = (seed.transform.rotation * Math.PI) / 180;
  const axisX = Math.cos(angle);
  const axisY = Math.sin(angle);
  const normalX = -axisY;
  const normalY = axisX;
  const seedCentreX = seed.bounds.x + seed.bounds.width / 2;
  const seedCentreY = centreY(seed.bounds);
  const seedNormal = seedCentreX * normalX + seedCentreY * normalY;
  return candidates
    .filter((r) => {
      const centreX = r.bounds.x + r.bounds.width / 2;
      const normal = centreX * normalX + centreY(r.bounds) * normalY;
      return Math.abs(normal - seedNormal) <= tolerance;
    })
    .sort((a, b) => {
      const aAxis =
        (a.bounds.x + a.bounds.width / 2) * axisX + centreY(a.bounds) * axisY;
      const bAxis =
        (b.bounds.x + b.bounds.width / 2) * axisX + centreY(b.bounds) * axisY;
      return aAxis - bAxis;
    });
}

/** Why {@link buildOcrLineCommit} refused to build a commit (honest, never silent). */
export type OcrLineCommitRejection =
  | "empty-line"
  | "not-invisible"
  | "rotated-page"
  | "missing-index"
  | "empty-text"
  | "multiline-text"
  | "non-latin-text";

export type OcrLineTextStyle = Partial<
  Pick<TextElement["style"], "fontFamily" | "fontWeight" | "fontStyle">
>;

export interface OcrLineCommitOptions {
  /** 1-based page the line lives on. */
  pageNumber: number;
  /** The page's `/Rotate` flag. This tranche accepts 0 (or absent) only. */
  pageRotation?: number;
  /** Preview mask fill. The binary bake reconstructs the actual scanned background. */
  maskColor?: string;
  /** Replacement ink colour (hex). Defaults to the seed run's colour, else black. */
  textColor?: string;
  /** Measured visible replacement width in points; expands the mask when longer. */
  textWidth?: number;
  /** Angle of the run actually clicked; defaults to the leftmost run. */
  rotation?: number;
  /** Visible replacement typography, shared by the preview and the PDF bake. */
  textStyle?: OcrLineTextStyle;
  /**
   * Extension SUPPLÉMENTAIRE du masque (points, web space), mesurée sur le
   * raster : sur un vrai scan, l'encre déborde des boîtes OCR (graisses,
   * ascendantes, bruit de papier) et le patch moteur ne remplit que le
   * quadrilatère demandé — sans cette extension, les glyphes d'origine
   * restent visibles autour du nouveau texte (effet « duplication »).
   * La géométrie du TEXTE de remplacement n'est jamais touchée.
   */
  maskPad?: { left?: number; top?: number; right?: number; bottom?: number };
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
      /** Line angle in degrees, preserved by the visible replacement. */
      rotation: number;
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

function engineColor(color: string): string {
  const match = color.trim().match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i,
  );
  if (!match) return color;
  const channels = match.slice(1, 4).map((channel) =>
    Math.max(0, Math.min(255, Number(channel))),
  );
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function estimateOcrInkColor(
  samples: readonly (readonly [number, number, number])[],
): string | null {
  if (samples.length === 0) return null;
  const luminance = ([r, g, b]: readonly [number, number, number]) =>
    0.299 * r + 0.587 * g + 0.114 * b;
  const ordered = [...samples].sort((a, b) => luminance(a) - luminance(b));
  const count = Math.max(1, Math.floor(ordered.length * 0.2));
  const darkest = ordered.slice(0, count);
  const average = [0, 1, 2].map((channel) =>
    Math.round(
      darkest.reduce((sum, sample) => sum + sample[channel]!, 0) / count,
    ),
  ) as [number, number, number];
  const background = luminance(ordered[Math.floor(ordered.length / 2)]!);
  if (background - luminance(average) < 30) return null;
  return `#${average
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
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
export function unionBounds(runs: readonly TextElement[]): Bounds {
  const x = Math.min(...runs.map((r) => r.bounds.x));
  const y = Math.min(...runs.map((r) => r.bounds.y));
  const right = Math.max(...runs.map((r) => r.bounds.x + r.bounds.width));
  const bottom = Math.max(...runs.map((r) => r.bounds.y + r.bounds.height));
  return { x, y, width: right - x, height: bottom - y };
}

interface OrientedLineGeometry {
  maskBounds: Bounds;
  textBounds: Bounds;
  fontSize: number;
  pathData: string;
}

function orientedLineGeometry(
  runs: readonly TextElement[],
  rotation: number,
  textWidth = 0,
  extraAlong = 0,
  extraAcross = 0,
): OrientedLineGeometry {
  const angle = (rotation * Math.PI) / 180;
  const axis = { x: Math.cos(angle), y: Math.sin(angle) };
  const normal = { x: -axis.y, y: axis.x };
  const pointAt = (u: number, n: number) => ({
    x: axis.x * u + normal.x * n,
    y: axis.y * u + normal.y * n,
  });

  let minU = Infinity;
  let maxU = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  for (const run of runs) {
    const runAngle = (run.transform.rotation * Math.PI) / 180;
    const runAxis = { x: Math.cos(runAngle), y: Math.sin(runAngle) };
    const runNormal = { x: -runAxis.y, y: runAxis.x };
    const centre = {
      x: run.bounds.x + run.bounds.width / 2,
      y: centreY(run.bounds),
    };
    for (const along of [-1, 1]) {
      for (const across of [-1, 1]) {
        const corner = {
          x:
            centre.x +
            along * runAxis.x * run.bounds.width / 2 +
            across * runNormal.x * run.bounds.height / 2,
          y:
            centre.y +
            along * runAxis.y * run.bounds.width / 2 +
            across * runNormal.y * run.bounds.height / 2,
        };
        const u = corner.x * axis.x + corner.y * axis.y;
        const n = corner.x * normal.x + corner.y * normal.y;
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
        minN = Math.min(minN, n);
        maxN = Math.max(maxN, n);
      }
    }
  }

  if (textWidth > maxU - minU) maxU = minU + textWidth;

  // Le TEXTE de remplacement se place sur les extents MESURÉS (jamais étendus).
  const lineHeight = maxN - minN;
  const fontSize = lineHeight / EM_RATIO;
  const baseline = pointAt(minU, minN + fontSize * ASCENT_RATIO);
  const textBounds = {
    x: baseline.x,
    y: baseline.y - fontSize,
    width: maxU - minU,
    height: fontSize,
  };

  // Le MASQUE, lui, couvre en plus l'encre qui déborde des boîtes OCR.
  const pad = Math.min(lineHeight * PAD_HEIGHT_RATIO, PAD_MAX_PT);
  const maskCorners = [
    pointAt(minU - pad - extraAlong, minN - pad - extraAcross),
    pointAt(maxU + pad + extraAlong, minN - pad - extraAcross),
    pointAt(maxU + pad + extraAlong, maxN + pad + extraAcross),
    pointAt(minU - pad - extraAlong, maxN + pad + extraAcross),
  ];
  const left = Math.min(...maskCorners.map((point) => point.x));
  const top = Math.min(...maskCorners.map((point) => point.y));
  const right = Math.max(...maskCorners.map((point) => point.x));
  const bottom = Math.max(...maskCorners.map((point) => point.y));
  const maskBounds = { x: left, y: top, width: right - left, height: bottom - top };
  const rounded = (value: number) => Number(value.toFixed(6));
  const pathData = maskCorners
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"} ${rounded(point.x - left)} ${rounded(point.y - top)}`,
    )
    .join(" ") + " Z";

  return { maskBounds, textBounds, fontSize, pathData };
}

const IDENTITY_TRANSFORM = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

/**
 * Build the ordered operations that commit an edit of ONE invisible OCR line.
 *
 * Geometry (web space, Y-down, points): at 0° the mask is the padded union bbox.
 * At any other angle, run corners are projected onto the line's axis/normal, the
 * mask is an oriented polygon, and the replacement baseline follows the same
 * angle. The visible run's font size fits the full ascent+descent em-box to the
 * union HEIGHT (`height / EM_RATIO`), keeping descenders INSIDE the mask.
 *
 * Refuses (honestly, `{ ok:false, reason }`) an empty/non-invisible line, a rotated
 * page, a run without a valid engine index, empty/multi-line replacement text, or
 * non-Latin replacement text. Never produces a partial or tofu commit.
 */
export function buildOcrLineCommit(
  lineRuns: readonly TextElement[],
  newText: string,
  options: OcrLineCommitOptions
): OcrLineCommitResult {
  const { pageNumber, pageRotation = 0 } = options;

  if (lineRuns.length === 0) return { ok: false, reason: "empty-line" };
  if (!lineRuns.every(isOcrInvisibleRun)) return { ok: false, reason: "not-invisible" };
  if (pageRotation !== 0) return { ok: false, reason: "rotated-page" };
  if (!lineRuns.every(hasValidIndex)) return { ok: false, reason: "missing-index" };
  if (newText.trim().length === 0) return { ok: false, reason: "empty-text" };
  // A multi-line paste would overflow the single-line mask — refuse it with
  // a DEDICATED reason (LF, CR, U+2028/U+2029) so the UI can explain the
  // single-line constraint precisely instead of blaming the script.
  if (/[\n\r\u2028\u2029]/.test(newText)) return { ok: false, reason: "multiline-text" };
  if (!isLatinText(newText)) return { ok: false, reason: "non-latin-text" };

  const rotation = options.rotation ?? lineRuns[0]!.transform.rotation;
  let maskBounds: Bounds;
  let textBounds: Bounds;
  let fontSize: number;
  let pathData: string | null = null;
  if (rotation === 0) {
    const union = unionBounds(lineRuns);
    const replacementWidth = Math.max(union.width, options.textWidth ?? 0);
    const pad = Math.min(union.height * PAD_HEIGHT_RATIO, PAD_MAX_PT);
    const extra = {
      left: options.maskPad?.left ?? 0,
      top: options.maskPad?.top ?? 0,
      right: options.maskPad?.right ?? 0,
      bottom: options.maskPad?.bottom ?? 0,
    };
    maskBounds = {
      x: union.x - pad - extra.left,
      y: union.y - pad - extra.top,
      width: replacementWidth + pad * 2 + extra.left + extra.right,
      height: union.height + pad * 2 + extra.top + extra.bottom,
    };
    fontSize = union.height / EM_RATIO;
    textBounds = {
      x: union.x,
      y: union.y - fontSize * (1 - ASCENT_RATIO),
      width: replacementWidth,
      height: fontSize,
    };
  } else {
    const oriented = orientedLineGeometry(
      lineRuns,
      rotation,
      options.textWidth ?? 0,
      Math.max(options.maskPad?.left ?? 0, options.maskPad?.right ?? 0),
      Math.max(options.maskPad?.top ?? 0, options.maskPad?.bottom ?? 0),
    );
    maskBounds = oriented.maskBounds;
    textBounds = oriented.textBounds;
    fontSize = oriented.fontSize;
    pathData = oriented.pathData;
  }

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
      // Tr3 metadata travels WITH the delete: apply-operations' fail-closed
      // guard keys on it, so even a stale index can never fall back to a
      // destructive redaction of the scan pixels.
      style: { renderingMode: OCR_INVISIBLE_RENDERING_MODE },
    },
  }));

  const patchElement = {
    elementId: `ocr-mask-${seedId}`,
    type: "raster_patch",
    bounds: maskBounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    geometry: { pathData },
    scale: 2,
  };

  const textElement: TextElement = {
    elementId: `ocr-text-${seedId}`,
    type: "text",
    bounds: textBounds,
    transform: { ...IDENTITY_TRANSFORM, rotation },
    layerId: null,
    locked: false,
    visible: true,
    content: newText,
    style: {
      fontFamily: options.textStyle?.fontFamily ?? OCR_LINE_FONT_FAMILY,
      fontSize,
      fontWeight: options.textStyle?.fontWeight ?? "normal",
      fontStyle: options.textStyle?.fontStyle ?? "normal",
      color: engineColor(textColor),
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
      { action: "add", pageNumber, element: patchElement },
      { action: "add", pageNumber, element: textElement },
    ],
    maskBounds,
    textBounds,
    fontSize,
    deletedIndexes,
    rotation,
  };
}
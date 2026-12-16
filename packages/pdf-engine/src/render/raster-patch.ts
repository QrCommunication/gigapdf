/**
 * Raster patch — re-synthesise a page region from the pixels around it.
 *
 * An `add` of a `raster_patch` element renders the page WITHOUT its text, copies
 * the crop covering `bounds`, repaints ONE quad of that crop with a Coons surface
 * built from the four edge profiles read just OUTSIDE the quad, and places the
 * result back over the same rectangle. A form rule or gradient crossing the quad
 * therefore continues through it instead of being blanked by an opaque mask.
 *
 * Geometry: `bounds` (web space, Y-down) is aligned to the device grid of the
 * page raster at `scale` (`px0 = floor(x·scale)` … `px1 = ceil((x+w)·scale)`),
 * and the patch is placed on exactly that aligned rectangle, so one patch pixel
 * covers one device pixel when the page is rendered again at the same scale.
 * `geometry.pathData` (bounds-local points, `M`/`L` only) restricts the fill to
 * a parallelogram inside the rectangle; every other pixel of the rectangle keeps
 * the original page pixels. A second full-page render preserves visible text: after
 * synthesis, every pixel that differs between the full and no-text renders is
 * restored from the full render. Divergence covering over 90% of the quad is
 * rejected instead of silently reducing the patch to an unedited page copy.
 *
 * Every precondition is guarded and fails closed — a page that is not rotation 0
 * with a `/MediaBox` origin at 0, non-finite bounds, an oversized raster or
 * patch, an unusable `pathData` or an engine refusal throws. Nothing is skipped
 * or degraded silently.
 */

import type { PDFDocumentHandle } from "../engine/document-handle";
import { markDirty } from "../engine/document-handle";
import type { Bounds } from "@giga-pdf/types";
import { getEngine } from "../wasm";
import { webToPdf } from "../utils/coordinates";
import { PDFPageOutOfRangeError } from "../errors";

/** The quad to fill, expressed in `bounds`-local web points. */
export interface RasterPatchGeometry {
  /**
   * `M x y L x y L x y L x y` (optional trailing `Z`), corners in order
   * top-left → top-right → bottom-right → bottom-left, relative to `bounds`.
   * `null`/absent fills the whole aligned rectangle.
   */
  pathData?: string | null;
}

/** An `add` payload that re-synthesises a page region from its surroundings. */
export interface RasterPatchElement {
  type: "raster_patch";
  elementId?: string;
  /** Web-space rectangle (Y-down, points) the patch covers. */
  bounds: Bounds;
  geometry?: RasterPatchGeometry;
  /** Device pixels per point for the synthesis raster (default 2, max 4). */
  scale?: number;
}

/** Device pixels per point when the element does not specify one. */
const DEFAULT_SCALE = 2;
/** Hard ceiling on the synthesis scale. */
const MAX_SCALE = 4;
/** Hard ceiling on the combined full-page and no-text RGBA rasters (64 MiB). */
const MAX_RASTER_BYTES = 64 * 1024 * 1024;
/** Hard ceiling on the patch area (4 megapixels). */
const MAX_PATCH_PIXELS = 4_000_000;
/** Distance (device pixels) outside the quad at which the edge profiles are read. */
const PROFILE_OFFSET_PX = 2;
/** Tolerance (device pixels) on the parallelogram identity `c2 = c1 + c3 − c0`. */
const PARALLELOGRAM_TOLERANCE_PX = 0.05;
/** Tolerance (device pixels) on a quad corner lying inside the patch rectangle. */
const QUAD_INSIDE_TOLERANCE_PX = 1e-6;

interface Point {
  x: number;
  y: number;
}

/** A fillable quad in patch pixel space: `origin + u·uAxis + v·vAxis`, u,v ∈ [0,1]. */
interface Quad {
  origin: Point;
  uAxis: Point;
  vAxis: Point;
  /** `uAxis` normalised — the unit step along u (the outward direction of `R`). */
  uUnit: Point;
  /** `vAxis` normalised — the unit step along v (the outward direction of `B`). */
  vUnit: Point;
}

/** Parse an `M`/`L`-only four-point quad into its bounds-local corners. */
function parseQuadPath(pathData: string): Point[] {
  const tokens = pathData.trim().split(/[\s,]+/);
  const points: Point[] = [];
  let command: "M" | "L" | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "M" || token === "L") {
      if (token === "M" && points.length > 0) {
        throw new Error(
          "applyRasterPatch: pathData has more than one subpath (M after the first point)"
        );
      }
      command = token;
      continue;
    }
    if (token === "Z" || token === "z") {
      if (i !== tokens.length - 1) {
        throw new Error("applyRasterPatch: pathData closes (Z) before its last point");
      }
      break;
    }
    if (command === null) {
      throw new Error("applyRasterPatch: pathData must start with an M command");
    }
    const x = Number(token);
    const y = Number(tokens[i + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`applyRasterPatch: pathData has a non-finite coordinate near "${token}"`);
    }
    points.push({ x, y });
    i++;
  }

  if (points.length !== 4) {
    throw new Error(
      `applyRasterPatch: pathData must describe exactly 4 points (got ${points.length})`
    );
  }
  return points;
}

/** Build the quad frame from four corners ordered TL → TR → BR → BL. */
function quadFromCorners(c0: Point, c1: Point, c2: Point, c3: Point): Quad {
  const uAxis = { x: c1.x - c0.x, y: c1.y - c0.y };
  const vAxis = { x: c3.x - c0.x, y: c3.y - c0.y };
  const det = uAxis.x * vAxis.y - uAxis.y * vAxis.x;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) {
    throw new Error("applyRasterPatch: the quad is degenerate (zero area)");
  }
  // The Coons parametrisation below is affine, so the quad must be a
  // parallelogram; a trapezoid would be filled with a warped surface.
  const skew = Math.hypot(c2.x - (c1.x + c3.x - c0.x), c2.y - (c1.y + c3.y - c0.y));
  if (skew > PARALLELOGRAM_TOLERANCE_PX) {
    throw new Error(
      `applyRasterPatch: the quad is not a parallelogram (off by ${skew.toFixed(3)}px)`
    );
  }
  const uLength = Math.hypot(uAxis.x, uAxis.y);
  const vLength = Math.hypot(vAxis.x, vAxis.y);
  return {
    origin: c0,
    uAxis,
    vAxis,
    uUnit: { x: uAxis.x / uLength, y: uAxis.y / uLength },
    vUnit: { x: vAxis.x / vLength, y: vAxis.y / vLength },
  };
}

/**
 * Resolve the fill quad in patch pixel space: the whole aligned rectangle when
 * there is no `pathData`, else the bounds-local parallelogram it describes.
 */
function resolveQuad(
  pathData: string | null,
  bounds: Bounds,
  scale: number,
  px0: number,
  py0: number,
  patchW: number,
  patchH: number
): Quad {
  if (pathData === null) {
    return quadFromCorners(
      { x: 0, y: 0 },
      { x: patchW, y: 0 },
      { x: patchW, y: patchH },
      { x: 0, y: patchH }
    );
  }
  if (typeof pathData !== "string") {
    throw new Error("applyRasterPatch: geometry.pathData must be a string or null");
  }

  const corners = parseQuadPath(pathData).map((point) => ({
    x: (bounds.x + point.x) * scale - px0,
    y: (bounds.y + point.y) * scale - py0,
  }));
  for (const corner of corners) {
    const outside =
      corner.x < -QUAD_INSIDE_TOLERANCE_PX ||
      corner.y < -QUAD_INSIDE_TOLERANCE_PX ||
      corner.x > patchW + QUAD_INSIDE_TOLERANCE_PX ||
      corner.y > patchH + QUAD_INSIDE_TOLERANCE_PX;
    if (outside) {
      throw new Error("applyRasterPatch: a quad corner falls outside the patch rectangle");
    }
  }
  return quadFromCorners(corners[0]!, corners[1]!, corners[2]!, corners[3]!);
}

/**
 * Bilinear RGB sample of the page raster at a fractional pixel position
 * (pixel centres at half-integers). Positions outside the raster read the
 * nearest edge pixel; the weights stay a convex combination either way.
 */
function sampleBilinear(
  rgba: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  out: Float64Array
): void {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const x0 = Math.min(Math.max(ix, 0), width - 1);
  const y0 = Math.min(Math.max(iy, 0), height - 1);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  for (let channel = 0; channel < 3; channel++) {
    out[channel] =
      w00 * rgba[i00 + channel]! +
      w10 * rgba[i10 + channel]! +
      w01 * rgba[i01 + channel]! +
      w11 * rgba[i11 + channel]!;
  }
}

/**
 * Paint the quad's pixels with the Coons surface of the four edge profiles.
 *
 * For a pixel at (u,v) the colour is
 * `(1−v)·top(u) + v·bottom(u) + (1−u)·left(v) + u·right(v) − bilinear corners`,
 * where each profile is read `PROFILE_OFFSET_PX` outside its edge and the four
 * corners diagonally outside. Every channel is clamped to the envelope of its
 * contributors, so the blend can never overshoot the colours it was built from.
 */
function fillQuad(
  page: Uint8Array,
  pageW: number,
  pageH: number,
  patch: Uint8Array,
  patchW: number,
  patchH: number,
  offsetX: number,
  offsetY: number,
  quad: Quad
): void {
  const { origin, uAxis, vAxis, uUnit, vUnit } = quad;
  const det = uAxis.x * vAxis.y - uAxis.y * vAxis.x;

  const sampleAt = (
    u: number,
    v: number,
    alongU: number,
    alongV: number,
    out: Float64Array
  ): void => {
    sampleBilinear(
      page,
      pageW,
      pageH,
      offsetX + origin.x + uAxis.x * u + vAxis.x * v + uUnit.x * alongU + vUnit.x * alongV,
      offsetY + origin.y + uAxis.y * u + vAxis.y * v + uUnit.y * alongU + vUnit.y * alongV,
      out
    );
  };

  const c00 = new Float64Array(3);
  const c10 = new Float64Array(3);
  const c01 = new Float64Array(3);
  const c11 = new Float64Array(3);
  sampleAt(0, 0, -PROFILE_OFFSET_PX, -PROFILE_OFFSET_PX, c00);
  sampleAt(1, 0, PROFILE_OFFSET_PX, -PROFILE_OFFSET_PX, c10);
  sampleAt(0, 1, -PROFILE_OFFSET_PX, PROFILE_OFFSET_PX, c01);
  sampleAt(1, 1, PROFILE_OFFSET_PX, PROFILE_OFFSET_PX, c11);

  const top = new Float64Array(3);
  const bottom = new Float64Array(3);
  const left = new Float64Array(3);
  const right = new Float64Array(3);

  for (let y = 0; y < patchH; y++) {
    for (let x = 0; x < patchW; x++) {
      // Pixel centre relative to the quad origin, inverted into (u,v).
      const cx = x + 0.5 - origin.x;
      const cy = y + 0.5 - origin.y;
      const u = (cx * vAxis.y - cy * vAxis.x) / det;
      const v = (uAxis.x * cy - uAxis.y * cx) / det;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;

      sampleAt(u, 0, 0, -PROFILE_OFFSET_PX, top);
      sampleAt(u, 1, 0, PROFILE_OFFSET_PX, bottom);
      sampleAt(0, v, -PROFILE_OFFSET_PX, 0, left);
      sampleAt(1, v, PROFILE_OFFSET_PX, 0, right);

      const out = (y * patchW + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const t = top[channel]!;
        const b = bottom[channel]!;
        const l = left[channel]!;
        const r = right[channel]!;
        const k00 = c00[channel]!;
        const k10 = c10[channel]!;
        const k01 = c01[channel]!;
        const k11 = c11[channel]!;
        const blended =
          (1 - v) * t +
          v * b +
          (1 - u) * l +
          u * r -
          ((1 - u) * (1 - v) * k00 + u * (1 - v) * k10 + (1 - u) * v * k01 + u * v * k11);
        const low = Math.min(t, b, l, r, k00, k10, k01, k11);
        const high = Math.max(t, b, l, r, k00, k10, k01, k11);
        patch[out + channel] = Math.round(
          Math.min(Math.max(Math.min(Math.max(blended, low), high), 0), 255)
        );
      }
      patch[out + 3] = 255;
    }
  }
}

/** Median RGB of a straight half-profile, rejecting isolated glyph pixels. */
function profileMedian(
  page: Uint8Array,
  pageW: number,
  horizontal: boolean,
  fixed: number,
  start: number,
  end: number,
  offsetX: number,
  offsetY: number,
): [number, number, number] {
  const channels: [number[], number[], number[]] = [[], [], []];
  for (let i = start; i < end; i++) {
    const x = horizontal ? offsetX + i : fixed;
    const y = horizontal ? fixed : offsetY + i;
    const index = (y * pageW + x) * 4;
    for (let channel = 0; channel < 3; channel++) channels[channel]!.push(page[index + channel]!);
  }
  return channels.map((values) => {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 255;
  }) as [number, number, number];
}

/** Bilinear interpolation of four robust half-profile background colours. */
function fillDirectionalProfiles(
  page: Uint8Array,
  pageW: number,
  pageH: number,
  patch: Uint8Array,
  patchW: number,
  patchH: number,
  offsetX: number,
  offsetY: number,
): void {
  const horizontal = patchW >= patchH;
  const length = horizontal ? patchW : patchH;
  const middle = Math.floor(length / 2);
  const firstEnd = Math.max(1, middle);
  const secondStart = Math.min(middle, length - 1);
  const first = horizontal ? offsetY - PROFILE_OFFSET_PX : offsetX - PROFILE_OFFSET_PX;
  const second = horizontal
    ? offsetY + patchH + PROFILE_OFFSET_PX
    : offsetX + patchW + PROFILE_OFFSET_PX;
  const fixedA = Math.min(Math.max(first, 0), (horizontal ? pageH : pageW) - 1);
  const fixedB = Math.min(Math.max(second, 0), (horizontal ? pageH : pageW) - 1);
  const sample = (fixed: number, start: number, end: number) =>
    profileMedian(page, pageW, horizontal, fixed, start, end, offsetX, offsetY);
  const a0 = sample(fixedA, 0, firstEnd);
  const a1 = sample(fixedA, secondStart, length);
  const b0 = sample(fixedB, 0, firstEnd);
  const b1 = sample(fixedB, secondStart, length);

  for (let y = 0; y < patchH; y++) {
    for (let x = 0; x < patchW; x++) {
      const u = (x + 0.5) / patchW;
      const v = (y + 0.5) / patchH;
      const along = horizontal ? v : u;
      const across = horizontal ? u : v;
      const out = (y * patchW + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const start = (1 - across) * a0[channel]! + across * a1[channel]!;
        const end = (1 - across) * b0[channel]! + across * b1[channel]!;
        patch[out + channel] = Math.round((1 - along) * start + along * end);
      }
      patch[out + 3] = 255;
    }
  }
}

/** Restore rule-colour pixels confirmed by both outside profiles. */
function preserveFlatRules(
  original: Uint8Array,
  patch: Uint8Array,
  page: Uint8Array,
  pageW: number,
  pageH: number,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
): void {
  const horizontal = width >= height;
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const distance = (a: Uint8Array, ai: number, b: Uint8Array, bi: number): number =>
    Math.abs(a[ai]! - b[bi]!) +
    Math.abs(a[ai + 1]! - b[bi + 1]!) +
    Math.abs(a[ai + 2]! - b[bi + 2]!);
  const clamp = (value: number, maximum: number) => Math.min(Math.max(value, 0), maximum);
  for (let outerIndex = 0; outerIndex < outer; outerIndex++) {
    let reference: number;
    let opposite: number;
    let background: number;
    let at: (innerIndex: number) => number;
    if (horizontal) {
      const y = offsetY + outerIndex;
      const left = clamp(offsetX - PROFILE_OFFSET_PX, pageW - 1);
      const right = clamp(offsetX + width + PROFILE_OFFSET_PX, pageW - 1);
      reference = (y * pageW + left) * 4;
      opposite = (y * pageW + right) * 4;
      background = (outerIndex * width + Math.floor(width / 2)) * 4;
      at = (innerIndex) => (outerIndex * width + innerIndex) * 4;
    } else {
      const x = offsetX + outerIndex;
      const top = clamp(offsetY - PROFILE_OFFSET_PX, pageH - 1);
      const bottom = clamp(offsetY + height + PROFILE_OFFSET_PX, pageH - 1);
      reference = (top * pageW + x) * 4;
      opposite = (bottom * pageW + x) * 4;
      background = (Math.floor(height / 2) * width + outerIndex) * 4;
      at = (innerIndex) => (innerIndex * width + outerIndex) * 4;
    }
    if (distance(page, reference, page, opposite) > 45) continue;
    if (distance(page, reference, patch, background) <= 45) continue;
    for (let innerIndex = 0; innerIndex < inner; innerIndex++) {
      const index = at(innerIndex);
      if (distance(page, reference, original, index) > 45) continue;
      patch[index] = original[index]!;
      patch[index + 1] = original[index + 1]!;
      patch[index + 2] = original[index + 2]!;
      patch[index + 3] = original[index + 3]!;
    }
  }
}

/**
 * Reconstruct one axis-aligned device-pixel rectangle from four robust median
 * half-profile colours, then restore only pixels matching long uniform rule colours. The source raster is shared by every patch on the
 * page; only small crops are allocated. Used by editable OCR, where source text
 * exists only as scanned pixels and there is no separate visible-text raster.
 */
export function synthesizeAxisAlignedRasterPatch(
  page: Uint8Array,
  pageW: number,
  pageH: number,
  offsetX: number,
  offsetY: number,
  patchW: number,
  patchH: number,
): Uint8Array {
  if (
    !Number.isInteger(pageW) || !Number.isInteger(pageH) ||
    !Number.isInteger(offsetX) || !Number.isInteger(offsetY) ||
    !Number.isInteger(patchW) || !Number.isInteger(patchH) ||
    pageW <= 0 || pageH <= 0 || patchW <= 0 || patchH <= 0 ||
    page.length !== pageW * pageH * 4
  ) {
    throw new Error("synthesizeAxisAlignedRasterPatch: invalid raster or patch dimensions");
  }
  if (offsetX < 0 || offsetY < 0 || offsetX + patchW > pageW || offsetY + patchH > pageH) {
    throw new Error("synthesizeAxisAlignedRasterPatch: patch leaves the source raster");
  }
  if (patchW * patchH > MAX_PATCH_PIXELS) {
    throw new Error("synthesizeAxisAlignedRasterPatch: patch exceeds the 4-megapixel cap");
  }
  const patch = new Uint8Array(patchW * patchH * 4);
  for (let y = 0; y < patchH; y++) {
    const source = ((offsetY + y) * pageW + offsetX) * 4;
    patch.set(page.subarray(source, source + patchW * 4), y * patchW * 4);
  }
  const original = patch.slice();
  fillDirectionalProfiles(page, pageW, pageH, patch, patchW, patchH, offsetX, offsetY);
  preserveFlatRules(original, patch, page, pageW, pageH, offsetX, offsetY, patchW, patchH);
  return patch;
}

/**
 * Synthesise `element.bounds`' quad from the page pixels around it and place the
 * resulting raster back over the same pixel-aligned rectangle.
 *
 * Fails closed: an out-of-range page, a page that is not rotation 0 or whose
 * `/MediaBox` origin is not 0, non-finite bounds, a scale above {@link MAX_SCALE},
 * a raster above {@link MAX_RASTER_BYTES}, a patch above {@link MAX_PATCH_PIXELS},
 * a rectangle leaving the page raster, an unusable `pathData` or an engine
 * refusal all throw — no partial or silent fallback.
 */
export async function applyRasterPatch(
  handle: PDFDocumentHandle,
  pageNumber: number,
  element: RasterPatchElement
): Promise<void> {
  const doc = handle._doc;
  const pageCount = handle.pageCount;
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) {
    throw new PDFPageOutOfRangeError(pageNumber, pageCount);
  }

  const info = doc.pageInfo(pageNumber);
  if (info.rotation !== 0) {
    throw new Error(
      `applyRasterPatch: page ${pageNumber} is rotated (/Rotate=${info.rotation}); only rotation 0 is supported`
    );
  }
  if (info.mediaBox[0] !== 0 || info.mediaBox[1] !== 0) {
    throw new Error(
      `applyRasterPatch: page ${pageNumber} has a non-zero /MediaBox origin (${info.mediaBox[0]}, ${info.mediaBox[1]})`
    );
  }

  const scale = element.scale ?? DEFAULT_SCALE;
  if (!Number.isFinite(scale) || scale <= 0 || scale > MAX_SCALE) {
    throw new Error(
      `applyRasterPatch: scale must be a finite number in (0, ${MAX_SCALE}] (got ${String(scale)})`
    );
  }

  const bounds = element.bounds;
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height)
  ) {
    throw new Error("applyRasterPatch: bounds must be finite on every axis");
  }

  const rasterW = Math.ceil(info.width * scale);
  const rasterH = Math.ceil(info.height * scale);
  if (rasterW * rasterH * 8 > MAX_RASTER_BYTES) {
    throw new Error(
      `applyRasterPatch: the two page rasters at scale ${scale} would exceed the ${MAX_RASTER_BYTES}-byte cap`
    );
  }

  // Align the bounds to the device grid so the placed patch covers whole pixels.
  const px0 = Math.floor(bounds.x * scale);
  const py0 = Math.floor(bounds.y * scale);
  const px1 = Math.ceil((bounds.x + bounds.width) * scale);
  const py1 = Math.ceil((bounds.y + bounds.height) * scale);
  const patchW = px1 - px0;
  const patchH = py1 - py0;
  if (patchW < 1 || patchH < 1) {
    throw new Error("applyRasterPatch: bounds cover no device pixel at this scale");
  }
  if (patchW * patchH > MAX_PATCH_PIXELS) {
    throw new Error(
      `applyRasterPatch: the patch would be ${patchW}x${patchH} (above the ${MAX_PATCH_PIXELS}-pixel cap)`
    );
  }
  if (px0 < 0 || py0 < 0 || px1 > rasterW || py1 > rasterH) {
    throw new Error(
      `applyRasterPatch: bounds fall outside page ${pageNumber} (aligned ${px0},${py0}–${px1},${py1} vs raster ${rasterW}x${rasterH})`
    );
  }

  const quad = resolveQuad(
    element.geometry?.pathData ?? null,
    bounds,
    scale,
    px0,
    py0,
    patchW,
    patchH
  );

  const engine = await getEngine();
  const raster = doc.renderPageNoTextRgba(pageNumber, scale);
  const full = engine.decodePng(doc.renderPage(pageNumber, scale));
  if (
    raster.width !== rasterW ||
    raster.height !== rasterH ||
    raster.rgba.length !== rasterW * rasterH * 4
  ) {
    throw new Error(
      `applyRasterPatch: the engine returned a ${raster.width}x${raster.height} no-text raster (${raster.rgba.length} bytes), expected ${rasterW}x${rasterH}`
    );
  }
  if (
    !full ||
    full.width !== rasterW ||
    full.height !== rasterH ||
    full.rgba.length !== rasterW * rasterH * 4
  ) {
    throw new Error("applyRasterPatch: the engine returned an invalid full-page raster");
  }

  const patch = new Uint8Array(patchW * patchH * 4);
  for (let y = 0; y < patchH; y++) {
    const source = ((py0 + y) * rasterW + px0) * 4;
    patch.set(full.rgba.subarray(source, source + patchW * 4), y * patchW * 4);
  }
  fillQuad(raster.rgba, rasterW, rasterH, patch, patchW, patchH, px0, py0, quad);

  let quadPixels = 0;
  let visibleTextPixels = 0;
  const det = quad.uAxis.x * quad.vAxis.y - quad.uAxis.y * quad.vAxis.x;
  for (let y = 0; y < patchH; y++) {
    for (let x = 0; x < patchW; x++) {
      const source = ((py0 + y) * rasterW + px0 + x) * 4;
      const target = (y * patchW + x) * 4;
      const cx = x + 0.5 - quad.origin.x;
      const cy = y + 0.5 - quad.origin.y;
      const u = (cx * quad.vAxis.y - cy * quad.vAxis.x) / det;
      const v = (quad.uAxis.x * cy - quad.uAxis.y * cx) / det;
      const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
      if (inside) quadPixels++;
      let visibleText = false;
      for (let channel = 0; channel < 4; channel++) {
        if (full.rgba[source + channel] !== raster.rgba[source + channel]) {
          visibleText = true;
          break;
        }
      }
      if (!visibleText) continue;
      if (inside) visibleTextPixels++;
      for (let channel = 0; channel < 4; channel++) {
        patch[target + channel] = full.rgba[source + channel]!;
      }
    }
  }
  if (quadPixels > 0 && visibleTextPixels > quadPixels * 0.9) {
    throw new Error(
      "applyRasterPatch: full and no-text rasters diverge on more than 90% of the quad"
    );
  }

  const png = engine.rgbaToPng(patch, patchW, patchH);
  if (png.length === 0) {
    throw new Error(`applyRasterPatch: the engine could not encode the ${patchW}x${patchH} patch`);
  }

  const rect = webToPdf(
    px0 / scale,
    py0 / scale,
    patchW / scale,
    patchH / scale,
    info.height,
    info.width,
    0
  );
  if (!doc.addImage(pageNumber, png, rect.x, rect.y, rect.width, rect.height, 1)) {
    throw new Error(
      `applyRasterPatch: the engine refused to place the patch on page ${pageNumber}`
    );
  }

  markDirty(doc);
}

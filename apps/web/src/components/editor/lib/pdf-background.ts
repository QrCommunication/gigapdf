/**
 * pdf-background.ts
 *
 * Shared construction of the PDF-background image that sits at index 0 of an
 * editor `fabric.Canvas`. Both the single-page {@link EditorCanvas} (`loadPage`)
 * and the continuous-view `PageCanvasHost` build this identical object, so the
 * Fabric-image setup lives here once rather than being duplicated.
 *
 * The page is rasterised at a HiDPI `renderScale` for crispness, then scaled
 * back down via `scaleX/scaleY = 1/renderScale` so the Fabric object keeps the
 * page's true PDF-point dimensions. It is non-selectable / non-evented: the
 * editable overlay rendered above it acts as the click hit-target.
 */

import type { Canvas as FabricCanvas, FabricObject } from "fabric";
import type * as FabricNamespace from "fabric";

type FabricModule = typeof FabricNamespace;

/** Marker stored in `obj.data` to identify (and preserve) the PDF background. */
export interface PdfBackgroundData {
  isPdfBackground: true;
}

/**
 * HiDPI render scale for the background bitmap. Capped at 2 to bound memory on
 * image-heavy documents (a single A4 page at scale 3 ≈ 33 MB RGBA; at scale 2
 * ≈ 14 MB — a 2.3× reduction). The `fabric.Canvas` is downscaled by the same
 * factor so geometry stays in points. For the active page the full-resolution
 * EditorCanvas renders its own background, so this cap only affects inactive
 * pages in the continuous view where pixel-perfect fidelity is not required.
 */
export function backgroundRenderScale(devicePixelRatio: number | undefined): number {
  return Math.min(devicePixelRatio || 2, 2);
}

/**
 * Shared geometry/behaviour for the PDF background object: origin top-left and
 * `scaleX/scaleY = 1/renderScale` so the Fabric object keeps the page's true
 * PDF-point dimensions; non-selectable / non-evented (the editable overlay is
 * the click hit-target). `data.isPdfBackground` marks it for preservation.
 */
function applyBackgroundSettings(
  bgImg: FabricObject,
  renderScale: number,
): void {
  bgImg.set({
    left: 0,
    top: 0,
    // Fabric defaults originX/Y to 'center'. Without forcing 'left'/'top' the
    // image is centred on (0, 0) and only its bottom-right quadrant lands inside
    // the canvas — the "PDF appears as fragments" bug.
    originX: "left",
    originY: "top",
    scaleX: 1 / renderScale,
    scaleY: 1 / renderScale,
    selectable: false,
    evented: false,
    hasControls: false,
    hasBorders: false,
  });
  (bgImg as FabricObject & { data?: PdfBackgroundData }).data = {
    isPdfBackground: true,
  };
}

/**
 * Build the background `FabricImage` from an already-rendered PNG data URL and
 * add it to `canvas` at index 0.
 *
 * The caller is responsible for producing `dataUrl` at `renderScale` (e.g. via
 * `PDFRenderer.renderPageToDataURL` or {@link PageRenderPool.renderBackground}),
 * and for ensuring the canvas is otherwise empty so the image lands at index 0.
 *
 * `isCurrent` (optional) is re-checked AFTER the async image decode, right
 * before the canvas mutation: a newer loadPage may have taken over the canvas
 * while `fromURL` was pending, and a stale background must not be added to it.
 *
 * @returns the created `FabricImage`, or `null` if image construction failed or
 *   `isCurrent` returned false (stale generation — nothing added).
 */
export async function addPdfBackground(
  canvas: FabricCanvas,
  fabric: FabricModule,
  dataUrl: string,
  renderScale: number,
  isCurrent?: () => boolean,
): Promise<FabricObject | null> {
  const bgImg = await fabric.FabricImage.fromURL(dataUrl);
  if (isCurrent && !isCurrent()) return null;
  applyBackgroundSettings(bgImg, renderScale);
  canvas.add(bgImg); // canvas is empty here → bgImg is at index 0
  return bgImg as unknown as FabricObject;
}

/**
 * Build the background `FabricImage` from raw non-premultiplied RGBA pixels and
 * add it to `canvas` at index 0 — the same render as {@link addPdfBackground}'s
 * PNG path (bit-identical pixels), but skipping the PNG encode → base64 →
 * browser decode round-trip. The RGBA is blitted onto an offscreen canvas via
 * `putImageData`, which `FabricImage` wraps directly.
 *
 * @returns the created `FabricImage`, or `null` if a 2D context is unavailable.
 */
export function addPdfBackgroundFromRgba(
  canvas: FabricCanvas,
  fabric: FabricModule,
  rgba: Uint8Array,
  width: number,
  height: number,
  renderScale: number,
): FabricObject | null {
  const off = document.createElement("canvas");
  off.width = width;
  off.height = height;
  const ctx = off.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  const bgImg = new fabric.FabricImage(off);
  applyBackgroundSettings(bgImg, renderScale);
  canvas.add(bgImg); // canvas is empty here → bgImg is at index 0
  return bgImg as unknown as FabricObject;
}

/**
 * Tests for the OCR raster-frame contract (D4).
 *
 * The OCR pipelines used to ASSUME `renderPage` rasterises a page POST-rotation
 * (`/Rotate` applied). The engine rasterises the UNROTATED `/MediaBox` frame, so
 * every recognized box was mapped with the wrong geometry and the invisible
 * layer landed beside the text it was supposed to cover.
 *
 * These tests pin the two pure helpers that make the frame explicit:
 *   - {@link detectOcrRasterFrame}       — which frame a raster was rendered in;
 *   - {@link rotateRasterToDisplayedFrame} — lossless rotation to the displayed frame.
 */
import { describe, it, expect } from 'vitest';
import {
  detectOcrRasterFrame,
  rotateRasterToDisplayedFrame,
  type OcrRaster,
} from '../../src/parse/ocr-searchable';

/** A `w`×`h` RGBA raster, every pixel opaque white except the listed markers. */
function rasterWithMarkers(
  width: number,
  height: number,
  markers: { x: number; y: number; rgba: [number, number, number, number] }[],
): OcrRaster {
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (const marker of markers) {
    const i = (marker.y * width + marker.x) * 4;
    rgba[i] = marker.rgba[0];
    rgba[i + 1] = marker.rgba[1];
    rgba[i + 2] = marker.rgba[2];
    rgba[i + 3] = marker.rgba[3];
  }
  return { width, height, rgba };
}

/** The RGBA of one pixel. */
function pixelAt(raster: OcrRaster, x: number, y: number): number[] {
  const i = (y * raster.width + x) * 4;
  return [
    raster.rgba[i]!,
    raster.rgba[i + 1]!,
    raster.rgba[i + 2]!,
    raster.rgba[i + 3]!,
  ];
}

describe('detectOcrRasterFrame', () => {
  // A4 portrait MediaBox with /Rotate 90 → displayed page is landscape.
  const page = { width: 595.28, height: 841.89, rotation: 90 };

  it('recognises the UNROTATED MediaBox frame (what renderPage returns)', () => {
    expect(detectOcrRasterFrame(page, { width: 1191, height: 1684 }, 2)).toBe('unrotated');
  });

  it('recognises the DISPLAYED frame (a post-rotation raster)', () => {
    expect(detectOcrRasterFrame(page, { width: 1684, height: 1191 }, 2)).toBe('displayed');
  });

  it('treats a /Rotate 0 page as already displayed (no rotation needed)', () => {
    const straight = { ...page, rotation: 0 };
    expect(detectOcrRasterFrame(straight, { width: 1191, height: 1684 }, 2)).toBe('displayed');
  });

  it('accepts a one-pixel rounding difference', () => {
    expect(detectOcrRasterFrame(page, { width: 1190, height: 1684 }, 2)).toBe('unrotated');
  });

  it('uses the page /Rotate when the dimensions cannot tell the frames apart (square page)', () => {
    // A square page renders to the same dimensions in BOTH frames, so the
    // dimensions carry no information: the engine's contract (unrotated frame)
    // decides, and the raster must be rotated before recognition.
    const square = { width: 200, height: 200, rotation: 90 };
    expect(detectOcrRasterFrame(square, { width: 400, height: 400 }, 2)).toBe('unrotated');
    expect(detectOcrRasterFrame({ ...square, rotation: 270 }, { width: 400, height: 400 }, 2)).toBe(
      'unrotated',
    );
  });

  it('still reports a square /Rotate 0 page as displayed', () => {
    expect(detectOcrRasterFrame({ width: 200, height: 200, rotation: 0 }, { width: 400, height: 400 }, 2)).toBe(
      'displayed',
    );
  });

  it('fails closed when the raster matches neither frame', () => {
    expect(() => detectOcrRasterFrame(page, { width: 800, height: 600 }, 2)).toThrow(
      /matches neither the unrotated .* nor the displayed .* frame/i,
    );
  });

  it('fails closed on a degenerate raster', () => {
    expect(() => detectOcrRasterFrame(page, { width: 0, height: 0 }, 2)).toThrow();
  });
});

describe('rotateRasterToDisplayedFrame', () => {
  // 3×2 raster (w=3, h=2) with a red marker in the top-left corner and a blue
  // one in the bottom-right, so every rotation is distinguishable.
  const source = rasterWithMarkers(3, 2, [
    { x: 0, y: 0, rgba: [255, 0, 0, 255] },
    { x: 2, y: 1, rgba: [0, 0, 255, 128] },
  ]);

  it('is the identity for /Rotate 0', () => {
    const out = rotateRasterToDisplayedFrame(source, 0);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(pixelAt(out, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(out, 2, 1)).toEqual([0, 0, 255, 128]);
  });

  it('/Rotate 90 turns the page clockwise (top-left → top-right)', () => {
    const out = rotateRasterToDisplayedFrame(source, 90);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    // old (0,0) → new (h-1-y, x) = (1, 0)
    expect(pixelAt(out, 1, 0)).toEqual([255, 0, 0, 255]);
    // old (2,1) → new (h-1-y, x) = (0, 2)
    expect(pixelAt(out, 0, 2)).toEqual([0, 0, 255, 128]);
  });

  it('/Rotate 180 mirrors both axes', () => {
    const out = rotateRasterToDisplayedFrame(source, 180);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect(pixelAt(out, 2, 1)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(out, 0, 0)).toEqual([0, 0, 255, 128]);
  });

  it('/Rotate 270 turns the page counter-clockwise (top-left → bottom-left)', () => {
    const out = rotateRasterToDisplayedFrame(source, 270);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    // old (0,0) → new (y, w-1-x) = (0, 2)
    expect(pixelAt(out, 0, 2)).toEqual([255, 0, 0, 255]);
    // old (2,1) → new (y, w-1-x) = (1, 0)
    expect(pixelAt(out, 1, 0)).toEqual([0, 0, 255, 128]);
  });

  it('is lossless — four quarter turns return the original raster', () => {
    let raster = source;
    for (let i = 0; i < 4; i++) raster = rotateRasterToDisplayedFrame(raster, 90);
    expect(raster.width).toBe(source.width);
    expect(raster.height).toBe(source.height);
    expect(Array.from(raster.rgba)).toEqual(Array.from(source.rgba));
  });

  it('preserves every pixel (no resampling) — the pixel count is invariant', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const out = rotateRasterToDisplayedFrame(source, rotation);
      expect(out.rgba.length).toBe(source.rgba.length);
    }
  });

  it('rejects a malformed raster instead of corrupting it', () => {
    expect(() =>
      rotateRasterToDisplayedFrame({ width: 3, height: 2, rgba: new Uint8Array(8) }, 90),
    ).toThrow();
  });
});

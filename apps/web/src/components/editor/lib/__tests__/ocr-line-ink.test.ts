import { describe, it, expect } from "vitest";
import type { Bounds } from "@giga-pdf/types";
import type { Element, TextElement } from "@giga-pdf/types";
import {
  clampInkOverflowToNeighbours,
  findNeighbourBands,
  measureInkOverflow,
  NO_INK_OVERFLOW,
} from "../ocr-line-ink";

/**
 * Mesure de l'encre réelle autour d'une ligne OCR.
 *
 * Le patch moteur ne remplit que le quadrilatère demandé : si l'encre scannée
 * déborde des boîtes OCR, l'ancienne ligne reste visible autour du nouveau
 * texte. Ces tests fixent la mesure qui permet d'étendre le masque.
 */

const BACKGROUND: readonly [number, number, number] = [255, 255, 255];
const INK: readonly [number, number, number] = [20, 20, 20];

/** Buffer RGBA blanc de `w`×`h` px. */
function whiteBuffer(w: number, h: number): Uint8ClampedArray {
  const buffer = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buffer[i * 4] = BACKGROUND[0];
    buffer[i * 4 + 1] = BACKGROUND[1];
    buffer[i * 4 + 2] = BACKGROUND[2];
    buffer[i * 4 + 3] = 255;
  }
  return buffer;
}

function paint(
  buffer: Uint8ClampedArray,
  widthPx: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  colour: readonly [number, number, number] = INK,
  alpha = 255,
): void {
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const offset = (py * widthPx + px) * 4;
      buffer[offset] = colour[0];
      buffer[offset + 1] = colour[1];
      buffer[offset + 2] = colour[2];
      buffer[offset + 3] = alpha;
    }
  }
}

const BOUNDS: Bounds = { x: 100, y: 200, width: 100, height: 12 };
// Région = bounds étendus de 8 pt, à 2 px par point.
const REGION = {
  widthPx: (100 + 16) * 2,
  heightPx: (12 + 16) * 2,
  originX: 92,
  originY: 192,
  scale: 2,
};

describe("measureInkOverflow", () => {
  it("returns no overflow when the region holds no ink", () => {
    const buffer = whiteBuffer(REGION.widthPx, REGION.heightPx);
    expect(measureInkOverflow(buffer, REGION, BOUNDS, { background: BACKGROUND })).toEqual(
      NO_INK_OVERFLOW,
    );
  });

  it("returns no overflow when the ink stays inside the OCR bounds", () => {
    const buffer = whiteBuffer(REGION.widthPx, REGION.heightPx);
    // bounds (100,200,100,12) → px (16,16)-(216,40) dans la région.
    paint(buffer, REGION.widthPx, 20, 20, 200, 36);
    expect(measureInkOverflow(buffer, REGION, BOUNDS, { background: BACKGROUND })).toEqual(
      NO_INK_OVERFLOW,
    );
  });

  it("measures ink spilling on each side", () => {
    const buffer = whiteBuffer(REGION.widthPx, REGION.heightPx);
    // Encre de (98,198) à (203,214) : 2 pt à gauche, 2 pt en haut,
    // 3 pt à droite, 2 pt en bas.
    paint(buffer, REGION.widthPx, 12, 12, 222, 44);
    const overflow = measureInkOverflow(buffer, REGION, BOUNDS, {
      background: BACKGROUND,
    });
    expect(overflow.left).toBeCloseTo(2, 6);
    expect(overflow.top).toBeCloseTo(2, 6);
    expect(overflow.right).toBeCloseTo(3, 6);
    expect(overflow.bottom).toBeCloseTo(2, 6);
  });

  it("clamps the overflow to maxPad", () => {
    const buffer = whiteBuffer(REGION.widthPx, REGION.heightPx);
    paint(buffer, REGION.widthPx, 0, 0, REGION.widthPx, REGION.heightPx);
    const overflow = measureInkOverflow(buffer, REGION, BOUNDS, {
      background: BACKGROUND,
      maxPad: 3,
    });
    expect(overflow.left).toBe(3);
    expect(overflow.top).toBe(3);
    expect(overflow.right).toBe(3);
    expect(overflow.bottom).toBe(3);
  });

  it("ignores transparent pixels and paper-level noise", () => {
    const buffer = whiteBuffer(REGION.widthPx, REGION.heightPx);
    // Encre hors page (alpha 0) : jamais comptée.
    paint(buffer, REGION.widthPx, 0, 0, 10, 10, INK, 0);
    // Bruit de papier (contraste 12 < seuil) : jamais compté.
    paint(buffer, REGION.widthPx, 0, 20, 10, 30, [249, 249, 249]);
    expect(measureInkOverflow(buffer, REGION, BOUNDS, { background: BACKGROUND })).toEqual(
      NO_INK_OVERFLOW,
    );
  });

  it("is defensive about truncated buffers and degenerate regions", () => {
    const short = new Uint8ClampedArray(8);
    expect(
      measureInkOverflow(short, REGION, BOUNDS, { background: BACKGROUND }),
    ).toEqual(NO_INK_OVERFLOW);
    expect(
      measureInkOverflow(
        whiteBuffer(4, 4),
        { widthPx: 0, heightPx: 4, originX: 0, originY: 0, scale: 2 },
        BOUNDS,
        { background: BACKGROUND },
      ),
    ).toEqual(NO_INK_OVERFLOW);
  });
});

describe("clampInkOverflowToNeighbours", () => {
  const overflow = { left: 2, top: 6, right: 2, bottom: 6 };

  it("stops at the middle of the interline gap", () => {
    // Ligne au-dessus : bas à y=196 → gap 4 pt → extension max 2 pt.
    // Ligne au-dessous : haut à y=214 → gap 2 pt → extension max 1 pt.
    const clamped = clampInkOverflowToNeighbours(overflow, BOUNDS, {
      above: { x: 100, y: 184, width: 100, height: 12 },
      below: { x: 100, y: 214, width: 100, height: 12 },
    });
    expect(clamped.top).toBeCloseTo(2, 6);
    expect(clamped.bottom).toBeCloseTo(1, 6);
    expect(clamped.left).toBe(2);
    expect(clamped.right).toBe(2);
  });

  it("never returns a negative extension when lines touch", () => {
    const clamped = clampInkOverflowToNeighbours(overflow, BOUNDS, {
      above: { x: 100, y: 188, width: 100, height: 12 },
      below: { x: 100, y: 212, width: 100, height: 12 },
    });
    expect(clamped.top).toBe(0);
    expect(clamped.bottom).toBe(0);
  });

  it("leaves the overflow untouched without neighbours", () => {
    expect(clampInkOverflowToNeighbours(overflow, BOUNDS, {})).toEqual(overflow);
  });
});

/** Run Tr3 invisible minimal (web space). */
function ocrRun(
  elementId: string,
  x: number,
  y: number,
  width: number,
  height: number,
): TextElement {
  return {
    elementId,
    type: "text",
    bounds: { x, y, width, height },
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content: elementId,
    style: {
      fontFamily: "Helvetica",
      fontSize: height,
      fontWeight: "normal",
      fontStyle: "normal",
      color: "#000000",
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
      renderingMode: 3,
    },
  } as unknown as TextElement;
}

describe("findNeighbourBands", () => {
  const line: Bounds = { x: 100, y: 200, width: 100, height: 12 };

  it("returns the nearest band above and below, merged per line", () => {
    const elements: Element[] = [
      ocrRun("far-above", 100, 100, 100, 12),
      ocrRun("above-1", 100, 180, 50, 12),
      ocrRun("above-2", 160, 181, 40, 11),
      ocrRun("self-1", 100, 200, 50, 12),
      ocrRun("self-2", 160, 201, 40, 11),
      ocrRun("below-1", 100, 216, 60, 12),
      ocrRun("below-2", 170, 216, 30, 12),
    ];
    const { above, below } = findNeighbourBands(elements, line);
    expect(above).not.toBeNull();
    expect(above!.y).toBe(180);
    // Union des deux runs : y=180 → bas=max(192, 192)=192.
    expect(above!.height).toBeCloseTo(12, 6);
    expect(above!.width).toBeCloseTo(100, 6);
    expect(below).not.toBeNull();
    expect(below!.y).toBe(216);
    expect(below!.width).toBeCloseTo(100, 6);
  });

  it("ignores visible (non-OCR) runs and the line itself", () => {
    const visible = { ...ocrRun("visible", 100, 150, 100, 12), style: { renderingMode: 0 } } as unknown as Element;
    const { above, below } = findNeighbourBands([visible], line);
    expect(above).toBeNull();
    expect(below).toBeNull();
  });

  it("returns nulls when the line is alone", () => {
    const { above, below } = findNeighbourBands([ocrRun("self", 100, 200, 100, 12)], line);
    expect(above).toBeNull();
    expect(below).toBeNull();
  });
});

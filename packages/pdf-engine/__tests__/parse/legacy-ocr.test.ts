/**
 * Tests for the legacy-OCR overlay detection (`detectLegacyOcrOverlay`).
 *
 * A "legacy editable OCR" page is a full-page scan whose invisible OCR text
 * (render mode 3) sits on top of opaque, stroke-less background masks:
 *   - every non-empty text run is render mode 3 (≥ 3 runs);
 *   - at least one image, and EVERY image covers ≥ 90% of the page area;
 *   - ≥ 3 opaque stroke-less rectangles (height ≤ 3× the median font size)
 *     contain ≥ 80% of the runs (2 pt containment tolerance).
 *
 * The pure helper is tested with inline element fixtures; the parser wiring
 * (`legacyOcrOverlay` on PageObject, omitted when false) is tested end-to-end
 * against real-engine PDFs built with `addImage` + `addRectangle` +
 * `addTextLayer`, through BOTH `parseDocument` (buildPageObjectSafe) and
 * `parsePage` (buildPageObject).
 */
import { describe, it, expect } from "vitest";
import type { Element, ImageElement, ShapeElement, TextElement } from "@giga-pdf/types";
import { detectLegacyOcrOverlay } from "../../src/parse/legacy-ocr";
import { parseDocument, parsePage } from "../../src/parse/parser";
import { getEngine } from "../../src/wasm";
import { loadFixture, SIMPLE_PDF } from "../helpers";

// ── Inline element fixtures (pure) ───────────────────────────────────────────

const PAGE_WIDTH = 600;
const PAGE_HEIGHT = 800;

const IDENTITY_TRANSFORM = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

function makeText(
  bounds: { x: number; y: number; width: number; height: number },
  overrides: { renderingMode?: number; fontSize?: number; content?: string } = {}
): TextElement {
  return {
    elementId: `text-${bounds.x}-${bounds.y}`,
    type: "text",
    bounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    content: overrides.content ?? "mot",
    style: {
      fontFamily: "Helvetica",
      fontSize: overrides.fontSize ?? 10,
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
      ...(overrides.renderingMode !== undefined ? { renderingMode: overrides.renderingMode } : {}),
    },
    ocrConfidence: null,
    linkUrl: null,
    linkPage: null,
  };
}

function makeImage(bounds: { x: number; y: number; width: number; height: number }): ImageElement {
  return {
    elementId: `image-${bounds.x}-${bounds.y}`,
    type: "image",
    bounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    source: {
      type: "embedded",
      dataUrl: "data:image/png;base64,",
      originalFormat: "png",
      originalDimensions: { width: bounds.width, height: bounds.height },
    },
    style: { opacity: 1, blendMode: "normal" },
    crop: null,
  };
}

function makeRect(
  bounds: { x: number; y: number; width: number; height: number },
  style: Partial<ShapeElement["style"]> = {}
): ShapeElement {
  return {
    elementId: `rect-${bounds.x}-${bounds.y}`,
    type: "shape",
    bounds,
    transform: IDENTITY_TRANSFORM,
    layerId: null,
    locked: false,
    visible: true,
    shapeType: "rectangle",
    geometry: { points: [], pathData: null, cornerRadius: 0 },
    style: {
      fillColor: "#ffffff",
      fillOpacity: 1,
      strokeColor: null,
      strokeWidth: 0,
      strokeOpacity: 1,
      strokeDashArray: [],
      ...style,
    },
  };
}

/**
 * Canonical legacy page: full-page image + 4 invisible runs (fontSize 10),
 * each inside its own opaque stroke-less mask (height 16 ≤ 3×10).
 */
function legacyElements(): Element[] {
  const elements: Element[] = [makeImage({ x: 0, y: 0, width: 600, height: 800 })];
  for (let i = 0; i < 4; i++) {
    const y = 50 + i * 40;
    elements.push(makeRect({ x: 48, y: y - 2, width: 210, height: 16 }));
    elements.push(makeText({ x: 50, y, width: 200, height: 12 }, { renderingMode: 3 }));
  }
  return elements;
}

function detect(elements: Element[]): boolean {
  return detectLegacyOcrOverlay({
    pageWidth: PAGE_WIDTH,
    pageHeight: PAGE_HEIGHT,
    elements,
  });
}

describe("detectLegacyOcrOverlay (pure)", () => {
  it("legacy editable page — full-page image + mode-3 runs + opaque masks → true", () => {
    expect(detect(legacyElements())).toBe(true);
  });

  it("searchable page — mode-3 runs but no mask rectangles → false", () => {
    const elements = legacyElements().filter((el) => el.type !== "shape");
    expect(detect(elements)).toBe(false);
  });

  it("visible text (renderingMode 0) → false", () => {
    const elements = legacyElements();
    const texts = elements.filter((el): el is TextElement => el.type === "text");
    texts[0]!.style.renderingMode = 0;
    expect(detect(elements)).toBe(false);
  });

  it("text without renderingMode (undefined ⇒ fill) → false", () => {
    const elements = legacyElements();
    for (const el of elements) {
      if (el.type === "text") delete el.style.renderingMode;
    }
    expect(detect(elements)).toBe(false);
  });

  it("stroke-only rectangles (no fill) are not masks → false", () => {
    const elements = legacyElements().map((el) =>
      el.type === "shape"
        ? {
            ...el,
            style: {
              ...el.style,
              fillColor: null,
              fillOpacity: 0,
              strokeColor: "#000000",
              strokeWidth: 1,
            },
          }
        : el
    );
    expect(detect(elements)).toBe(false);
  });

  it("image that does not cover the page (< 90% area) → false", () => {
    const elements = legacyElements().map((el) =>
      el.type === "image"
        ? makeImage({ x: 0, y: 0, width: 300, height: 400 }) // 25% of the page
        : el
    );
    expect(detect(elements)).toBe(false);
  });

  it("a second small image disqualifies the page (EVERY image ≥ 90%) → false", () => {
    const elements = [...legacyElements(), makeImage({ x: 10, y: 10, width: 100, height: 80 })];
    expect(detect(elements)).toBe(false);
  });

  it("no image at all → false", () => {
    const elements = legacyElements().filter((el) => el.type !== "image");
    expect(detect(elements)).toBe(false);
  });

  it("fewer than 3 text runs → false", () => {
    const elements = legacyElements().filter(
      (el, i) => el.type !== "text" || i < 4 // keep only the first text run
    );
    expect(detect(elements)).toBe(false);
  });

  it("fewer than 3 masks → false", () => {
    let kept = 0;
    const elements = legacyElements().filter((el) => {
      if (el.type !== "shape") return true;
      kept += 1;
      return kept <= 2;
    });
    expect(detect(elements)).toBe(false);
  });

  it("masks covering < 80% of the runs → false", () => {
    // 4 runs, only 2 inside masks (50%).
    let kept = 0;
    const elements = legacyElements().filter((el) => {
      if (el.type !== "shape") return true;
      kept += 1;
      return kept <= 2;
    });
    // Add a third mask far away from any run so the mask count passes but
    // coverage stays at 50%.
    elements.push(makeRect({ x: 400, y: 600, width: 100, height: 16 }));
    expect(detect(elements)).toBe(false);
  });

  it("masks covering exactly 80% of the runs → true", () => {
    // 5 runs, 4 covered (80%).
    const elements = legacyElements();
    elements.push(makeText({ x: 500, y: 700, width: 80, height: 12 }, { renderingMode: 3 }));
    expect(detect(elements)).toBe(true);
  });

  it("containment tolerance — run 1.5 pt outside the mask still counts → true", () => {
    const elements = legacyElements();
    const texts = elements.filter((el): el is TextElement => el.type === "text");
    // Shift the first run 1.5 pt left of its mask's left edge (48).
    texts[0]!.bounds = { ...texts[0]!.bounds, x: 46.5 };
    expect(detect(elements)).toBe(true);
  });

  it("containment tolerance — run 3 pt outside the mask does not count", () => {
    // 4 runs; push 2 of them 3 pt beyond their masks → coverage 50% → false.
    const elements = legacyElements();
    const texts = elements.filter((el): el is TextElement => el.type === "text");
    texts[0]!.bounds = { ...texts[0]!.bounds, x: 45 };
    texts[1]!.bounds = { ...texts[1]!.bounds, x: 45 };
    expect(detect(elements)).toBe(false);
  });

  it("mask taller than 3× the median font size is not a mask → false", () => {
    const elements = legacyElements().map((el) =>
      el.type === "shape"
        ? { ...el, bounds: { ...el.bounds, height: 31 } } // median fontSize 10 → cap 30
        : el
    );
    expect(detect(elements)).toBe(false);
  });

  it("mask height exactly 3× the median font size is accepted → true", () => {
    const elements = legacyElements().map((el) =>
      el.type === "shape" ? { ...el, bounds: { ...el.bounds, height: 30 } } : el
    );
    expect(detect(elements)).toBe(true);
  });

  it("semi-transparent fill is not an opaque mask → false", () => {
    const elements = legacyElements().map((el) =>
      el.type === "shape" ? { ...el, style: { ...el.style, fillOpacity: 0.5 } } : el
    );
    expect(detect(elements)).toBe(false);
  });

  it("empty page → false", () => {
    expect(detect([])).toBe(false);
  });
});

// ── Parser wiring (real engine, end-to-end) ──────────────────────────────────

/**
 * Build a one-page 600×800 "legacy OCR" PDF with the real engine: a full-page
 * white scan image, 3 invisible OCR runs (`addTextLayer`, render mode 3) and —
 * when `withMasks` — one opaque stroke-less background rectangle per run.
 */
async function buildLegacyOcrPdf(withMasks: boolean): Promise<Uint8Array> {
  const giga = await getEngine();

  // Rasterise a white page to PNG for the full-page scan image.
  const seed = giga.open(giga.txtToPdf("seed"));
  seed.addPage(600, 800, 1);
  seed.addRectangle(2, 0, 0, 600, 800, null, 0xffffff, 0, 1);
  const png = seed.renderPage(2, 1);
  seed.close();

  const doc = giga.open(giga.txtToPdf("seed"));
  doc.addPage(600, 800, 1);
  doc.addImage(2, png, 0, 0, 600, 800, 1);

  const runs = [
    { x: 50, y: 702, size: 10, text: "Bonjour", rotation: 0 },
    { x: 50, y: 662, size: 10, text: "monde", rotation: 0 },
    { x: 50, y: 622, size: 10, text: "invisible", rotation: 0 },
  ];
  if (withMasks) {
    for (const run of runs) {
      // Opaque white mask around the run baseline (PDF user space, y up):
      // 24 pt tall ≤ 3× the 10 pt median font size, no stroke.
      doc.addRectangle(2, 48, run.y - 6, 220, 24, null, 0xffffff, 0, 1);
    }
  }
  doc.addTextLayer(2, runs);
  doc.deletePage(1);
  const bytes = doc.save();
  doc.close();
  return bytes;
}

describe("legacyOcrOverlay on PageObject (parser wiring)", () => {
  it("parseDocument flags a legacy editable OCR page (buildPageObjectSafe)", async () => {
    const bytes = await buildLegacyOcrPdf(true);
    const doc = await parseDocument(bytes);
    expect(doc.pages[0]!.legacyOcrOverlay).toBe(true);
  });

  it("parsePage flags a legacy editable OCR page (buildPageObject)", async () => {
    const bytes = await buildLegacyOcrPdf(true);
    const page = await parsePage(bytes, 1);
    expect(page.legacyOcrOverlay).toBe(true);
  });

  it("searchable OCR page (no masks) omits the field entirely", async () => {
    const bytes = await buildLegacyOcrPdf(false);
    const doc = await parseDocument(bytes);
    expect(doc.pages[0]!.legacyOcrOverlay).toBeUndefined();
    expect("legacyOcrOverlay" in doc.pages[0]!).toBe(false);
    const page = await parsePage(bytes, 1);
    expect("legacyOcrOverlay" in page).toBe(false);
  });

  it("visible-text fixture (simple.pdf) omits the field entirely", async () => {
    const bytes = loadFixture(SIMPLE_PDF);
    const doc = await parseDocument(bytes);
    expect("legacyOcrOverlay" in doc.pages[0]!).toBe(false);
    const page = await parsePage(bytes, 1);
    expect("legacyOcrOverlay" in page).toBe(false);
  });
});

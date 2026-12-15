import { describe, it, expect } from "vitest";
import type { Element, ShapeElement, TextElement } from "@giga-pdf/types";
import {
  isOcrInvisibleRun,
  collectOcrLineRuns,
  buildOcrLineCommit,
} from "../ocr-line";

/**
 * Pure foundations for editing ONE invisible OCR line (Tr3) on a scanned page.
 *
 * The helpers never touch the binary: they select the line's invisible runs and
 * build the ordered `ElementOperation[]` (delete by engine index → mask rect →
 * visible text) that the existing `/api/pdf/apply-elements` pipeline bakes. The
 * real-WASM proof lives in `packages/pdf-engine/__tests__/render/ocr-line-commit.test.ts`.
 */

/** A full Tr3 (invisible) text run fixture, web coordinates (Y-down, points). */
function mkRun(over: {
  elementId?: string;
  content?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  index?: number;
  renderingMode?: number;
  rotation?: number;
  color?: string;
}): TextElement {
  const height = over.height ?? 12;
  return {
    elementId: over.elementId ?? "run-1",
    type: "text",
    bounds: {
      x: over.x ?? 100,
      y: over.y ?? 200,
      width: over.width ?? 50,
      height,
    },
    transform: {
      rotation: over.rotation ?? 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      skewY: 0,
    },
    layerId: null,
    locked: false,
    visible: true,
    content: over.content ?? "word",
    style: {
      fontFamily: "Helvetica",
      fontSize: height,
      fontWeight: "normal",
      fontStyle: "normal",
      color: over.color ?? "#000000",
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
      renderingMode: over.renderingMode ?? 3,
    },
    ocrConfidence: null,
    linkUrl: null,
    linkPage: null,
    index: over.index ?? 0,
  };
}

const IDENTITY = { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 };

describe("isOcrInvisibleRun", () => {
  it("is true for a non-empty text run in rendering mode 3 (invisible)", () => {
    expect(isOcrInvisibleRun(mkRun({ renderingMode: 3 }))).toBe(true);
  });

  it("is false for visible modes (0 / undefined)", () => {
    expect(isOcrInvisibleRun(mkRun({ renderingMode: 0 }))).toBe(false);
    const legacy = mkRun({});
    delete legacy.style.renderingMode;
    expect(isOcrInvisibleRun(legacy)).toBe(false);
  });

  it("is false for other rendering modes (1 stroke, 2 fill+stroke, 7 clip)", () => {
    for (const mode of [1, 2, 4, 5, 6, 7]) {
      expect(isOcrInvisibleRun(mkRun({ renderingMode: mode }))).toBe(false);
    }
  });

  it("is false for empty / whitespace-only content", () => {
    expect(isOcrInvisibleRun(mkRun({ content: "" }))).toBe(false);
    expect(isOcrInvisibleRun(mkRun({ content: "   " }))).toBe(false);
  });

  it("is false for non-text elements", () => {
    const shape: Element = {
      elementId: "s",
      type: "shape",
      shapeType: "rectangle",
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      transform: IDENTITY,
      layerId: null,
      locked: false,
      visible: true,
      geometry: { points: [], pathData: null, cornerRadius: 0 },
      style: {
        fillColor: "#ffffff",
        fillOpacity: 1,
        strokeColor: null,
        strokeWidth: 0,
        strokeOpacity: 0,
        strokeDashArray: [],
      },
    };
    expect(isOcrInvisibleRun(shape)).toBe(false);
  });
});

describe("collectOcrLineRuns", () => {
  // Three visual lines of invisible runs (heights 12 → medianH 12, tol 7.2pt).
  const lineA1 = mkRun({ elementId: "a1", content: "Alpha", x: 100, y: 200, index: 0 });
  const lineA2 = mkRun({ elementId: "a2", content: "Beta", x: 160, y: 201, index: 1 });
  const lineB1 = mkRun({ elementId: "b1", content: "Delta", x: 100, y: 300, index: 2 });
  const lineB2 = mkRun({ elementId: "b2", content: "Epsilon", x: 150, y: 300, index: 3 });
  const lineC1 = mkRun({ elementId: "c1", content: "Zeta", x: 100, y: 400, index: 4 });
  const visible = mkRun({ elementId: "v", content: "Visible", x: 100, y: 200, renderingMode: 0, index: 5 });
  const empty = mkRun({ elementId: "e", content: "  ", x: 120, y: 200, index: 6 });
  const page: Element[] = [lineB2, lineA2, lineC1, visible, lineA1, empty, lineB1];

  it("collects only the seed's line, sorted left→right by X", () => {
    const line = collectOcrLineRuns(page, lineA1);
    expect(line.map((r) => r.elementId)).toEqual(["a1", "a2"]);
  });

  it("works from any seed run of the line (order-independent)", () => {
    expect(collectOcrLineRuns(page, lineA2).map((r) => r.elementId)).toEqual(["a1", "a2"]);
    expect(collectOcrLineRuns(page, lineB1).map((r) => r.elementId)).toEqual(["b1", "b2"]);
  });

  it("excludes other lines, visible runs and empty runs", () => {
    const line = collectOcrLineRuns(page, lineA1);
    expect(line).not.toContain(lineB1);
    expect(line).not.toContain(lineC1);
    expect(line).not.toContain(visible);
    expect(line).not.toContain(empty);
  });

  it("returns [] when the seed is not an invisible OCR run", () => {
    expect(collectOcrLineRuns(page, visible)).toEqual([]);
    expect(collectOcrLineRuns(page, mkRun({ content: "" }))).toEqual([]);
  });

  it("bands by centreY ±0.6·medianH (boundary inclusive)", () => {
    // medianH = 10 → tolerance 6. Seed centreY = 205.
    const seed = mkRun({ elementId: "s", x: 0, y: 200, height: 10, index: 0 });
    const inBand = mkRun({ elementId: "in", x: 10, y: 206, height: 10, index: 1 }); // centre 211 = +6
    const outBand = mkRun({ elementId: "out", x: 20, y: 207, height: 10, index: 2 }); // centre 212 = +7
    const line = collectOcrLineRuns([seed, inBand, outBand], seed);
    expect(line.map((r) => r.elementId)).toEqual(["s", "in"]);
  });

  it("uses the median height of the invisible candidates (robust to outliers)", () => {
    // Heights 10,10,10,40 → median 10 → tol 6 (not 24).
    const seed = mkRun({ elementId: "s", x: 0, y: 200, height: 10, index: 0 });
    const near = mkRun({ elementId: "n", x: 10, y: 204, height: 10, index: 1 });
    const tall = mkRun({ elementId: "t", x: 20, y: 200, height: 40, index: 2 }); // centre 220, far
    const line = collectOcrLineRuns([seed, near, tall], seed);
    expect(line.map((r) => r.elementId)).toEqual(["s", "n"]);
  });
});

describe("buildOcrLineCommit", () => {
  const r1 = mkRun({ elementId: "r1", content: "Delta", x: 100, y: 200, width: 50, height: 12, index: 7 });
  const r2 = mkRun({ elementId: "r2", content: "Epsilon", x: 160, y: 201, width: 40, height: 11, index: 3 });
  const line = [r1, r2];
  // union: x=100, y=200, right=200, bottom=212 → w=100, h=12. pad=min(1.2,1.5)=1.2.
  const union = { x: 100, y: 200, width: 100, height: 12 };

  it("emits deletes first, then the mask add, then the visible text add", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.operations.map((o) => o.action)).toEqual(["delete", "delete", "add", "add"]);
    expect(res.operations[2]!.element["type"]).toBe("shape");
    expect(res.operations[3]!.element["type"]).toBe("text");
    expect(res.operations.every((o) => o.pageNumber === 1)).toBe(true);
  });

  it("deletes carry the engine index (descending) + bounds + elementId", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    const deletes = res.operations.filter((o) => o.action === "delete");
    const el = (o: (typeof deletes)[number]) => o.element as Record<string, unknown>;
    expect(deletes.map((o) => el(o)["index"])).toEqual([7, 3]);
    expect(deletes.map((o) => el(o)["elementId"])).toEqual(["r1", "r2"]);
    expect(el(deletes[0]!)["type"]).toBe("text");
    expect(el(deletes[0]!)["bounds"]).toEqual(r1.bounds);
    expect(res.deletedIndexes).toEqual([7, 3]);
  });

  it("mask = union bbox padded by ~10% of height (capped at 1.5pt)", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    expect(res.maskBounds.x).toBeCloseTo(union.x - 1.2, 6);
    expect(res.maskBounds.y).toBeCloseTo(union.y - 1.2, 6);
    expect(res.maskBounds.width).toBeCloseTo(union.width + 2.4, 6);
    expect(res.maskBounds.height).toBeCloseTo(union.height + 2.4, 6);
    const mask = res.operations[2]!.element as unknown as ShapeElement;
    expect(mask.shapeType).toBe("rectangle");
    expect(mask.bounds).toEqual(res.maskBounds);
    expect(mask.style.fillColor).toBe("#ffffff");
    expect(mask.style.fillOpacity).toBe(1);
    expect(mask.style.strokeColor).toBeNull();
    expect(mask.style.strokeWidth).toBe(0);
  });

  it("caps the pad at 1.5pt for tall lines", () => {
    const tall = [mkRun({ x: 0, y: 0, width: 200, height: 30, index: 0 })];
    const res = buildOcrLineCommit(tall, "Tall line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    // pad = min(3, 1.5) = 1.5
    expect(res.maskBounds.height).toBeCloseTo(33, 6);
    expect(res.maskBounds.y).toBeCloseTo(-1.5, 6);
  });

  it("sizes the font from the Liberation Sans metrics (1854/434/2048)", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    const emRatio = (1854 + 434) / 2048;
    expect(res.fontSize).toBeCloseTo(union.height / emRatio, 6);
    expect(res.textBounds.height).toBeCloseTo(res.fontSize, 6);
    expect(res.textBounds.x).toBeCloseTo(union.x, 6);
    expect(res.textBounds.width).toBeCloseTo(union.width, 6);
  });

  it("places the em-box top on the union top (descenders stay inside the mask)", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    const ascentRatio = 1854 / 2048;
    // addText anchors the baseline one fontSize below the box top, so the
    // ascent top lands at textBounds.y + fontSize·(1 − ascentRatio).
    const ascentTop = res.textBounds.y + res.fontSize * (1 - ascentRatio);
    expect(ascentTop).toBeCloseTo(union.y, 6);
    const descentBottom = res.textBounds.y + res.fontSize * (1 + 434 / 2048);
    expect(descentBottom).toBeCloseTo(union.y + union.height, 6);
    // The mask covers the whole em-box plus the pad on every side.
    expect(res.maskBounds.y).toBeLessThan(res.textBounds.y);
    expect(res.maskBounds.y + res.maskBounds.height).toBeGreaterThan(descentBottom);
  });

  it("writes visible LiberationSans-Regular text (mode 0), ink from the seed run", () => {
    const res = buildOcrLineCommit(line, "Edited line", { pageNumber: 1 });
    if (!res.ok) throw new Error("expected ok");
    const text = res.operations[3]!.element as unknown as TextElement;
    expect(text.content).toBe("Edited line");
    expect(text.style.fontFamily).toBe("LiberationSans-Regular");
    expect(text.style.renderingMode).toBe(0);
    expect(text.style.fontSize).toBeCloseTo(res.fontSize, 6);
    expect(text.style.color).toBe("#000000");
    expect(text.transform.rotation).toBe(0);
    expect(text.bounds).toEqual(res.textBounds);
  });

  it("honours maskColor / textColor overrides", () => {
    const res = buildOcrLineCommit(line, "Edited line", {
      pageNumber: 1,
      maskColor: "#101010",
      textColor: "#ff0000",
    });
    if (!res.ok) throw new Error("expected ok");
    const mask = res.operations[2]!.element as unknown as ShapeElement;
    const text = res.operations[3]!.element as unknown as TextElement;
    expect(mask.style.fillColor).toBe("#101010");
    expect(text.style.color).toBe("#ff0000");
  });

  it("accepts Latin content incl. French accents & typography", () => {
    const res = buildOcrLineCommit(line, "Ligne éditée été «ça» € — naïve", { pageNumber: 1 });
    expect(res.ok).toBe(true);
  });

  // ── Honest guards (never a silent tofu / partial bake) ──────────────────────

  it("refuses an empty line", () => {
    const res = buildOcrLineCommit([], "x", { pageNumber: 1 });
    expect(res).toEqual({ ok: false, reason: "empty-line" });
  });

  it("refuses a non-invisible run in the line", () => {
    const res = buildOcrLineCommit([mkRun({ renderingMode: 0 })], "x", { pageNumber: 1 });
    expect(res).toEqual({ ok: false, reason: "not-invisible" });
  });

  it("refuses a rotated page (gate: rotation 0 only this tranche)", () => {
    for (const rotation of [90, 180, 270]) {
      const res = buildOcrLineCommit(line, "x", { pageNumber: 1, pageRotation: rotation });
      expect(res).toEqual({ ok: false, reason: "rotated-page" });
    }
  });

  it("refuses a rotated run", () => {
    const res = buildOcrLineCommit([mkRun({ rotation: 90, index: 0 })], "x", { pageNumber: 1 });
    expect(res).toEqual({ ok: false, reason: "rotated-run" });
  });

  it("refuses runs without a valid engine index (no safe in-place delete)", () => {
    const noIndex = mkRun({ index: 0 });
    delete noIndex.index;
    expect(buildOcrLineCommit([noIndex], "x", { pageNumber: 1 })).toEqual({
      ok: false,
      reason: "missing-index",
    });
    expect(buildOcrLineCommit([mkRun({ index: -1 })], "x", { pageNumber: 1 })).toEqual({
      ok: false,
      reason: "missing-index",
    });
  });

  it("refuses empty / whitespace replacement text", () => {
    expect(buildOcrLineCommit(line, "", { pageNumber: 1 })).toEqual({ ok: false, reason: "empty-text" });
    expect(buildOcrLineCommit(line, "   ", { pageNumber: 1 })).toEqual({ ok: false, reason: "empty-text" });
  });

  it("refuses non-Latin content honestly (CJK, Arabic, Cyrillic, Greek, emoji)", () => {
    for (const text of ["中文行", "سطر عربي", "Строка", "Γραμμή", "line 🎉"]) {
      const res = buildOcrLineCommit(line, text, { pageNumber: 1 });
      expect(res).toEqual({ ok: false, reason: "non-latin-text" });
    }
  });
});
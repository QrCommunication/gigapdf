import { describe, it, expect } from "vitest";
import type { TextElement } from "@giga-pdf/types";
import type { TextElementInfo } from "@qrcommunication/gigapdf-lib";
import { extractTextElements, extractTextElementsByPage, runToTextElement } from "../../src/parse/text-extractor";
import { loadFixture, SIMPLE_PDF, MULTI_PAGE_PDF } from "../helpers";

/** Build an engine `TextElementInfo` run for the pure-mapping tests. */
function makeRun(over: Partial<TextElementInfo> = {}): TextElementInfo {
  return {
    index: 0,
    text: "Hi",
    x: 10,
    y: 700,
    width: 20,
    height: 14,
    fontFamily: "Times New Roman",
    baseFont: "ABCDEF+TimesNewRomanPSMT",
    bold: false,
    italic: false,
    fontSize: 12,
    color: [0, 0, 0],
    rotation: 0,
    direction: "ltr",
    ...over,
  } as TextElementInfo;
}

// The native engine reads text runs straight from the PDF bytes (no pdfjs);
// bounds come back in web coordinates (top-left origin) Y-flipped per page.
async function text(name: string, pageNumber = 1): Promise<TextElement[]> {
  return extractTextElements(loadFixture(name), pageNumber);
}

const joined = (els: TextElement[]) => els.map((e) => e.content).join(" ");

describe("extractTextElements (native engine)", () => {
  describe("simple.pdf page 1 — content extraction", () => {
    it("returns at least two text elements", async () => {
      expect((await text(SIMPLE_PDF)).length).toBeGreaterThanOrEqual(2);
    });

    it('finds the "Hello GigaPDF Test" string', async () => {
      expect(joined(await text(SIMPLE_PDF))).toContain("Hello GigaPDF Test");
    });

    it('finds the "Second line of text" string', async () => {
      expect(joined(await text(SIMPLE_PDF))).toContain("Second line of text");
    });

    it("does not include blank-only strings", async () => {
      for (const el of await text(SIMPLE_PDF)) {
        expect(el.content.trim()).not.toBe("");
      }
    });
  });

  describe("element structure — required fields", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    it("every text element is well-formed", async () => {
      // US-Letter fixtures are 792 pt tall.
      for (const el of await text(SIMPLE_PDF)) {
        expect(el.type).toBe("text");
        expect(el.elementId).toMatch(uuid);
        expect(typeof el.bounds.x).toBe("number");
        expect(el.bounds.y).toBeGreaterThanOrEqual(0);
        expect(el.bounds.y).toBeLessThan(792);
        expect(typeof el.bounds.width).toBe("number");
        expect(typeof el.bounds.height).toBe("number");
        expect(el.style.fontFamily.length).toBeGreaterThan(0);
        expect(el.style.fontSize).toBeGreaterThan(0);
        expect(el.style.color).toMatch(/^#[0-9a-f]{6}$/i);
        expect(el.transform.rotation).toBe(0);
        expect(el.transform.scaleX).toBe(1);
        expect(el.locked).toBe(false);
        expect(el.visible).toBe(true);
        expect(el.style.textAlign).toBe("left");
        expect(el.style.writingMode).toBe("horizontal-tb");
        expect(el.style.underline).toBe(false);
        expect(el.style.strikethrough).toBe(false);
        expect(el.ocrConfidence).toBeNull();
        expect(el.linkUrl).toBeNull();
        expect(el.linkPage).toBeNull();
      }
    });

    it("element elementIds are unique", async () => {
      const ids = (await text(SIMPLE_PDF)).map((e) => e.elementId);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("at least one element uses the default black colour", async () => {
      expect((await text(SIMPLE_PDF)).some((e) => e.style.color === "#000000")).toBe(true);
    });
  });

  describe("coordinate + size relationships", () => {
    it("the heading sits above the body line (smaller web y) and is larger", async () => {
      const els = await text(SIMPLE_PDF);
      const heading = els.find((e) => e.content.includes("Hello"));
      const body = els.find((e) => e.content.includes("Second line"));
      expect(heading).toBeDefined();
      expect(body).toBeDefined();
      // Web coords (top-left origin): the first line has a smaller y.
      expect(heading!.bounds.y).toBeLessThan(body!.bounds.y);
      // Fixture uses size 24 for the heading, 14 for the body.
      expect(heading!.style.fontSize).toBeGreaterThan(body!.style.fontSize);
    });
  });

  describe("multi-page.pdf — per-page extraction", () => {
    it("limits grouped extraction to the requested pages", async () => {
      const byPage = await extractTextElementsByPage(loadFixture(MULTI_PAGE_PDF), [3]);
      expect([...byPage.keys()]).toEqual([3]);
      expect(joined(byPage.get(3)!)).toContain("Page 3");
    });

    it('extracts "Page 1" text from page 1', async () => {
      expect(joined(await text(MULTI_PAGE_PDF, 1))).toContain("Page 1");
    });

    it('extracts "Page 3" text from page 3', async () => {
      expect(joined(await text(MULTI_PAGE_PDF, 3))).toContain("Page 3");
    });

    it('page 1 does not contain "Page 2" text', async () => {
      expect(joined(await text(MULTI_PAGE_PDF, 1))).not.toContain("Page 2");
    });
  });

  describe("baseFont → style.originalFont wiring (font fidelity)", () => {
    it("carries the run EXACT /BaseFont (subset prefix kept) in style.originalFont", () => {
      const el = runToTextElement(makeRun(), 792, 1);
      // originalFont must be the precise subset name the editor matches the
      // embedded FontFace against — NOT the collapsed family.
      expect(el.style.originalFont).toBe("ABCDEF+TimesNewRomanPSMT");
      expect(el.style.fontFamily).toBe("Times New Roman");
    });

    it("falls back to the collapsed family when baseFont is empty (Type3)", () => {
      const el = runToTextElement(makeRun({ baseFont: "" }), 792, 1);
      expect(el.style.originalFont).toBe("Times New Roman");
    });
  });

  describe("renderingMode / strokeColor / fillAlpha wiring (OCR invisible layer)", () => {
    it("propagates renderingMode 0 (fill) into style.renderingMode", () => {
      const el = runToTextElement(makeRun({ renderingMode: 0 }), 792, 1);
      expect(el.style.renderingMode).toBe(0);
    });

    it("propagates renderingMode 3 (invisible) so the overlay stays a selectable hit-target", () => {
      const el = runToTextElement(makeRun({ renderingMode: 3 }), 792, 1);
      expect(el.style.renderingMode).toBe(3);
    });

    it("propagates strokeColor as the raw 0..1 RGB triple for stroke modes", () => {
      const el = runToTextElement(makeRun({ renderingMode: 1, strokeColor: [1, 0, 0] }), 792, 1);
      expect(el.style.renderingMode).toBe(1);
      expect(el.style.strokeColor).toEqual([1, 0, 0]);
    });

    it("keeps strokeColor null when the run has no stroke", () => {
      const el = runToTextElement(makeRun({ renderingMode: 0, strokeColor: null }), 792, 1);
      expect(el.style.strokeColor).toBeNull();
    });

    it("propagates fillAlpha (ExtGState /ca) below 1", () => {
      const el = runToTextElement(makeRun({ fillAlpha: 0.5 }), 792, 1);
      expect(el.style.fillAlpha).toBe(0.5);
    });

    it("propagates fillAlpha 1 (opaque) verbatim", () => {
      const el = runToTextElement(makeRun({ fillAlpha: 1 }), 792, 1);
      expect(el.style.fillAlpha).toBe(1);
    });

    it("leaves the fields undefined for legacy engine runs that omit them", () => {
      // makeRun() builds a pre-0.122 run without the fidelity fields; the
      // renderer then applies its defaults (mode 0, no stroke, alpha 1).
      const el = runToTextElement(makeRun(), 792, 1);
      expect(el.style.renderingMode).toBeUndefined();
      expect(el.style.strokeColor).toBeUndefined();
      expect(el.style.fillAlpha).toBeUndefined();
    });
  });
});

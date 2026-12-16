/**
 * Real-WASM engine proof for editing ONE invisible OCR line (Tr3).
 *
 * Pipeline under test (no binary API change — reuses the existing helpers):
 *   1. Build a synthetic "scan" (image-only page, dark word blocks on white).
 *   2. `makeSearchablePdf` (REAL WASM engine; OCR client stubbed with known word
 *      boxes) bakes the INVISIBLE Tr3 text layer — the searchable prerequisite.
 *   3. The pure UI helper `apps/web/src/components/editor/lib/ocr-line.ts`
 *      (imported cross-package; it is type-only / dependency-free) selects ONE
 *      line's runs and builds the ordered ops: delete(index) → restored raster
 *      patch → visible text.
 *   4. `applyOperations` bakes those ops. The exported PDF must show ZERO pixel
 *      changed outside the line's mask bbox, mask+glyphs inside, the edited text
 *      once, the OTHER lines' Tr3 runs intact, and `detectLegacyOcrOverlay` false.
 *
 * Index-space note: `textElements().index` is TEXT-RELATIVE (the `replaceText`
 * space) while `removeElement` takes the UNIFIED image+path+text index. On a
 * scanned page the scan image occupies unified slot 0, so the two differ.
 * `applyOperations` maps a text delete to its unified index via the paint-order
 * `elements()` listing (kind==="text" entries align 1:1 with `textElements()`),
 * which is what makes the in-place deletes below target the RIGHT runs.
 */
import { describe, it, expect, vi } from "vitest";
import type { NativeOcrWord } from "../../src/ocr-engine";
import type { ElementOperation } from "../../src/render/apply-operations";

const hoisted = vi.hoisted(() => ({
  // Image-pixel word boxes (top-left origin) for a 612×792 pt page at dpi 144
  // (scale 2 → 1224×1584 px). Three lines, two words each, 50 pt apart.
  words: [
    { text: "Alpha", x: 144, y: 160, w: 110, h: 24, confidence: 0.9, model: "latin" },
    { text: "Beta", x: 264, y: 160, w: 90, h: 24, confidence: 0.9, model: "latin" },
    { text: "Delta", x: 144, y: 260, w: 110, h: 24, confidence: 0.9, model: "latin" },
    { text: "Epsilon", x: 264, y: 260, w: 140, h: 24, confidence: 0.9, model: "latin" },
    { text: "Zeta", x: 144, y: 360, w: 90, h: 24, confidence: 0.9, model: "latin" },
    { text: "Eta", x: 244, y: 360, w: 70, h: 24, confidence: 0.9, model: "latin" },
  ] as NativeOcrWord[],
}));

// Stub ONLY the OCR client; the WASM engine, structured-text and geometry stay real.
vi.mock("../../src/ocr-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/ocr-engine")>();
  return { ...actual, getOcrWords: vi.fn(async () => hoisted.words) };
});

import { getEngine } from "../../src/wasm";
import { makeSearchablePdf } from "../../src/parse/ocr-searchable";
import { extractTextElements } from "../../src/parse/text-extractor";
import { extractPlainText } from "../../src/parse/structured-text";
import { parseDocument } from "../../src/parse/parser";
import { detectLegacyOcrOverlay } from "../../src/parse/legacy-ocr";
import { applyOperations } from "../../src/render/apply-operations";
import { engineLogger } from "../../src/utils/logger";
import { ocrWordToPdfBox, type OcrWordBox } from "../../src/parse/ocr-blocks";
import type { PdfPlacementContext } from "../../src/parse/ocr-searchable";
// Pure, type-only helper shared with the editor UI (no runtime dependency).
import {
  collectOcrLineRuns,
  buildOcrLineCommit,
} from "../../../../apps/web/src/components/editor/lib/ocr-line";

const PAGE_W = 612;
const PAGE_H = 792;
const ctx: PdfPlacementContext = {
  imageWidth: 1224,
  imageHeight: 1584,
  pageWidth: PAGE_W,
  pageHeight: PAGE_H,
  rotation: 0,
};

/** Build an image-only "scan": white page with a dark block per word box. */
async function buildScan(words: NativeOcrWord[], formRule = false): Promise<Uint8Array> {
  const giga = await getEngine();
  const seed = giga.open(giga.txtToPdf("seed"));
  seed.addPage(PAGE_W, PAGE_H, 1);
  seed.addRectangle(2, 0, 0, PAGE_W, PAGE_H, null, 0xffffff, 0, 1);
  if (formRule) {
    const box = ocrWordToPdfBox(
      { left: words[2]!.x, top: words[2]!.y, width: words[2]!.w, height: words[2]!.h } as OcrWordBox,
      ctx,
    );
    seed.addRectangle(2, 0, box.y + box.h / 2 - 1, PAGE_W, 2, null, 0x0000ff, 0, 1);
  }
  for (const w of words) {
    const box = ocrWordToPdfBox(
      { left: w.x, top: w.y, width: w.w, height: w.h } as OcrWordBox,
      ctx
    );
    seed.addRectangle(2, box.x, box.y, box.w, box.h, null, 0x000000, 0, 1);
  }
  const png = seed.renderPage(2, 2);
  seed.close();

  const scan = giga.open(giga.txtToPdf("seed"));
  scan.addPage(PAGE_W, PAGE_H, 1);
  scan.addImage(2, png, 0, 0, PAGE_W, PAGE_H, 1);
  scan.deletePage(1);
  const bytes = scan.save();
  scan.close();
  return bytes;
}

/** Render page 1 at scale 2 and decode to RGBA. */
async function renderRgba(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  const giga = await getEngine();
  const doc = giga.open(bytes);
  const png = doc.renderPage(1, 2);
  doc.close();
  const decoded = giga.decodePng(png);
  expect(decoded).toBeTruthy();
  return { width: decoded!.width, height: decoded!.height, rgba: decoded!.rgba };
}

describe("OCR line edit — real-WASM engine proof", () => {
  it("searchable prerequisite + helper build well-formed ordered ops for ONE line", async () => {
    const scanBytes = await buildScan(hoisted.words);
    expect((await extractPlainText(scanBytes))[0]?.text.trim()).toBe("");

    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    expect(searchable.pagesProcessed).toBe(1);
    expect(searchable.wordsAdded).toBe(6);

    const beforeRuns = await extractTextElements(searchable.bytes, 1);
    expect(beforeRuns.length).toBe(6);
    expect(beforeRuns.every((r) => r.style.renderingMode === 3)).toBe(true);

    const seed = beforeRuns.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(beforeRuns, seed);
    expect(line.map((r) => r.content)).toEqual(["Delta", "Epsilon"]);

    const commit = buildOcrLineCommit(line, "Edited line two", { pageNumber: 1, pageRotation: 0 });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;
    // delete(index) per run (descending) → mask add → visible text add.
    expect(commit.operations.map((o) => o.action)).toEqual(["delete", "delete", "add", "add"]);
    expect(commit.deletedIndexes).toEqual([line[1]!.index!, line[0]!.index!]);
    expect(commit.operations[2]!.element["type"]).toBe("raster_patch");
    expect(commit.operations[3]!.element["type"]).toBe("text");
    expect(commit.fontSize).toBeCloseTo(10.8 / ((1854 + 434) / 2048), 3);
  }, 120_000);

  it("engine index spaces: removeElement is unified, textElements().index is text-relative", async () => {
    // The scan image occupies unified slot 0; the six text runs follow it. This is
    // WHY applyOperations must map a text delete's text-relative index to unified.
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const giga = await getEngine();

    const doc = giga.open(searchable.bytes);
    expect(doc.textElements(1).map((e) => ({ t: e.text, i: e.index }))).toEqual([
      { t: "Alpha", i: 0 },
      { t: "Beta", i: 1 },
      { t: "Delta", i: 2 },
      { t: "Epsilon", i: 3 },
      { t: "Zeta", i: 4 },
      { t: "Eta", i: 5 },
    ]);
    expect(doc.imageElements(1).map((e) => e.index)).toEqual([0]); // scan image = unified 0
    // elements() paint order aligns kind==="text" entries 1:1 with textElements().
    expect(doc.elements(1).filter((e) => e.kind === "text").map((e) => e.index)).toEqual([1, 2, 3, 4, 5, 6]);
    doc.close();

    const ALL = ["Alpha", "Beta", "Delta", "Epsilon", "Zeta", "Eta"];

    // removeElement(0) drops the IMAGE (unified 0), leaving every text run.
    const d0 = giga.open(searchable.bytes);
    expect(d0.removeElement(1, 0)).toBe(true);
    expect(d0.imageElements(1).length).toBe(0);
    expect(d0.textElements(1).map((e) => e.text)).toEqual(ALL);
    d0.close();

    // removeElement(textIndex + 1) drops the INTENDED run (unified space).
    const d3 = giga.open(searchable.bytes);
    expect(d3.removeElement(1, 3)).toBe(true); // Delta = text 2 = unified 3
    expect(d3.textElements(1).map((e) => e.text)).toEqual(["Alpha", "Beta", "Epsilon", "Zeta", "Eta"]);
    d3.close();
  }, 120_000);

  it("refuses a rotated page honestly (gate: rotation 0 only this tranche)", async () => {
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const runs = await extractTextElements(searchable.bytes, 1);
    const seed = runs.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(runs, seed);
    const commit = buildOcrLineCommit(line, "Edited", { pageNumber: 1, pageRotation: 90 });
    expect(commit).toEqual({ ok: false, reason: "rotated-page" });
  }, 120_000);

  it("bakes a -7 degree line with an oriented mask and no pixel changes outside its bounds", async () => {
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const beforeRuns = await extractTextElements(searchable.bytes, 1);
    const seed = beforeRuns.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(beforeRuns, seed).map((run) => ({
      ...run,
      transform: { ...run.transform, rotation: -7 },
    }));
    const commit = buildOcrLineCommit(line, "Rotated edit", { pageNumber: 1 });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;
    expect(commit.rotation).toBe(-7);
    const maskOperation = commit.operations.at(-2)!.element as Record<string, unknown>;
    expect(maskOperation["type"]).toBe("raster_patch");
    expect((maskOperation["geometry"] as { pathData?: string }).pathData).toMatch(/^M /);

    const result = await applyOperations(
      searchable.bytes,
      commit.operations as unknown as ElementOperation[],
    );
    const afterRuns = await extractTextElements(result.bytes, 1);
    const visible = afterRuns.filter((run) => run.style.renderingMode !== 3);
    expect(visible).toHaveLength(1);
    expect(visible[0]!.content).toBe("Rotated edit");
    expect(visible[0]!.transform.rotation).toBeCloseTo(-7, 1);

    const before = await renderRgba(searchable.bytes);
    const after = await renderRgba(result.bytes);
    const m = commit.maskBounds;
    const left = Math.floor(m.x * 2);
    const top = Math.floor(m.y * 2);
    const right = Math.ceil((m.x + m.width) * 2);
    const bottom = Math.ceil((m.y + m.height) * 2);
    let changedOutside = 0;
    let changedInside = 0;
    for (let py = 0; py < before.height; py++) {
      for (let px = 0; px < before.width; px++) {
        const index = (py * before.width + px) * 4;
        let different = false;
        for (let channel = 0; channel < 4; channel++) {
          if (before.rgba[index + channel] !== after.rgba[index + channel]) {
            different = true;
            break;
          }
        }
        if (!different) continue;
        const inside = px >= left && px < right && py >= top && py < bottom;
        if (inside) changedInside++;
        else changedOutside++;
      }
    }
    expect(changedInside).toBeGreaterThan(0);
    expect(changedOutside).toBe(0);
  }, 180_000);

  it("preserves visible hybrid-page text covered by a raster patch", async () => {
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const beforeRuns = await extractTextElements(searchable.bytes, 1);
    const seed = beforeRuns.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(beforeRuns, seed);
    const giga = await getEngine();
    const hybridDoc = giga.open(searchable.bytes);
    const font = hybridDoc.embedFont("Helvetica", new Uint8Array(0));
    const baseline = PAGE_H - (seed.bounds.y + seed.bounds.height * 0.8);
    hybridDoc.addText(1, seed.bounds.x + 4, baseline, 10, "KEEP", font, 0xff0000);
    const hybridBytes = hybridDoc.save();
    hybridDoc.close();

    const commit = buildOcrLineCommit(line, "Edited", { pageNumber: 1 });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;
    const patchOnly = commit.operations.slice(0, -1);
    const result = await applyOperations(
      hybridBytes,
      patchOnly as unknown as ElementOperation[],
    );
    const after = await renderRgba(result.bytes);
    const m = commit.maskBounds;
    let redPixels = 0;
    for (let y = Math.floor(m.y * 2); y < Math.ceil((m.y + m.height) * 2); y++) {
      for (let x = Math.floor(m.x * 2); x < Math.ceil((m.x + m.width) * 2); x++) {
        const index = (y * after.width + x) * 4;
        if (
          after.rgba[index]! > 180 &&
          after.rgba[index + 1]! < 80 &&
          after.rgba[index + 2]! < 80
        ) {
          redPixels++;
        }
      }
    }
    expect(redPixels).toBeGreaterThan(20);
  }, 180_000);

  it("preserves the scanned form rule behind an edited OCR line", async () => {
    const scanBytes = await buildScan(hoisted.words, true);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const beforeRuns = await extractTextElements(searchable.bytes, 1);
    const seed = beforeRuns.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(beforeRuns, seed);
    const commit = buildOcrLineCommit(line, "Edited line two", { pageNumber: 1 });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;

    const result = await applyOperations(
      searchable.bytes,
      commit.operations as unknown as ElementOperation[],
    );
    const after = await renderRgba(result.bytes);
    const m = commit.maskBounds;
    const left = Math.max(0, Math.floor(m.x * 2));
    const right = Math.min(after.width, Math.ceil((m.x + m.width) * 2));
    const centreY = Math.round((line[0]!.bounds.y + line[0]!.bounds.height / 2) * 2);
    let blueRulePixels = 0;
    for (let y = centreY - 3; y <= centreY + 3; y++) {
      for (let x = left; x < right; x++) {
        const index = (y * after.width + x) * 4;
        if (
          after.rgba[index]! < 80 &&
          after.rgba[index + 1]! < 80 &&
          after.rgba[index + 2]! > 180
        ) {
          blueRulePixels++;
        }
      }
    }
    expect(blueRulePixels).toBeGreaterThan(20);
  }, 180_000);

  it("edits ONE invisible line: pixels frozen outside the mask, mask+glyphs inside, others intact", async () => {
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const beforeRuns = await extractTextElements(searchable.bytes, 1);
    const seed = beforeRuns.find((r) => r.content === "Delta")!;
    const line = collectOcrLineRuns(beforeRuns, seed);

    const EDITED = "Edited line two";
    const commit = buildOcrLineCommit(line, EDITED, { pageNumber: 1, pageRotation: 0 });
    expect(commit.ok).toBe(true);
    if (!commit.ok) return;

    const result = await applyOperations(
      searchable.bytes,
      commit.operations as unknown as ElementOperation[]
    );
    expect(result.inPlaceRemoved).toBe(2);
    expect(result.addsApplied).toBe(2);
    // In-place deletes + adds: NO redaction (the scan pixels are never destroyed).
    expect(result.redactionTargetsCount).toBe(0);
    expect(result.redactionsApplied).toBe(0);

    // ── Text proof ───────────────────────────────────────────────────────────
    const afterRuns = await extractTextElements(result.bytes, 1);
    const visible = afterRuns.filter(
      (r) => r.style.renderingMode !== 3 && r.content.trim().length > 0
    );
    expect(visible.length).toBe(1);
    expect(visible[0]!.content).toBe(EDITED);
    expect(visible[0]!.style.renderingMode).toBe(0);
    expect(visible[0]!.bounds.height).toBeCloseTo(commit.fontSize, 1);

    // Edited text present exactly once; the edited line's old words are gone.
    const pageText = (await extractPlainText(result.bytes))[0]?.text ?? "";
    expect(pageText.split(EDITED).length - 1).toBe(1);
    expect(pageText).not.toContain("Delta");
    expect(pageText).not.toContain("Epsilon");

    // Other lines' Tr3 runs intact (content + invisible mode).
    const stillInvisible = afterRuns.filter((r) => r.style.renderingMode === 3);
    expect(stillInvisible.map((r) => r.content).sort()).toEqual(["Alpha", "Beta", "Eta", "Zeta"]);

    // ── Pixel proof ──────────────────────────────────────────────────────────
    const before = await renderRgba(searchable.bytes);
    const after = await renderRgba(result.bytes);
    expect(after.width).toBe(before.width);
    expect(after.height).toBe(before.height);

    const m = commit.maskBounds;
    const left = Math.floor(m.x * 2);
    const top = Math.floor(m.y * 2);
    const right = Math.ceil((m.x + m.width) * 2);
    const bottom = Math.ceil((m.y + m.height) * 2);

    let changedOutside = 0;
    let changedInside = 0;
    let whiteInside = 0;
    let darkInside = 0;
    for (let py = 0; py < before.height; py++) {
      for (let px = 0; px < before.width; px++) {
        const idx = (py * before.width + px) * 4;
        const inside = px >= left && px < right && py >= top && py < bottom;
        let diff = false;
        for (let c = 0; c < 4; c++) {
          if (before.rgba[idx + c] !== after.rgba[idx + c]) { diff = true; break; }
        }
        if (!inside) { if (diff) changedOutside++; continue; }
        if (diff) changedInside++;
        const lum =
          0.299 * after.rgba[idx]! + 0.587 * after.rgba[idx + 1]! + 0.114 * after.rgba[idx + 2]!;
        if (lum > 240) whiteInside++;
        else if (lum < 128) darkInside++;
      }
    }
    // ZERO pixel changed outside the line's mask bbox.
    expect(changedOutside).toBe(0);
    // Inside: the mask repainted the region (white) and real glyphs were drawn (dark).
    expect(changedInside).toBeGreaterThan(0);
    expect(whiteInside).toBeGreaterThan(50);
    expect(darkInside).toBeGreaterThan(20);

    // ── Legacy detector + mask element ───────────────────────────────────────
    const parsed = await parseDocument(result.bytes);
    const page = parsed.pages[0]!;
    expect(
      detectLegacyOcrOverlay({ pageWidth: PAGE_W, pageHeight: PAGE_H, elements: page.elements })
    ).toBe(false);

    const patch = page.elements.find(
      (el) =>
        el.type === "image" &&
        Math.abs(el.bounds.x - m.x) < 1 &&
        Math.abs(el.bounds.y - m.y) < 1 &&
        Math.abs(el.bounds.width - m.width) < 1 &&
        Math.abs(el.bounds.height - m.height) < 1,
    );
    expect(patch, "restored raster patch at the line bbox").toBeDefined();
  }, 180_000);
});

describe("generic Tr3 update — queue-poison regression (skip, never redact)", () => {
  it("a non-expressible Tr3 update is skipped with a warning; the valid batch op still applies; scan pixels untouched", async () => {
    const scanBytes = await buildScan(hoisted.words);
    const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
    const runs = await extractTextElements(searchable.bytes, 1);
    const delta = runs.find((r) => r.content === "Delta")!;
    const zeta = runs.find((r) => r.content === "Zeta")!;

    // Generic update `replaceText` cannot express (colour change) on a Tr3 run.
    // Throwing here would poison the editor's op queue: the op is kept and
    // replayed on every save, blocking even unrelated edits.
    const invalidUpdate = {
      action: "update",
      pageNumber: 1,
      element: {
        ...delta,
        content: "Hacked",
        style: { ...delta.style, color: "#ff0000" },
      },
      oldBounds: delta.bounds,
    };
    // Valid op in the SAME batch: lossless in-place delete of another Tr3 run.
    const validDelete = {
      action: "delete",
      pageNumber: 1,
      element: {
        type: "text",
        elementId: zeta.elementId,
        bounds: zeta.bounds,
        index: zeta.index,
        style: { renderingMode: 3 },
      },
    };

    const warnSpy = vi.spyOn(engineLogger, "warn").mockImplementation(() => {});
    try {
      const result = await applyOperations(
        searchable.bytes,
        [invalidUpdate, validDelete] as unknown as ElementOperation[]
      );

      // The batch RESOLVES (no throw → no queue poison) and never redacts.
      expect(result.redactionTargetsCount).toBe(0);
      expect(result.redactionsApplied).toBe(0);
      // The valid op applied; the skipped update produced no add/replace.
      expect(result.inPlaceRemoved).toBe(1);
      expect(result.inPlaceReplaced).toBe(0);
      expect(result.addsApplied).toBe(0);

      // The invisible target run is untouched: not edited, not made visible.
      const after = await extractTextElements(result.bytes, 1);
      const stillDelta = after.find((r) => r.content === "Delta");
      expect(stillDelta).toBeDefined();
      expect(stillDelta!.style.renderingMode).toBe(3);
      expect(after.find((r) => r.content === "Hacked")).toBeUndefined();
      // The valid delete took effect.
      expect(after.find((r) => r.content === "Zeta")).toBeUndefined();

      // Exactly one explicit engine warning for the skipped update.
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]![0]).toContain("invisible OCR");

      // Pixel proof: skipping the update + deleting an INVISIBLE run changes
      // nothing visually — the scan is byte-for-byte identical at raster level.
      const before = await renderRgba(searchable.bytes);
      const afterImg = await renderRgba(result.bytes);
      expect(afterImg.width).toBe(before.width);
      expect(afterImg.height).toBe(before.height);
      let changed = 0;
      for (let i = 0; i < before.rgba.length; i++) {
        if (before.rgba[i] !== afterImg.rgba[i]) changed++;
      }
      expect(changed).toBe(0);
    } finally {
      warnSpy.mockRestore();
    }
  }, 180_000);
});
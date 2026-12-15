/**
 * Fail-closed proof for the DELETE ops built by `buildOcrLineCommit`.
 *
 * The in-place pass must NEVER fall back to redact+add for an invisible OCR
 * (Tr3) delete — a redaction would destroy the scan pixels under the line.
 * The guard keys on `style.renderingMode === 3`; these tests prove every
 * escape hatch is closed for this tranche's deletes:
 *
 *   1. stale index (the run no longer resolves) — the delete op itself must
 *      carry the Tr3 metadata so the guard still recognises it;
 *   2. snapshot mismatch (the unified-index listing loses the text entries)
 *      with metadata-carrying deletes — same refusal;
 *   3. snapshot mismatch with the metadata STRIPPED — the engine snapshot run
 *      at the op's index reports Tr3, so the guard must still refuse;
 *   4. sanity: the unmodified commit still deletes in place, zero redaction.
 *
 * Fixture: the same synthetic scan + REAL WASM `makeSearchablePdf` as
 * `ocr-line-commit.test.ts` (OCR client stubbed with known word boxes).
 * The snapshot mismatch is simulated by wrapping `openDocument` so the
 * handle's `elements()` listing hides its text entries (the unified map
 * `textUnifiedFor` then has no counterpart for the run).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NativeOcrWord } from "../../src/ocr-engine";
import type { ElementOperation } from "../../src/render/apply-operations";

const hoisted = vi.hoisted(() => ({
  words: [
    { text: "Alpha", x: 144, y: 160, w: 110, h: 24, confidence: 0.9, model: "latin" },
    { text: "Beta", x: 264, y: 160, w: 90, h: 24, confidence: 0.9, model: "latin" },
    { text: "Delta", x: 144, y: 260, w: 110, h: 24, confidence: 0.9, model: "latin" },
    { text: "Epsilon", x: 264, y: 260, w: 140, h: 24, confidence: 0.9, model: "latin" },
  ] as NativeOcrWord[],
  hideTextFromElements: false,
}));

// Stub ONLY the OCR client; the WASM engine and geometry stay real.
vi.mock("../../src/ocr-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/ocr-engine")>();
  return { ...actual, getOcrWords: vi.fn(async () => hoisted.words) };
});

// Passthrough by default; when flagged, hide text entries from `elements()`
// so the text-relative → unified mapping finds no counterpart (snapshot mismatch).
vi.mock("../../src/engine/document-handle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/engine/document-handle")>();
  return {
    ...actual,
    openDocument: async (...args: Parameters<typeof actual.openDocument>) => {
      const handle = await actual.openDocument(...args);
      if (hoisted.hideTextFromElements) {
        const doc = handle._doc;
        const originalElements = doc.elements.bind(doc);
        doc.elements = (page: number) =>
          originalElements(page).filter((e) => e.kind !== "text");
      }
      return handle;
    },
  };
});

import { getEngine } from "../../src/wasm";
import { makeSearchablePdf } from "../../src/parse/ocr-searchable";
import { extractTextElements } from "../../src/parse/text-extractor";
import { applyOperations } from "../../src/render/apply-operations";
import { ocrWordToPdfBox, type OcrWordBox } from "../../src/parse/ocr-blocks";
import type { PdfPlacementContext } from "../../src/parse/ocr-searchable";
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
async function buildScan(words: NativeOcrWord[]): Promise<Uint8Array> {
  const giga = await getEngine();
  const seed = giga.open(giga.txtToPdf("seed"));
  seed.addPage(PAGE_W, PAGE_H, 1);
  seed.addRectangle(2, 0, 0, PAGE_W, PAGE_H, null, 0xffffff, 0, 1);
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

/** Searchable fixture + the commit for its FIRST line (Alpha + Beta). */
async function firstLineCommit() {
  const scanBytes = await buildScan(hoisted.words);
  const searchable = await makeSearchablePdf(scanBytes, { dpi: 144 });
  const runs = await extractTextElements(searchable.bytes, 1);
  const seed = runs.find((r) => r.content === "Alpha")!;
  const line = collectOcrLineRuns(runs, seed);
  const commit = buildOcrLineCommit(line, "Edited line one", { pageNumber: 1 });
  if (!commit.ok) throw new Error(`expected ok commit, got ${commit.reason}`);
  return { searchable, commit };
}

const GUARD = "Refusing destructive fallback for invisible OCR text";

beforeEach(() => {
  hoisted.hideTextFromElements = false;
});

describe("OCR line deletes — no destructive fallback possible", () => {
  it("stale delete indexes fail closed (metadata travels with the op)", async () => {
    const { searchable, commit } = await firstLineCommit();
    // Simulate a stale edit: every delete index points past the last run.
    const stale = commit.operations.map((op) =>
      op.action === "delete"
        ? {
            ...op,
            element: {
              ...op.element,
              index: (op.element as { index: number }).index + 1000,
            },
          }
        : op
    );
    await expect(
      applyOperations(searchable.bytes, stale as unknown as ElementOperation[])
    ).rejects.toThrow(GUARD);
  }, 120_000);

  it("snapshot mismatch fails closed for metadata-carrying deletes", async () => {
    const { searchable, commit } = await firstLineCommit();
    hoisted.hideTextFromElements = true;
    await expect(
      applyOperations(
        searchable.bytes,
        commit.operations as unknown as ElementOperation[]
      )
    ).rejects.toThrow(GUARD);
  }, 120_000);

  it("snapshot run detection fails closed even with the metadata stripped", async () => {
    const { searchable, commit } = await firstLineCommit();
    hoisted.hideTextFromElements = true;
    // Strip `style` from the deletes (legacy/opaque payload): the engine
    // snapshot run at the same index still reports Tr3 → must refuse.
    const stripped = commit.operations.map((op) => {
      if (op.action !== "delete") return op;
      const { style: _style, ...rest } = op.element as Record<string, unknown>;
      return { ...op, element: rest };
    });
    await expect(
      applyOperations(searchable.bytes, stripped as unknown as ElementOperation[])
    ).rejects.toThrow(GUARD);
  }, 120_000);

  it("sanity: the unmodified commit still deletes in place, zero redaction", async () => {
    const { searchable, commit } = await firstLineCommit();
    const result = await applyOperations(
      searchable.bytes,
      commit.operations as unknown as ElementOperation[]
    );
    expect(result.inPlaceRemoved).toBe(2);
    expect(result.redactionTargetsCount).toBe(0);
    expect(result.redactionsApplied).toBe(0);
    expect(result.addsApplied).toBe(2);
  }, 120_000);
});

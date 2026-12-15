import { describe, expect, it, vi } from "vitest";
import type { TextElement } from "@giga-pdf/types";
import { commitOcrLineEdit, remapOcrLineRuns } from "../ocr-line-commit";

function ocrRun(index: number): TextElement {
  return {
    elementId: `ocr-${index}`,
    type: "text",
    index,
    bounds: { x: 20, y: 30, width: 120, height: 14 },
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content: "Original scan line",
    style: {
      fontFamily: "Helvetica",
      fontSize: 12,
      color: "#000000",
      renderingMode: 3,
    },
  } as TextElement;
}

const prepared = new Blob(["prepared"], { type: "application/pdf" });
const modified = new Blob(["modified"], { type: "application/pdf" });

describe("commitOcrLineEdit", () => {
  it("flushes pending operations, applies the line, then adopts the returned bytes", async () => {
    const calls: string[] = [];
    const prepare = vi.fn(async () => {
      calls.push("prepare");
      return prepared;
    });
    const resolveLineRuns = vi.fn(async (file: Blob, runs: readonly TextElement[]) => {
      calls.push("resolve");
      expect(file).toBe(prepared);
      return runs.map((run) => ({ ...run, index: 9 }));
    });
    const apply = vi.fn(async (file: Blob, operations: unknown[]) => {
      calls.push("apply");
      expect(file).toBe(prepared);
      expect(operations.map((op) => (op as { action: string }).action)).toEqual([
        "delete",
        "add",
        "add",
      ]);
      expect((operations[0] as { element: { index: number } }).element.index).toBe(9);
      return modified;
    });
    const adopt = vi.fn(async (file: Blob) => {
      calls.push("adopt");
      expect(file).toBe(modified);
    });

    const result = await commitOcrLineEdit({
      lineRuns: [ocrRun(4)],
      newText: "Corrected line",
      pageNumber: 1,
      maskColor: "rgb(255, 255, 255)",
      prepare,
      resolveLineRuns,
      apply,
      adopt,
    });

    expect(result).toEqual({ ok: true, blob: modified });
    expect(calls).toEqual(["prepare", "resolve", "apply", "adopt"]);
  });

  it("never applies or adopts when the pending-operation flush fails", async () => {
    const apply = vi.fn();
    const adopt = vi.fn();

    await expect(
      commitOcrLineEdit({
        lineRuns: [ocrRun(4)],
        newText: "Corrected line",
        pageNumber: 1,
        prepare: async () => {
          throw new Error("pending bake failed");
        },
        resolveLineRuns: async (_file: Blob, runs: readonly TextElement[]) => runs,
        apply,
        adopt,
      }),
    ).rejects.toThrow("pending bake failed");
    expect(apply).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
  });

  it("never adopts partial bytes when applying the OCR line fails", async () => {
    const adopt = vi.fn();

    await expect(
      commitOcrLineEdit({
        lineRuns: [ocrRun(4)],
        newText: "Corrected line",
        pageNumber: 1,
        prepare: async () => prepared,
        resolveLineRuns: async (_file: Blob, runs: readonly TextElement[]) => runs,
        apply: async () => {
          throw new Error("line bake failed");
        },
        adopt,
      }),
    ).rejects.toThrow("line bake failed");
    expect(adopt).not.toHaveBeenCalled();
  });

  it("fails closed when fresh line resolution fails after the flush", async () => {
    const apply = vi.fn();
    const adopt = vi.fn();
    await expect(
      commitOcrLineEdit({
        lineRuns: [ocrRun(4)],
        newText: "Corrected line",
        pageNumber: 1,
        prepare: async () => prepared,
        resolveLineRuns: async () => {
          throw new Error("line changed during flush");
        },
        apply,
        adopt,
      }),
    ).rejects.toThrow("line changed during flush");
    expect(apply).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
  });

  it("returns an honest rejection without writing for unsupported text", async () => {
    const prepare = vi.fn(async () => prepared);
    const apply = vi.fn();
    const adopt = vi.fn();

    const result = await commitOcrLineEdit({
      lineRuns: [ocrRun(4)],
      newText: "ライン",
      pageNumber: 1,
      prepare,
      resolveLineRuns: async (_file: Blob, runs: readonly TextElement[]) => runs,
      apply,
      adopt,
    });

    expect(result).toEqual({ ok: false, reason: "non-latin-text" });
    expect(prepare).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
  });

  it("returns the dedicated multiline-text rejection without writing", async () => {
    const prepare = vi.fn(async () => prepared);
    const apply = vi.fn();
    const adopt = vi.fn();

    const result = await commitOcrLineEdit({
      lineRuns: [ocrRun(4)],
      newText: "two\nlines",
      pageNumber: 1,
      prepare,
      resolveLineRuns: async (_file: Blob, runs: readonly TextElement[]) => runs,
      apply,
      adopt,
    });

    expect(result).toEqual({ ok: false, reason: "multiline-text" });
    expect(prepare).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    expect(adopt).not.toHaveBeenCalled();
  });
});


describe("remapOcrLineRuns", () => {
  it("returns fresh engine indexes for the same content and geometry", () => {
    const original = ocrRun(4);
    const fresh = { ...ocrRun(9), elementId: original.elementId };
    expect(remapOcrLineRuns([fresh], [original])).toEqual([fresh]);
  });

  it("rejects a line whose content or geometry changed while preparing", () => {
    const original = ocrRun(4);
    expect(() => remapOcrLineRuns([], [original])).toThrow("OCR line changed");
    expect(() =>
      remapOcrLineRuns([{ ...ocrRun(9), content: "Different" }], [original]),
    ).toThrow("OCR line changed");
  });
});

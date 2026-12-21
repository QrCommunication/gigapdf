import type { ElementOperation } from "@giga-pdf/editor";
import type { Element, TextElement } from "@giga-pdf/types";
import {
  buildOcrLineCommit,
  isOcrInvisibleRun,
  type OcrLineCommitRejection,
  type OcrLineTextStyle,
} from "./ocr-line";

export interface CommitOcrLineEditOptions {
  lineRuns: readonly TextElement[];
  newText: string;
  pageNumber: number;
  pageRotation?: number;
  maskColor?: string;
  textColor?: string;
  textWidth?: number;
  rotation?: number;
  textStyle?: OcrLineTextStyle;
  /** Extension du masque mesurée sur l'encre réelle (identique à la session). */
  maskPad?: { left: number; top: number; right: number; bottom: number };
  prepare: () => Promise<Blob>;
  resolveLineRuns: (
    file: Blob,
    lineRuns: readonly TextElement[],
  ) => Promise<readonly TextElement[]>;
  apply: (file: Blob, operations: ElementOperation[]) => Promise<Blob>;
  adopt: (file: Blob) => void | Promise<void>;
}

export function remapOcrLineRuns(
  freshElements: readonly Element[],
  originalRuns: readonly TextElement[],
): TextElement[] {
  const available = freshElements.filter(isOcrInvisibleRun);
  const used = new Set<string>();
  return originalRuns.map((original) => {
    const fresh = available.find((candidate) => {
      if (used.has(candidate.elementId)) return false;
      if (candidate.content !== original.content) return false;
      return (["x", "y", "width", "height"] as const).every(
        (key) => Math.abs(candidate.bounds[key] - original.bounds[key]) <= 1.5,
      );
    });
    if (!fresh) {
      throw new Error("OCR line changed while pending edits were being prepared");
    }
    used.add(fresh.elementId);
    return fresh;
  });
}

export type CommitOcrLineEditResult =
  | { ok: true; blob: Blob }
  | { ok: false; reason: OcrLineCommitRejection };

export async function commitOcrLineEdit({
  lineRuns,
  newText,
  pageNumber,
  pageRotation,
  maskColor,
  textColor,
  textWidth,
  rotation,
  textStyle,
  maskPad,
  prepare,
  resolveLineRuns,
  apply,
  adopt,
}: CommitOcrLineEditOptions): Promise<CommitOcrLineEditResult> {
  const prepared = await prepare();
  const freshLineRuns = await resolveLineRuns(prepared, lineRuns);
  const commit = buildOcrLineCommit(freshLineRuns, newText, {
    pageNumber,
    ...(pageRotation !== undefined ? { pageRotation } : {}),
    ...(maskColor !== undefined ? { maskColor } : {}),
    ...(textColor !== undefined ? { textColor } : {}),
    ...(textWidth !== undefined ? { textWidth } : {}),
    ...(rotation !== undefined ? { rotation } : {}),
    ...(textStyle !== undefined ? { textStyle } : {}),
    ...(maskPad !== undefined ? { maskPad } : {}),
  });
  if (!commit.ok) return commit;

  const blob = await apply(prepared, commit.operations);
  await adopt(blob);
  return { ok: true, blob };
}

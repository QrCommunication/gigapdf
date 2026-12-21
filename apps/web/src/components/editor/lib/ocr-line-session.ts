import type { Canvas as FabricCanvas, FabricObject } from "fabric";
import type * as FabricNamespace from "fabric";
import type { ShapeElement, TextElement } from "@giga-pdf/types";
import {
  buildOcrLineCommit,
  OCR_LINE_FONT_FAMILY,
  type OcrLineCommitRejection,
  type OcrLineTextStyle,
} from "./ocr-line";

interface FabricObjectWithData extends FabricObject {
  data?: Record<string, unknown>;
}

export interface OcrLineMaskPad {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface OcrLineEditSessionData {
  lineRuns: readonly TextElement[];
  originalText: string;
  maskColor: string;
  textColor: string;
  pageNumber: number;
  pageRotation: number;
  rotation: number;
  textStyle: OcrLineTextStyle;
  replacementWidth?: number;
  /** Extension du masque mesurée sur l'encre réelle (partagée avec le commit). */
  maskPad?: OcrLineMaskPad;
}

interface RestoreInfo {
  members: Array<{ obj: FabricObject; index: number }>;
  mask: FabricObject;
}

const restoreInfo = new WeakMap<FabricObject, RestoreInfo>();

export type OcrLineEditSessionRejection =
  | OcrLineCommitRejection
  | "missing-member"
  | "font-loading"
  | "font-unavailable";

export type BeginOcrLineEditSessionResult =
  | { ok: true; session: FabricObject }
  | { ok: false; reason: OcrLineEditSessionRejection };

function joinRunContents(runs: readonly TextElement[]): string {
  let text = "";
  for (const run of runs) {
    const piece = run.content || "";
    if (!piece) continue;
    if (text && !/\s$/.test(text) && !/^\s/.test(piece)) text += " ";
    text += piece;
  }
  return text;
}

export function getOcrLineEditSessionData(
  obj: FabricObject,
): OcrLineEditSessionData | null {
  const data = (obj as FabricObjectWithData).data;
  if (data?.isOcrLineEditSession !== true) return null;
  const lineRuns = data.ocrLineRuns;
  if (!Array.isArray(lineRuns) || lineRuns.length === 0) return null;
  const storedStyle = data.ocrLineTextStyle as OcrLineTextStyle | undefined;
  return {
    lineRuns: lineRuns as TextElement[],
    originalText: String(data.ocrLineOriginalText ?? ""),
    maskColor: String(data.ocrLineMaskColor ?? "#ffffff"),
    textColor: String(data.ocrLineTextColor ?? "#000000"),
    pageNumber: Number(data.ocrLinePageNumber),
    pageRotation: Number(data.ocrLinePageRotation ?? 0),
    rotation: Number(data.ocrLineRotation ?? 0),
    textStyle: {
      fontFamily: storedStyle?.fontFamily ?? OCR_LINE_FONT_FAMILY,
      fontWeight: storedStyle?.fontWeight ?? "normal",
      fontStyle: storedStyle?.fontStyle ?? "normal",
    },
    ...(typeof data.ocrLineReplacementWidth === "number"
      ? { replacementWidth: data.ocrLineReplacementWidth }
      : {}),
    ...(data.ocrLineMaskPad
      ? { maskPad: data.ocrLineMaskPad as OcrLineMaskPad }
      : {}),
  };
}

export function beginOcrLineEditSession(
  canvas: FabricCanvas,
  fabricModule: typeof FabricNamespace,
  memberObj: FabricObject,
  lineRuns: readonly TextElement[],
  options: {
    pageNumber: number;
    pageRotation?: number;
    maskColor: string;
    textColor?: string;
    rotation?: number;
    textStyle?: OcrLineTextStyle;
    /** Extension du masque (points) mesurée sur l'encre réelle du raster. */
    maskPad?: OcrLineMaskPad;
  },
): BeginOcrLineEditSessionResult {
  const originalText = joinRunContents(lineRuns);
  const textColor =
    options.textColor ?? lineRuns[0]?.style.color ?? "#000000";
  const geometry = buildOcrLineCommit(lineRuns, originalText, {
    pageNumber: options.pageNumber,
    pageRotation: options.pageRotation ?? 0,
    maskColor: options.maskColor,
    textColor,
    ...(options.rotation !== undefined ? { rotation: options.rotation } : {}),
    ...(options.textStyle !== undefined ? { textStyle: options.textStyle } : {}),
    ...(options.maskPad ? { maskPad: options.maskPad } : {}),
  });
  if (!geometry.ok) return geometry;

  const memberIds = new Set(lineRuns.map((run) => run.elementId));
  const seedId = (memberObj as FabricObjectWithData).data?.elementId;
  if (typeof seedId !== "string" || !memberIds.has(seedId)) {
    return { ok: false, reason: "missing-member" };
  }
  const members: Array<{ obj: FabricObject; index: number }> = [];
  canvas.getObjects().forEach((obj, index) => {
    const elementId = (obj as FabricObjectWithData).data?.elementId;
    if (typeof elementId === "string" && memberIds.has(elementId)) {
      members.push({ obj, index });
    }
  });
  const coveredIds = new Set(
    members.map(
      ({ obj }) => (obj as FabricObjectWithData).data?.elementId,
    ),
  );
  if (coveredIds.size !== memberIds.size) {
    return { ok: false, reason: "missing-member" };
  }

  for (const { obj } of members) canvas.remove(obj);

  const maskOptions = {
    left: geometry.maskBounds.x,
    top: geometry.maskBounds.y,
    width: geometry.maskBounds.width,
    height: geometry.maskBounds.height,
    originX: "left" as const,
    originY: "top" as const,
    fill: options.maskColor,
    stroke: undefined,
    strokeWidth: 0,
    selectable: false,
    evented: false,
    hasControls: false,
    hasBorders: false,
    excludeFromExport: true,
  };
  const maskModel = geometry.operations.at(-2)!.element as ShapeElement;
  const mask = maskModel.geometry.pathData
    ? new fabricModule.Path(maskModel.geometry.pathData, maskOptions)
    : new fabricModule.Rect(maskOptions);
  (mask as FabricObjectWithData).data = { isOcrLineEditMask: true };
  canvas.add(mask);
  const backgroundIndex = canvas
    .getObjects()
    .findIndex(
      (obj) => (obj as FabricObjectWithData).data?.isPdfBackground === true,
    );
  canvas.moveObjectTo(mask, backgroundIndex >= 0 ? backgroundIndex + 1 : 0);

  const rotated = geometry.rotation !== 0;
  const textModel = geometry.operations.at(-1)!.element as TextElement;
  const session = new fabricModule.IText(originalText, {
    left: geometry.textBounds.x,
    top: rotated
      ? geometry.textBounds.y + geometry.fontSize * 1.251
      : geometry.textBounds.y,
    width: geometry.textBounds.width,
    originX: "left",
    originY: rotated ? "bottom" : "top",
    angle: geometry.rotation,
    fontSize: geometry.fontSize,
    fontFamily: textModel.style.fontFamily,
    fontWeight: textModel.style.fontWeight,
    fontStyle: textModel.style.fontStyle,
    fill: textColor,
    opacity: 1,
    textAlign: "left",
    lineHeight: 1.2,
    charSpacing: 0,
    editable: true,
    selectable: true,
    evented: true,
    hasControls: false,
    hasBorders: true,
    borderColor: "rgba(0, 100, 200, 0.75)",
    cursorColor: textColor,
    selectionColor: "rgba(0, 100, 200, 0.18)",
    excludeFromExport: true,
  });
  (session as FabricObjectWithData).data = {
    elementId: `ocr-session-${lineRuns[0]!.elementId}`,
    type: "text",
    isOcrLineEditSession: true,
    ocrLineRuns: lineRuns,
    ocrLineOriginalText: originalText,
    ocrLineMaskColor: options.maskColor,
    ocrLineTextColor: textColor,
    ocrLinePageNumber: options.pageNumber,
    ocrLinePageRotation: options.pageRotation ?? 0,
    ocrLineRotation: geometry.rotation,
    ocrLineTextStyle: {
      fontFamily: textModel.style.fontFamily,
      fontWeight: textModel.style.fontWeight,
      fontStyle: textModel.style.fontStyle,
    },
    ...(options.maskPad ? { ocrLineMaskPad: { ...options.maskPad } } : {}),
  };

  restoreInfo.set(session, { members, mask });
  canvas.add(session);
  canvas.setActiveObject(session);
  session.enterEditing();
  canvas.requestRenderAll();
  return { ok: true, session };
}

export function restoreOcrLineEditSession(
  canvas: FabricCanvas,
  session: FabricObject,
): boolean {
  const info = restoreInfo.get(session);
  if (!info) return false;
  restoreInfo.delete(session);
  // The session must still be live on THIS canvas. A canvas.clear()/loadPage
  // during the in-flight commit (bake adoption, page change) wipes it and
  // rebuilds fresh run objects — re-inserting the captured members would
  // duplicate every run of the line (or leak them onto another page).
  const sessionPresent = canvas.getObjects().includes(session);
  canvas.remove(session);
  canvas.remove(info.mask);
  if (!sessionPresent) {
    canvas.requestRenderAll();
    return false;
  }
  // Defense in depth for PARTIAL rebuilds (e.g. a font-driven overlay
  // re-render re-created some runs while the session survived): never
  // re-insert a member whose elementId is already back on the canvas.
  const presentIds = new Set<string>();
  for (const obj of canvas.getObjects()) {
    const elementId = (obj as FabricObjectWithData).data?.elementId;
    if (typeof elementId === "string") presentIds.add(elementId);
  }
  const insertAt = (
    canvas as unknown as {
      insertAt?: (index: number, ...objects: FabricObject[]) => void;
    }
  ).insertAt;
  for (const { obj, index } of [...info.members].sort(
    (a, b) => a.index - b.index,
  )) {
    if (canvas.getObjects().includes(obj)) continue;
    const elementId = (obj as FabricObjectWithData).data?.elementId;
    if (typeof elementId === "string" && presentIds.has(elementId)) continue;
    if (typeof insertAt === "function") {
      insertAt.call(canvas, Math.min(index, canvas.getObjects().length), obj);
    } else {
      canvas.add(obj);
    }
  }
  canvas.discardActiveObject();
  canvas.requestRenderAll();
  return true;
}

export function sealOcrLineEditSession(session: FabricObject): void {
  restoreInfo.delete(session);
  session.set({ editable: false, selectable: false, evented: false });
  (session as FabricObjectWithData).data = {
    ...(session as FabricObjectWithData).data,
    ocrLineSealed: true,
  };
  session.canvas?.requestRenderAll();
}

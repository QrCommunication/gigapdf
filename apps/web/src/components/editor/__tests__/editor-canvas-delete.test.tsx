import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { PageObject, TextElement } from "@giga-pdf/types";
import { EditorCanvas, type EditorCanvasHandle } from "../editor-canvas";
import { beginParagraphEditSession } from "../render-elements";
import { beginOcrLineEditSession } from "../lib/ocr-line-session";

interface FakeCanvas {
  _objects: FakeObject[];
  fire: (event: string, payload: unknown) => void;
  add: (...objects: FakeObject[]) => unknown;
  setActiveObject: (object: FakeObject) => unknown;
  [key: string]: unknown;
}

const createdCanvases: FakeCanvas[] = [];

class FakeObject {
  data?: Record<string, unknown>;
  canvas?: FakeCanvas;
  [key: string]: unknown;

  constructor(opts: Record<string, unknown> = {}) {
    Object.assign(this, opts);
  }

  set(patch: Record<string, unknown> | string, value?: unknown) {
    if (typeof patch === "string") this[patch] = value;
    else Object.assign(this, patch);
  }
}

class FakeText extends FakeObject {
  isEditing = false;
  textLines: string[] = [];

  constructor(public text: string, opts: Record<string, unknown> = {}) {
    super(opts);
    this.initDimensions();
  }

  initDimensions() {
    this.textLines = this.text.split("\n");
  }

  enterEditing() {
    this.isEditing = true;
  }

  exitEditing() {
    if (!this.isEditing) return;
    this.isEditing = false;
    this.canvas?.fire("text:editing:exited", { target: this });
  }
}

class FakeRect extends FakeObject {}
class Stub extends FakeObject {}

function createFakeCanvas(): FakeCanvas {
  const objects: FakeObject[] = [];
  const handlers = new Map<string, Array<(event: unknown) => void>>();
  let active: FakeObject | null = null;
  const lower = document.createElement("canvas");
  const base: Record<string, unknown> = {
    _objects: objects,
    lowerCanvasEl: lower,
    upperCanvasEl: undefined,
    selection: true,
    backgroundColor: "#ffffff",
    defaultCursor: "default",
    skipTargetFind: false,
    width: 600,
    height: 800,
    getObjects: () => [...objects],
    add: (...added: FakeObject[]) => {
      for (const obj of added) {
        obj.canvas = canvas;
        objects.push(obj);
      }
      return base;
    },
    insertAt: (index: number, ...inserted: FakeObject[]) => {
      for (const obj of inserted) obj.canvas = canvas;
      objects.splice(index, 0, ...inserted);
      return base;
    },
    remove: (...removed: FakeObject[]) => {
      for (const obj of removed) {
        const index = objects.indexOf(obj);
        if (index < 0) continue;
        objects.splice(index, 1);
        if (active === obj) {
          const text = obj as FakeText;
          if (text.isEditing) text.exitEditing();
          active = null;
        }
        obj.canvas = undefined;
        canvas.fire("object:removed", { target: obj });
      }
      return base;
    },
    clear: () => {
      objects.length = 0;
      active = null;
    },
    contains: () => false,
    getZoom: () => 1,
    setZoom: () => base,
    setViewportTransform: () => base,
    setDimensions: () => base,
    requestRenderAll: () => {},
    renderAll: () => {},
    toObject: () => ({ version: "test", objects: [] }),
    toJSON: () => ({ version: "test", objects: [] }),
    on: (event: string, handler: (event: unknown) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return base;
    },
    off: (event?: string) => {
      if (event) handlers.delete(event);
      else handlers.clear();
      return base;
    },
    fire: (event: string, payload: unknown) => {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
      return base;
    },
    getActiveObject: () => active,
    getActiveObjects: () => (active ? [active] : []),
    setActiveObject: (obj: FakeObject) => {
      active = obj;
      return base;
    },
    discardActiveObject: () => {
      if (active) {
        const text = active as FakeText;
        if (text.isEditing) text.exitEditing();
        active = null;
      }
      return base;
    },
    dispose: () => Promise.resolve(),
    getElement: () => lower,
    getContext: () => lower.getContext("2d"),
  };
  const canvas = new Proxy(base, {
    get(target, property) {
      if (typeof property === "symbol") return target[property as unknown as string];
      if (property in target) return target[property];
      if (property === "then") return undefined;
      return () => base;
    },
    set(target, property, value) {
      target[property as string] = value;
      return true;
    },
  }) as unknown as FakeCanvas;
  return canvas;
}

class FakeCanvasCtor {
  constructor() {
    const canvas = createFakeCanvas();
    createdCanvases.push(canvas);
    return canvas as unknown as FakeCanvasCtor;
  }
}

vi.mock("fabric", () => ({
  Canvas: FakeCanvasCtor,
  Rect: FakeRect,
  Circle: Stub,
  Ellipse: Stub,
  Triangle: Stub,
  Line: Stub,
  IText: FakeText,
  Textbox: FakeText,
  Group: Stub,
  FabricText: FakeText,
  FabricImage: Stub,
  Polyline: Stub,
  ActiveSelection: Stub,
  Path: Stub,
  Polygon: Stub,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@giga-pdf/canvas", () => ({ PDFRenderer: class {} }));

const PAGE = {
  pageId: "page-1",
  pageNumber: 1,
  dimensions: { width: 600, height: 800, rotation: 0 },
  elements: [],
} as unknown as PageObject;

beforeEach(() => {
  createdCanvases.length = 0;
});
afterEach(cleanup);

async function mountAndReady() {
  const onElementModified = vi.fn();
  const onElementRemoved = vi.fn();
  const onRedactionMarksChanged = vi.fn();
  let handle: EditorCanvasHandle | null = null;
  render(
    <EditorCanvas
      page={PAGE}
      documentId={null}
      tool="select"
      zoom={1}
      onElementModified={onElementModified}
      onElementRemoved={onElementRemoved}
      onRedactionMarksChanged={onRedactionMarksChanged}
      onCanvasReady={(value) => {
        handle = value;
      }}
    />,
  );
  await waitFor(() => expect(createdCanvases.length).toBeGreaterThan(0));
  await waitFor(() => expect(handle).not.toBeNull());
  await act(async () => {
    await Promise.resolve();
  });
  return {
    canvas: createdCanvases.at(-1)!,
    onElementModified,
    onElementRemoved,
    onRedactionMarksChanged,
    getHandle: () => handle as EditorCanvasHandle,
  };
}

function shape(elementId: string, left: number, top: number): FakeRect {
  return new FakeRect({
    type: "rect",
    data: { elementId },
    left,
    top,
    width: 50,
    height: 40,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    skewX: 0,
    skewY: 0,
    selectable: true,
    visible: true,
    opacity: 1,
    fill: "#ff0000",
    stroke: "#000000",
    strokeWidth: 1,
  });
}

function textRun(elementId: string, content: string, y: number, index: number): TextElement {
  return {
    elementId,
    type: "text",
    index,
    bounds: { x: 20, y, width: 120, height: 14 },
    transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
    layerId: null,
    locked: false,
    visible: true,
    content,
    style: {
      fontFamily: "Helvetica",
      fontSize: 12,
      color: "#000000",
    },
  } as TextElement;
}

describe("EditorCanvas deleteSelected", () => {
  it("removes only the target, keeps neighbour coordinates and notifies once", async () => {
    const { canvas, onElementModified, onElementRemoved, getHandle } = await mountAndReady();
    const target = shape("target", 10, 20);
    const neighbour = shape("neighbour", 200, 300);
    canvas.add(target, neighbour);
    canvas.setActiveObject(target);

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([neighbour]);
    expect(neighbour.left).toBe(200);
    expect(neighbour.top).toBe(300);
    expect(onElementRemoved.mock.calls.map(([id]) => id)).toEqual(["target"]);
    expect(onElementModified).not.toHaveBeenCalled();
  });

  it("does not restore paragraph runs while Fabric deselects the deleted edit session", async () => {
    const { canvas, onElementModified, onElementRemoved, getHandle } = await mountAndReady();
    const first = textRun("paragraph-a", "First line", 30, 4);
    const second = textRun("paragraph-b", "Second line", 50, 5);
    const descriptor = {
      groupId: "pg:paragraph-a",
      lines: [[first], [second]],
      align: "left",
      lineHeightMultiple: 1.2,
    };
    const member = new FakeText(first.content, {
      type: "i-text",
      left: first.bounds.x,
      top: first.bounds.y,
      width: first.bounds.width,
      height: first.bounds.height,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fontSize: 12,
      fontFamily: "Helvetica",
      fill: "#000000",
      selectable: true,
      visible: true,
      data: {
        elementId: first.elementId,
        type: "text",
        index: first.index,
        paragraphGroupId: descriptor.groupId,
        paragraphGroup: descriptor,
        paragraphSessionable: true,
      },
    });
    const neighbour = shape("neighbour", 200, 300);
    canvas.add(member, neighbour);
    const session = beginParagraphEditSession(
      canvas as never,
      { Textbox: FakeText } as never,
      member as never,
    ) as unknown as FakeText;
    expect(session).not.toBeNull();
    onElementRemoved.mockClear();

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([neighbour]);
    expect(neighbour.left).toBe(200);
    expect(neighbour.top).toBe(300);
    expect(onElementRemoved.mock.calls.map(([id]) => id)).toEqual([
      "paragraph-a",
      "paragraph-b",
    ]);
    expect(onElementModified).not.toHaveBeenCalled();
  });

  it("removes an OCR edit session and its mask without restoring the scanned run", async () => {
    const { canvas, onElementModified, onElementRemoved, getHandle } = await mountAndReady();
    const run = {
      ...textRun("ocr-run", "Scanned line", 30, 7),
      style: {
        fontFamily: "Helvetica",
        fontSize: 12,
        color: "#000000",
        renderingMode: 3,
      },
    } as TextElement;
    const member = new FakeText(run.content, {
      type: "i-text",
      left: run.bounds.x,
      top: run.bounds.y,
      width: run.bounds.width,
      height: run.bounds.height,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fontSize: 12,
      fontFamily: "Helvetica",
      fill: "#000000",
      selectable: true,
      visible: true,
      data: {
        elementId: run.elementId,
        type: "text",
        index: run.index,
        isOcrInvisible: true,
      },
    });
    const neighbour = shape("neighbour", 200, 300);
    canvas.add(member, neighbour);
    const result = beginOcrLineEditSession(
      canvas as never,
      { IText: FakeText, Rect: FakeRect, Path: Stub } as never,
      member as never,
      [run],
      { pageNumber: 1, maskColor: "#ffffff" },
    );
    expect(result.ok).toBe(true);
    onElementRemoved.mockClear();

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([neighbour]);
    expect(neighbour.left).toBe(200);
    expect(neighbour.top).toBe(300);
    expect(onElementRemoved.mock.calls.map(([id]) => id)).toEqual(["ocr-run"]);
    expect(onElementModified).not.toHaveBeenCalled();
  });

  it("keeps the redaction marker count in sync without emitting an element deletion", async () => {
    const {
      canvas,
      onElementRemoved,
      onRedactionMarksChanged,
      getHandle,
    } = await mountAndReady();
    const target = shape("redaction-a", 10, 20);
    target.data = { redactionMark: true };
    const remaining = shape("redaction-b", 200, 300);
    remaining.data = { redactionMark: true };
    canvas.add(target, remaining);
    canvas.setActiveObject(target);

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([remaining]);
    expect(onRedactionMarksChanged).toHaveBeenCalledWith(1);
    expect(onElementRemoved).not.toHaveBeenCalled();
  });
});

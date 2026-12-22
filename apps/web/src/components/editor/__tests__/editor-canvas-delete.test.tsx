import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { PageObject, TextElement } from "@giga-pdf/types";
import { EditorCanvas, type EditorCanvasHandle } from "../editor-canvas";
import {
  attachShapeStyleReveal,
  beginParagraphEditSession,
} from "../render-elements";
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
    moveObjectTo: (object: FakeObject, index: number) => {
      const from = objects.indexOf(object);
      if (from < 0) return base;
      objects.splice(from, 1);
      objects.splice(Math.max(0, Math.min(index, objects.length)), 0, object);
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

async function mountAndReady(page: PageObject = PAGE) {
  const onElementModified = vi.fn();
  const onElementRemoved = vi.fn();
  const onRedactionMarksChanged = vi.fn();
  let handle: EditorCanvasHandle | null = null;
  render(
    <EditorCanvas
      page={page}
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

function parsedImage(elementId: string, left: number, top: number): FakeObject {
  return new FakeObject({
    type: "image",
    data: {
      elementId,
      type: "image",
      index: 3,
      isTransparentImageOverlay: true,
      originalOpacity: 1,
    },
    left,
    top,
    width: 50,
    height: 40,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    originX: "left",
    originY: "top",
    selectable: true,
    visible: true,
    opacity: 0,
  });
}

function parsedShape(elementId: string, left: number, top: number): FakeRect {
  const obj = shape(elementId, left, top);
  obj.data = { elementId, type: "shape", index: 7 };
  return obj;
}

const SHAPE_PAGE = {
  pageId: "page-shape",
  pageNumber: 1,
  dimensions: { width: 600, height: 800, rotation: 0 },
  elements: [
    {
      elementId: "shape-1",
      type: "shape",
      index: 7,
      shapeType: "rectangle",
      bounds: { x: 30, y: 40, width: 50, height: 40 },
      transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
      layerId: null,
      locked: false,
      visible: true,
      style: { fillColor: "#ff0000", strokeColor: "#000000", strokeWidth: 2 },
    },
    {
      elementId: "shape-2",
      type: "shape",
      index: 8,
      shapeType: "rectangle",
      bounds: { x: 200, y: 300, width: 60, height: 30 },
      transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
      layerId: null,
      locked: false,
      visible: true,
      style: { fillColor: "#00ff00", strokeColor: "#000000", strokeWidth: 1 },
    },
  ],
} as unknown as PageObject;

describe("EditorCanvas raster-truth moves", () => {
  it("masks the original raster zone and promotes the overlay when a parsed shape is moved", async () => {
    const { canvas } = await mountAndReady(SHAPE_PAGE);
    const obj = canvas._objects.find(
      (candidate) =>
        (candidate.data as { elementId?: string } | undefined)?.elementId ===
        "shape-1",
    );
    expect(obj).toBeDefined();
    // Overlay transparent en vue : le raster montre la forme d'origine.
    expect(obj!.fill).toBe("transparent");

    obj!.set({ left: 300, top: 400 });
    await act(async () => {
      canvas.fire("object:modified", { target: obj });
    });

    // 1. La zone d'origine du raster est couverte (l'élément ne « revient » pas).
    const tombstone = canvas._objects.find(
      (candidate) =>
        (candidate.data as { isRasterTombstone?: boolean } | undefined)
          ?.isRasterTombstone === true,
    );
    expect(tombstone).toBeDefined();
    expect(tombstone!.left).toBe(29);
    expect(tombstone!.top).toBe(39);
    expect(tombstone!.width).toBe(52);
    expect(tombstone!.height).toBe(42);

    // 2. L'overlay devient la vérité visible, à sa NOUVELLE position.
    expect(obj!.fill).toBe("#ff0000");
    expect(obj!.stroke).toBe("#000000");
    expect(
      (obj!.data as { promotedToOverlay?: boolean }).promotedToOverlay,
    ).toBe(true);
  });

  it("promotes the overlay and masks the raster zone on a properties-panel update", async () => {
    const { canvas, getHandle } = await mountAndReady(SHAPE_PAGE);
    const moved = {
      ...(SHAPE_PAGE.elements[0] as unknown as Record<string, unknown>),
      bounds: { x: 300, y: 400, width: 50, height: 40 },
    } as unknown as PageObject["elements"][number];

    await act(async () => {
      getHandle().applyLocalElementUpdate(moved);
      await Promise.resolve();
      await Promise.resolve();
    });

    const tombstone = canvas._objects.find(
      (candidate) =>
        (candidate.data as { isRasterTombstone?: boolean } | undefined)
          ?.isRasterTombstone === true,
    );
    expect(tombstone).toBeDefined();
    expect(tombstone!.left).toBe(29);
    expect(tombstone!.top).toBe(39);

    const recreated = canvas._objects.find(
      (candidate) =>
        (candidate.data as { elementId?: string } | undefined)?.elementId ===
          "shape-1" &&
        (candidate.data as { isRasterTombstone?: boolean } | undefined)
          ?.isRasterTombstone !== true,
    );
    expect(recreated).toBeDefined();
    expect(recreated!.fill).toBe("#ff0000");
    expect(
      (recreated!.data as { promotedToOverlay?: boolean }).promotedToOverlay,
    ).toBe(true);

    // Z-order préservé : un élément re-créé ne doit pas passer AU-DESSUS de
    // ceux qui étaient déjà au-dessus de lui (sinon un fond de section
    // promu recouvrirait le texte).
    const above = canvas._objects.find(
      (candidate) =>
        (candidate.data as { elementId?: string } | undefined)?.elementId ===
        "shape-2",
    );
    expect(above).toBeDefined();
    expect(canvas._objects.indexOf(recreated!)).toBeLessThan(
      canvas._objects.indexOf(above!),
    );
  });

  it("keeps raster tombstones just above the background when the overlay re-renders", async () => {
    const { canvas, getHandle } = await mountAndReady(SHAPE_PAGE);
    const shapeOne = canvas._objects.find(
      (candidate) =>
        (candidate.data as { elementId?: string } | undefined)?.elementId ===
        "shape-1",
    );
    shapeOne!.set({ left: 300, top: 400 });
    await act(async () => {
      canvas.fire("object:modified", { target: shapeOne });
    });
    const tombstone = canvas._objects.find(
      (candidate) =>
        (candidate.data as { isRasterTombstone?: boolean } | undefined)
          ?.isRasterTombstone === true,
    );
    expect(tombstone).toBeDefined();

    // Un re-render d'overlay (update distant) re-trie la pile : le tombstone
    // doit rester SOUS les overlays, sinon il les recouvre.
    await act(async () => {
      getHandle().applyRemoteElementUpdate(SHAPE_PAGE.elements[1]!);
      await Promise.resolve();
      await Promise.resolve();
    });

    const overlay = canvas._objects.findIndex(
      (candidate) =>
        (candidate.data as { elementId?: string } | undefined)?.elementId ===
          "shape-2" &&
        (candidate.data as { isRasterTombstone?: boolean } | undefined)
          ?.isRasterTombstone !== true,
    );
    expect(overlay).toBeGreaterThanOrEqual(0);
    expect(canvas._objects.indexOf(tombstone!)).toBeLessThan(overlay);
  });

  it("never re-hides a promoted overlay on deselection", async () => {
    const { canvas } = await mountAndReady();
    attachShapeStyleReveal(canvas as never);
    const image = parsedImage("img-1", 10, 20);
    image.set({ opacity: 1 });
    image.data = { ...image.data, promotedToOverlay: true };
    canvas.add(image);

    await act(async () => {
      canvas.fire("selection:created", { selected: [image] });
      canvas.fire("selection:cleared", {});
    });

    expect(image.opacity).toBe(1);
  });
});

describe("EditorCanvas deleteSelected", () => {
  it("paints a raster tombstone over a deleted parsed image so the background stops showing it", async () => {
    const { canvas, onElementRemoved, getHandle } = await mountAndReady();
    const image = parsedImage("img-1", 10, 20);
    const neighbour = shape("neighbour", 200, 300);
    canvas.add(image, neighbour);
    canvas.setActiveObject(image);

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(onElementRemoved.mock.calls.map(([id]) => id)).toEqual(["img-1"]);
    const tombstone = canvas._objects.find(
      (obj) => (obj.data as { isRasterTombstone?: boolean } | undefined)?.isRasterTombstone === true,
    );
    expect(tombstone).toBeDefined();
    expect((tombstone!.data as { elementId?: string }).elementId).toBe("img-1");
    // Couvre la bbox d'origine (+1px de garde anti-aliasing).
    expect(tombstone!.left).toBe(9);
    expect(tombstone!.top).toBe(19);
    expect(tombstone!.width).toBe(52);
    expect(tombstone!.height).toBe(42);
    // Jamais sélectionnable ni exporté : ce n'est pas un élément du scene graph.
    expect(tombstone!.selectable).toBe(false);
    expect(tombstone!.evented).toBe(false);
    expect(tombstone!.excludeFromExport).toBe(true);
    expect(canvas._objects).toContain(neighbour);
    expect(neighbour.left).toBe(200);
    expect(neighbour.top).toBe(300);
  });

  it("paints a raster tombstone over a deleted parsed shape", async () => {
    const { canvas, getHandle } = await mountAndReady();
    const target = parsedShape("shape-1", 30, 40);
    canvas.add(target);
    canvas.setActiveObject(target);

    await act(async () => {
      getHandle().deleteSelected();
    });

    const tombstone = canvas._objects.find(
      (obj) => (obj.data as { isRasterTombstone?: boolean } | undefined)?.isRasterTombstone === true,
    );
    expect(tombstone).toBeDefined();
    expect((tombstone!.data as { elementId?: string }).elementId).toBe("shape-1");
  });

  it("does not paint a tombstone for a newly added element (not baked in the raster)", async () => {
    const { canvas, getHandle } = await mountAndReady();
    const added = shape("added-1", 10, 20);
    canvas.add(added);
    canvas.setActiveObject(added);

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([]);
  });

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

  it("removes every segment object of a deleted run, not only the selected one", async () => {
    // A `TJ`-positioned run (a justified line, a legal footer, a table row) is
    // painted as ONE IText per fragment, and every fragment carries the run's
    // elementId. Removing only the selected fragment left its siblings on the
    // canvas while the store dropped the whole run — the text looked like it had
    // merely moved, and only the export was correct.
    const { canvas, onElementRemoved, getHandle } = await mountAndReady();
    const first = shape("run-1", 10, 20);
    first.data = { elementId: "run-1", type: "text" };
    const second = shape("run-1", 120, 20);
    second.data = { elementId: "run-1", type: "text" };
    canvas.add(first, second);
    canvas.setActiveObject(first);

    await act(async () => {
      getHandle().deleteSelected();
    });

    expect(canvas._objects).toEqual([]);
    expect(onElementRemoved.mock.calls.map(([id]) => id)).toEqual(["run-1"]);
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

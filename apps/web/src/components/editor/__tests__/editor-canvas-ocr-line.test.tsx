import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { PageObject, TextElement } from "@giga-pdf/types";
import {
  EditorCanvas,
  __clearPdfDocumentCacheForTests,
  type EditorCanvasHandle,
} from "../editor-canvas";
import { ensureOcrLineFontLoaded } from "../lib/ocr-line-font";

interface FakeCanvas {
  _objects: FakeObject[];
  fire: (event: string, payload: unknown) => void;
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
  constructor(public text: string, opts: Record<string, unknown>) {
    super(opts);
  }
  override set(patch: Record<string, unknown> | string, value?: unknown) {
    if (typeof patch === "object" && typeof patch.text === "string") {
      this.text = patch.text;
    }
    super.set(patch, value);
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
class FakePath extends FakeObject {
  constructor(public path: string, opts: Record<string, unknown>) {
    super(opts);
  }
}
class Stub extends FakeObject {}

/** FabricImage stand-in that keeps the raster version blitted by loadPage. */
class FakeFabricImage extends FakeObject {
  rasterVersion: number | null = null;
  constructor(source?: unknown, opts: Record<string, unknown> = {}) {
    super(opts);
    const off = source as { __rasterVersion?: number } | undefined;
    this.rasterVersion = off?.__rasterVersion ?? null;
  }
  static fromURL = async () => new FakeFabricImage();
}

function createFakeCanvas(): FakeCanvas {
  const objects: FakeObject[] = [];
  const handlers = new Map<string, Array<(event: unknown) => void>>();
  let active: FakeObject | null = null;
  const lower = document.createElement("canvas");
  // Faithful Fabric contract: canvas.toObject EXCLUDES objects flagged
  // excludeFromExport (the OCR session IText + its mask are flagged).
  const serialize = () => ({
    version: "test",
    objects: objects
      .filter((obj) => obj.excludeFromExport !== true)
      .map((obj) => ({
        data: obj.data,
        text: (obj as FakeText).text,
        rasterVersion: obj.rasterVersion,
        excludeFromExport: obj.excludeFromExport,
      })),
  });
  const base: Record<string, unknown> = {
    _objects: objects,
    lowerCanvasEl: lower,
    upperCanvasEl: document.createElement("canvas"),
    findTarget: () => null,
    selection: true,
    backgroundColor: "#ffffff",
    defaultCursor: "default",
    skipTargetFind: false,
    width: 600,
    height: 800,
    getObjects: () => objects,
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
        if (index >= 0) objects.splice(index, 1);
      }
      return base;
    },
    moveObjectTo: (obj: FakeObject, index: number) => {
      const current = objects.indexOf(obj);
      if (current >= 0) {
        objects.splice(current, 1);
        objects.splice(index, 0, obj);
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
    toObject: serialize,
    toJSON: serialize,
    // loadFromJSON rebuilds the scene from the snapshot asynchronously.
    loadFromJSON: async (json: { objects?: Array<Record<string, unknown>> }) => {
      objects.length = 0;
      active = null;
      for (const serialized of json.objects ?? []) {
        const obj = new FakeObject();
        Object.assign(obj, serialized);
        obj.canvas = canvas;
        objects.push(obj);
      }
      return base;
    },
    on: (event: string, handler: (event: unknown) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return base;
    },
    off: (event?: string, handler?: (event: unknown) => void) => {
      if (!event) handlers.clear();
      else if (!handler) handlers.delete(event);
      else {
        const list = handlers.get(event) ?? [];
        handlers.set(event, list.filter((item) => item !== handler));
      }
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
      active = null;
      return base;
    },
    dispose: () => Promise.resolve(),
    getElement: () => lower,
    getContext: () => lower.getContext("2d"),
  };
  const canvas = new Proxy(base, {
    get(target, property) {
      if (typeof property === "symbol") {
        return target[property as unknown as string];
      }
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
  FabricImage: FakeFabricImage,
  Polyline: Stub,
  ActiveSelection: Stub,
  Path: FakePath,
  Polygon: Stub,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
// Versioned raster: the first byte of the loaded PDF bytes becomes the first
// RGBA pixel, blitted onto the background via putImageData — lets the test
// tell the pre-bake raster (v1) from the baked one (v2) after loadPage.
vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    private bytes = new Uint8Array();
    async loadDocument(buffer: ArrayBuffer) {
      this.bytes = new Uint8Array(buffer);
    }
    renderPageToRgba() {
      return {
        rgba: new Uint8Array([this.bytes[0] ?? 0, 0, 0, 255]),
        width: 1,
        height: 1,
      };
    }
    async renderPageToDataURL() {
      return "x".repeat(120);
    }
    dispose() {}
  },
}));
vi.mock("../lib/ocr-line-font", () => ({
  ensureOcrLineFontLoaded: vi.fn(async () => true),
  __resetOcrLineFontForTests: vi.fn(),
}));

const RUN = {
  elementId: "ocr-a",
  type: "text",
  index: 2,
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

const RUN2 = {
  ...RUN,
  elementId: "ocr-b",
  index: 3,
  bounds: { x: 20, y: 100, width: 120, height: 14 },
  content: "Second scan line",
} as TextElement;

const PAGE = {
  pageId: "page-1",
  pageNumber: 1,
  dimensions: { width: 600, height: 800, rotation: 0 },
  elements: [RUN, RUN2],
} as unknown as PageObject;

function invisibleMember(): FakeText {
  const obj = new FakeText(RUN.content, {
    // Fabric's stable type tag — handleTextEditingEntered gates on it.
    type: "i-text",
    left: 20,
    top: 44,
    width: 120,
    height: 14,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    skewX: 0,
    skewY: 0,
    selectable: true,
    visible: true,
    editable: true,
    opacity: 0,
    fill: "#000000",
    fontSize: 12,
    fontFamily: "Helvetica",
  });
  obj.data = {
    elementId: RUN.elementId,
    type: "text",
    index: RUN.index,
    isOcrInvisible: true,
    renderingMode: 3,
    _bgSample: "rgb(248, 248, 248)",
  };
  return obj;
}

beforeEach(() => {
  createdCanvases.length = 0;
  vi.mocked(ensureOcrLineFontLoaded).mockImplementation(async () => true);
  // jsdom has no 2D context: give putImageData a faithful-enough behaviour
  // (stamp the raster version on the offscreen canvas FabricImage wraps).
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement, kind: string) {
      if (kind !== "2d") return null;
      const el = this;
      return {
        canvas: el,
        putImageData(image: { data: Uint8ClampedArray }) {
          (el as unknown as { __rasterVersion: number }).__rasterVersion =
            image.data[0] ?? 0;
        },
        getImageData: () => ({
          data: new Uint8ClampedArray([255, 255, 255, 255]),
        }),
      } as unknown as CanvasRenderingContext2D;
    },
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
});
afterEach(async () => {
  cleanup();
  await __clearPdfDocumentCacheForTests();
});

async function mount(
  commit: ((newText: string, session: unknown) => Promise<void>) | null,
  mode: "fabric" | "native" = "fabric",
  extras: {
    onOcrLineEditRejected?: (reason: string) => void;
    page?: PageObject;
    /** Skip the opening double-click (rejection-path tests drive it themselves). */
    noOpen?: boolean;
  } = {},
) {
  const onElementAdded = vi.fn();
  const onElementModified = vi.fn();
  const onElementRemoved = vi.fn();
  let handle: EditorCanvasHandle | null = null;
  const { page = PAGE, noOpen = false, ...rest } = extras;
  render(
    <EditorCanvas
      page={page}
      documentId={null}
      tool="select"
      zoom={1}
      {...(commit ? { onOcrLineEditCommit: commit } : {})}
      onElementAdded={onElementAdded}
      onElementModified={onElementModified}
      onElementRemoved={onElementRemoved}
      onCanvasReady={(h) => {
        handle = h;
      }}
      {...rest}
    />,
  );
  await waitFor(() => expect(createdCanvases.length).toBeGreaterThan(0));
  await act(async () => {
    await Promise.resolve();
  });
  const canvas = createdCanvases.at(-1)!;
  canvas._objects.length = 0;
  const original = invisibleMember();
  await act(async () => {
    (canvas.add as (obj: FakeObject) => void)(original);
    if (!noOpen) {
      if (mode === "native") {
        original.data!.isRunSegment = true;
        canvas.findTarget = () => ({ target: original });
        (canvas.upperCanvasEl as HTMLCanvasElement).dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true }),
        );
      } else {
        canvas.fire("mouse:dblclick", { target: original, e: {} });
      }
    }
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  return {
    canvas,
    original,
    onElementAdded,
    onElementModified,
    onElementRemoved,
    getHandle: () => handle as EditorCanvasHandle | null,
  };
}

function activeObjectOf(canvas: FakeCanvas): unknown {
  return (canvas.getActiveObject as () => unknown)();
}

/** Enter Fabric inline editing on a member the way a real double-click does. */
async function enterMemberEditing(canvas: FakeCanvas, member: FakeText) {
  await act(async () => {
    (canvas.setActiveObject as (obj: FakeObject) => void)(member);
    member.enterEditing();
    canvas.fire("text:editing:entered", { target: member });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function secondLineMember(): FakeText {
  const obj = new FakeText(RUN2.content, {
    left: 20,
    top: 114,
    width: 120,
    height: 14,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    selectable: true,
    visible: true,
    editable: true,
    opacity: 0,
    fill: "#000000",
    fontSize: 12,
    fontFamily: "Helvetica",
  });
  obj.data = {
    elementId: RUN2.elementId,
    type: "text",
    index: RUN2.index,
    isOcrInvisible: true,
    renderingMode: 3,
    _bgSample: "rgb(248, 248, 248)",
  };
  return obj;
}

function sessionOf(canvas: FakeCanvas): FakeText {
  const session = canvas._objects.find(
    (obj) => obj.data?.isOcrLineEditSession === true,
  );
  expect(session).toBeInstanceOf(FakeText);
  return session as FakeText;
}

describe("EditorCanvas OCR line editing", () => {
  it("opens a visible line session on double-click and Escape restores without any write", async () => {
    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas, original, onElementAdded, onElementModified, onElementRemoved } =
      await mount(commit);
    const session = sessionOf(canvas);
    expect(session.text).toBe(RUN.content);
    expect(session.opacity).toBe(1);
    expect(canvas._objects).not.toContain(original);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await Promise.resolve();
    });

    expect(commit).not.toHaveBeenCalled();
    expect(onElementAdded).not.toHaveBeenCalled();
    expect(onElementModified).not.toHaveBeenCalled();
    expect(onElementRemoved).not.toHaveBeenCalled();
    expect(canvas._objects).toContain(original);
    expect(canvas._objects.some((obj) => obj.data?.isOcrLineEditMask)).toBe(false);
  });

  it("opens a segmented OCR line from the native DOM double-click event", async () => {
    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas } = await mount(commit, "native");
    const session = sessionOf(canvas);
    expect(session.text).toBe(RUN.content);
    expect(session.data?.isOcrLineEditSession).toBe(true);
  });

  it("commits changed text through the dedicated OCR callback, never generic updates", async () => {
    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas, onElementAdded, onElementModified, onElementRemoved } =
      await mount(commit);
    const session = sessionOf(canvas);
    session.text = "Corrected line";

    await act(async () => {
      session.exitEditing();
      await Promise.resolve();
    });

    await waitFor(() => expect(commit).toHaveBeenCalledOnce());
    await waitFor(() => expect(session.editable).toBe(false));
    expect(session.selectable).toBe(false);
    expect(session.evented).toBe(false);
    canvas.fire("object:removed", { target: session });
    expect(commit.mock.calls[0]![0]).toBe("Corrected line");
    expect(commit.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ originalText: RUN.content, pageNumber: 1 }),
    );
    expect(onElementAdded).not.toHaveBeenCalled();
    expect(onElementModified).not.toHaveBeenCalled();
    expect(onElementRemoved).not.toHaveBeenCalled();
  });

  it("extends the OCR mask to the real ink around the line and commits the same extension", async () => {
    // Raster simulé : du papier blanc + de l'encre 3 pt SOUS la ligne OCR
    // (bounds 20,30,120,14 → bas à y=44). Les boîtes OCR ne couvrent pas cette
    // encre : sans extension, le patch moteur la laisserait visible.
    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(function (this: HTMLCanvasElement, kind: string) {
        if (kind !== "2d") return null;
        return {
          canvas: this,
          putImageData() {},
          getImageData(x: number, y: number, w: number, h: number) {
            const data = new Uint8ClampedArray(w * h * 4).fill(255);
            const pyStart = Math.max(0, 44 - y);
            const pyEnd = Math.min(h, 47 - y);
            const pxStart = Math.max(0, 20 - x);
            const pxEnd = Math.min(w, 140 - x);
            for (let py = pyStart; py < pyEnd; py += 1) {
              for (let px = pxStart; px < pxEnd; px += 1) {
                const offset = (py * w + px) * 4;
                data[offset] = 20;
                data[offset + 1] = 20;
                data[offset + 2] = 20;
                data[offset + 3] = 255;
              }
            }
            return { data, width: w, height: h };
          },
        } as unknown as CanvasRenderingContext2D;
      });

    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas } = await mount(commit);
    const session = sessionOf(canvas);
    session.text = "Corrected line";

    await act(async () => {
      session.exitEditing();
      await Promise.resolve();
    });

    await waitFor(() => expect(commit).toHaveBeenCalledOnce());
    const committed = commit.mock.calls[0]![1] as {
      maskPad?: { left: number; top: number; right: number; bottom: number };
    };
    expect(committed.maskPad?.bottom).toBeCloseTo(3, 6);
    expect(committed.maskPad?.top).toBe(0);
    expect(committed.maskPad?.left).toBe(0);
    expect(committed.maskPad?.right).toBe(0);

    // Le masque de session couvre la même zone (aperçu fidèle au bake).
    const mask = canvas._objects.find(
      (obj) => obj.data?.isOcrLineEditMask === true,
    );
    expect(mask).toBeDefined();
    expect(Number(mask!.height)).toBeGreaterThan(14 + 2 * 1.4 + 2);

    contextSpy.mockRestore();
  });

  it("updates the whole OCR session style and commits the live typography", async () => {
    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas, getHandle } = await mount(commit);
    const session = sessionOf(canvas);
    const elementId = String(session.data!.elementId);
    expect(getHandle()?.getOcrLineEditElement()?.elementId).toBe(elementId);
    expect(
      getHandle()?.updateOcrLineStyle(elementId, {
        fontFamily: "LiberationSerif-Regular",
        fontWeight: "bold",
        fontStyle: "italic",
        color: "#264e7e",
      }),
    ).toBe(true);
    await waitFor(() =>
      expect(session.fontFamily).toBe("LiberationSerif-Regular"),
    );
    session.text = "Corrected line";

    await act(async () => {
      session.exitEditing();
      await Promise.resolve();
    });
    await waitFor(() => expect(commit).toHaveBeenCalledOnce());
    expect(commit.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        textColor: "#264e7e",
        textStyle: {
          fontFamily: "LiberationSerif-Regular",
          fontWeight: "bold",
          fontStyle: "italic",
        },
      }),
    );
  });

  it("merges rapid style changes before font loading settles", async () => {
    const commit = vi.fn(async () => {});
    const { canvas, getHandle } = await mount(commit);
    const session = sessionOf(canvas);
    const elementId = String(session.data!.elementId);
    getHandle()?.updateOcrLineStyle(elementId, { fontWeight: "bold" });
    getHandle()?.updateOcrLineStyle(elementId, {
      fontFamily: "LiberationSerif-Regular",
    });

    await waitFor(() =>
      expect(session.fontFamily).toBe("LiberationSerif-Regular"),
    );
    expect(session.fontWeight).toBe("bold");
    expect(commit).not.toHaveBeenCalled();
  });

  it("keeps the previous typography when a requested variant is unavailable", async () => {
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const { canvas, getHandle } = await mount(commit, "fabric", {
      onOcrLineEditRejected,
    });
    const session = sessionOf(canvas);
    const previous = session.fontFamily;
    vi.mocked(ensureOcrLineFontLoaded).mockResolvedValueOnce(false);
    const elementId = String(session.data!.elementId);
    expect(
      getHandle()?.updateOcrLineStyle(elementId, {
        fontFamily: "LiberationSerif-Regular",
      }),
    ).toBe(true);

    await waitFor(() =>
      expect(onOcrLineEditRejected).toHaveBeenCalledWith("font-unavailable"),
    );
    expect(session.fontFamily).toBe(previous);
    expect(commit).not.toHaveBeenCalled();
  });

  it("restores the invisible source line when the dedicated commit fails", async () => {
    const commit = vi.fn(async () => {
      throw new Error("bake failed");
    });
    const { canvas, original } = await mount(commit);
    const session = sessionOf(canvas);
    session.text = "Corrected line";

    await act(async () => {
      session.exitEditing();
      await Promise.resolve();
    });

    await waitFor(() => expect(canvas._objects).toContain(original));
    expect(canvas._objects.some((obj) => obj.data?.isOcrLineEditMask)).toBe(false);
  });

  it("opens the session only once the real OCR FontFace is ready", async () => {
    let resolveFont!: (ok: boolean) => void;
    vi.mocked(ensureOcrLineFontLoaded).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFont = resolve;
        }),
    );
    const commit = vi.fn(async () => {});
    const { canvas, original } = await mount(commit);

    // The font is still loading: no session, the source member is untouched.
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(canvas._objects).toContain(original);

    await act(async () => {
      resolveFont(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    const session = sessionOf(canvas);
    expect(session.fontFamily).toBe("LiberationSans-Regular");
    expect(canvas._objects).not.toContain(original);
  });

  it("rejects the edit honestly when the OCR font cannot be loaded", async () => {
    vi.mocked(ensureOcrLineFontLoaded).mockResolvedValueOnce(false);
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const { canvas, original } = await mount(commit, "fabric", {
      onOcrLineEditRejected,
    });

    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(canvas._objects).toContain(original);
    expect(onOcrLineEditRejected).toHaveBeenCalledWith("font-unavailable");
    expect(commit).not.toHaveBeenCalled();
  });

  it("does not prevent or swallow an IME-composing Enter (isComposing)", async () => {
    const commit = vi.fn(async () => {});
    const { canvas } = await mount(commit);
    const session = sessionOf(canvas);
    const seen: Event[] = [];
    const listener = (event: Event) => seen.push(event);
    window.addEventListener("keydown", listener);

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    await act(async () => {
      window.dispatchEvent(event);
      await Promise.resolve();
    });
    window.removeEventListener("keydown", listener);

    expect(event.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(session.isEditing).toBe(true);
    expect(commit).not.toHaveBeenCalled();
  });

  it("does not prevent or swallow an IME Enter reported as keyCode 229", async () => {
    const commit = vi.fn(async () => {});
    const { canvas } = await mount(commit);
    const session = sessionOf(canvas);
    const seen: Event[] = [];
    const listener = (event: Event) => seen.push(event);
    window.addEventListener("keydown", listener);

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "keyCode", { value: 229 });
    await act(async () => {
      window.dispatchEvent(event);
      await Promise.resolve();
    });
    window.removeEventListener("keydown", listener);

    expect(event.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(session.isEditing).toBe(true);
    expect(commit).not.toHaveBeenCalled();
  });

  it("still commits on a plain Enter outside IME", async () => {
    const commit = vi.fn(async (_newText: string, _session: unknown) => {});
    const { canvas } = await mount(commit);
    const session = sessionOf(canvas);
    session.text = "Corrected line";

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(event);
      await Promise.resolve();
    });

    expect(event.defaultPrevented).toBe(true);
    expect(session.isEditing).toBe(false);
    await waitFor(() => expect(commit).toHaveBeenCalledOnce());
    expect(commit.mock.calls[0]![0]).toBe("Corrected line");
  });

  it("ignores an IME-composing Escape without restoring the session", async () => {
    const commit = vi.fn(async () => {});
    const { canvas, original } = await mount(commit);
    const session = sessionOf(canvas);

    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    await act(async () => {
      window.dispatchEvent(event);
      await Promise.resolve();
    });

    expect(event.defaultPrevented).toBe(false);
    expect(session.isEditing).toBe(true);
    expect(canvas._objects).not.toContain(original);
    expect(commit).not.toHaveBeenCalled();
  });

  it("lets a sealed session coexist with a fresh edit on another line", async () => {
    const commit = vi.fn(async () => {});
    const { canvas } = await mount(commit);
    const first = sessionOf(canvas);
    first.text = "Corrected line";

    await act(async () => {
      first.exitEditing();
      await Promise.resolve();
    });
    await waitFor(() => expect(first.data?.ocrLineSealed).toBe(true));

    const member2 = secondLineMember();
    await act(async () => {
      (canvas.add as (obj: FakeObject) => void)(member2);
      canvas.fire("mouse:dblclick", { target: member2, e: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const sessions = canvas._objects.filter(
      (obj) => obj.data?.isOcrLineEditSession === true,
    );
    expect(sessions).toHaveLength(2);
    const second = sessions.find((obj) => obj !== first) as FakeText;
    expect(second.text).toBe(RUN2.content);
    expect(second.isEditing).toBe(true);
    expect(canvas._objects).not.toContain(member2);
  });

  it("Ctrl+Z then Ctrl+Y restores the BAKED background and fresh scene, without session/mask duplicates", async () => {
    const commit = vi.fn(async () => {});
    let handle: EditorCanvasHandle | null = null;
    const onCanvasReady = (h: EditorCanvasHandle) => {
      handle = h;
    };
    const fileV1 = new File([new Uint8Array([1, 37, 80, 68, 70])], "doc.pdf", {
      type: "application/pdf",
    });
    const props = {
      documentId: "doc-1",
      tool: "select" as const,
      zoom: 1,
      onOcrLineEditCommit: commit,
      onCanvasReady,
    };
    const { rerender } = render(
      <EditorCanvas page={PAGE} pdfFile={fileV1} {...props} />,
    );
    await waitFor(() => expect(createdCanvases.length).toBeGreaterThan(0));
    const canvas = createdCanvases.at(-1)!;
    // Initial loadPage: baked-raster stand-in v1 + the Tr3 hit-targets
    // (the overlay lands AFTER the background — wait for both).
    await waitFor(() => {
      const bg = canvas._objects.find((obj) => obj.data?.isPdfBackground);
      expect(bg).toBeTruthy();
      expect(bg!.rasterVersion).toBe(1);
      expect(
        canvas._objects.some((obj) => obj.data?.elementId === RUN.elementId),
      ).toBe(true);
    });
    const member = canvas._objects.find(
      (obj) => obj.data?.elementId === RUN.elementId,
    ) as FakeText;
    expect(member.data?.isOcrInvisible).toBe(true);

    await act(async () => {
      canvas.fire("mouse:dblclick", { target: member, e: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const session = sessionOf(canvas);
    session.text = "Corrected line";
    await act(async () => {
      session.exitEditing();
      await Promise.resolve();
    });
    await waitFor(() => expect(session.data?.ocrLineSealed).toBe(true));

    // Parent adoption cycle: fresh parse (new pageId, replacement element,
    // deleted Tr3 gone) + the baked binary (raster v2) → loadPage rebuilds.
    const replacement = {
      ...RUN,
      elementId: "ocr-text-ocr-a",
      index: undefined,
      content: "Corrected line",
      style: { ...RUN.style, renderingMode: 0 },
    } as unknown as TextElement;
    const freshPage = {
      pageId: "page-2",
      pageNumber: 1,
      dimensions: { width: 600, height: 800, rotation: 0 },
      elements: [replacement, RUN2],
    } as unknown as PageObject;
    const fileV2 = new File([new Uint8Array([2, 37, 80, 68, 70])], "doc.pdf", {
      type: "application/pdf",
    });
    await act(async () => {
      rerender(<EditorCanvas page={freshPage} pdfFile={fileV2} {...props} />);
      await Promise.resolve();
    });
    await waitFor(() => {
      const bg = canvas._objects.find((obj) => obj.data?.isPdfBackground);
      expect(bg?.rasterVersion).toBe(2);
      expect(
        canvas._objects.some(
          (obj) => obj.data?.elementId === "ocr-text-ocr-a",
        ),
      ).toBe(true);
    });
    // The post-commit history entry must be captured AFTER this reload.
    await waitFor(() => expect(handle!.canUndo()).toBe(true));

    // Ctrl+Z → pre-session snapshot: Tr3 back on the ORIGINAL raster.
    await act(async () => {
      handle!.undo();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      canvas._objects.some(
        (obj) =>
          obj.data?.elementId === RUN.elementId &&
          obj.data?.isOcrInvisible === true,
      ),
    ).toBe(true);
    expect(
      canvas._objects.find((obj) => obj.data?.isPdfBackground)?.rasterVersion,
    ).toBe(1);

    // Ctrl+Y → the BAKED raster + fresh scene. No stale session/mask painted
    // over the bake, no resurrection of the deleted Tr3 run.
    await act(async () => {
      handle!.redo();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      canvas._objects.find((obj) => obj.data?.isPdfBackground)?.rasterVersion,
    ).toBe(2);
    expect(
      canvas._objects.some((obj) => obj.data?.elementId === "ocr-text-ocr-a"),
    ).toBe(true);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditMask === true),
    ).toBe(false);
    expect(
      canvas._objects.some((obj) => obj.data?.elementId === RUN.elementId),
    ).toBe(false);
  });

  it("a rotated-page rejection leaves the Tr3 member out of Fabric editing", async () => {
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const rotatedPage = {
      ...PAGE,
      dimensions: { width: 600, height: 800, rotation: 90 },
    } as unknown as PageObject;
    const { canvas, original, onElementAdded, onElementModified, onElementRemoved } =
      await mount(commit, "fabric", {
        page: rotatedPage,
        noOpen: true,
        onOcrLineEditRejected,
      });

    await enterMemberEditing(canvas, original);

    expect(onOcrLineEditRejected).toHaveBeenCalledWith("rotated-page");
    expect(original.isEditing).toBe(false);
    expect(activeObjectOf(canvas)).not.toBe(original);
    expect(canvas._objects).toContain(original);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditMask === true),
    ).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    expect(onElementAdded).not.toHaveBeenCalled();
    expect(onElementModified).not.toHaveBeenCalled();
    expect(onElementRemoved).not.toHaveBeenCalled();
  });

  it("an unavailable font rejection leaves the Tr3 member out of Fabric editing", async () => {
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const { canvas, original } = await mount(commit, "fabric", {
      noOpen: true,
      onOcrLineEditRejected,
    });
    vi.mocked(ensureOcrLineFontLoaded).mockResolvedValueOnce(false);

    await enterMemberEditing(canvas, original);

    expect(onOcrLineEditRejected).toHaveBeenCalledWith("font-unavailable");
    expect(original.isEditing).toBe(false);
    expect(activeObjectOf(canvas)).not.toBe(original);
    expect(canvas._objects).toContain(original);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });

  it("a font rejection on the native double-click path also exits member editing", async () => {
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const { canvas, original } = await mount(commit, "fabric", {
      noOpen: true,
      onOcrLineEditRejected,
    });
    vi.mocked(ensureOcrLineFontLoaded).mockResolvedValueOnce(false);

    await act(async () => {
      (canvas.setActiveObject as (obj: FakeObject) => void)(original);
      original.enterEditing();
      canvas.fire("mouse:dblclick", { target: original, e: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onOcrLineEditRejected).toHaveBeenCalledWith("font-unavailable");
    expect(original.isEditing).toBe(false);
    expect(activeObjectOf(canvas)).not.toBe(original);
    expect(canvas._objects).toContain(original);
  });

  it("a non-Latin original rejection leaves the Tr3 member out of Fabric editing", async () => {
    const commit = vi.fn(async () => {});
    const onOcrLineEditRejected = vi.fn();
    const cjkRun = { ...RUN, content: "中文行" } as TextElement;
    const cjkPage = {
      ...PAGE,
      elements: [cjkRun],
    } as unknown as PageObject;
    const { canvas, original } = await mount(commit, "fabric", {
      page: cjkPage,
      noOpen: true,
      onOcrLineEditRejected,
    });

    await enterMemberEditing(canvas, original);

    expect(onOcrLineEditRejected).toHaveBeenCalledWith("non-latin-text");
    expect(original.isEditing).toBe(false);
    expect(activeObjectOf(canvas)).not.toBe(original);
    expect(canvas._objects).toContain(original);
    expect(commit).not.toHaveBeenCalled();
  });

  it("a missing commit callback leaves the Tr3 member out of Fabric editing", async () => {
    const { canvas, original, onElementAdded, onElementModified, onElementRemoved } =
      await mount(null, "fabric", { noOpen: true });

    await enterMemberEditing(canvas, original);

    expect(original.isEditing).toBe(false);
    expect(activeObjectOf(canvas)).not.toBe(original);
    expect(canvas._objects).toContain(original);
    expect(
      canvas._objects.some((obj) => obj.data?.isOcrLineEditSession === true),
    ).toBe(false);
    expect(onElementAdded).not.toHaveBeenCalled();
    expect(onElementModified).not.toHaveBeenCalled();
    expect(onElementRemoved).not.toHaveBeenCalled();
  });
});

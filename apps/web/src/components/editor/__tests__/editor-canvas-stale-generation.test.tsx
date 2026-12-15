/**
 * editor-canvas-stale-generation.test.tsx
 *
 * Revue du correctif live-bytes — deux régressions ciblées :
 *
 *  (1) Garde de génération insuffisante : une loadPage périmée (A) dont le
 *      raster se résout APRÈS la génération courante (B) ne doit ajouter NI
 *      fond NI overlay périmés sur le canvas de B. La garde à l'entrée de
 *      tryRenderBackground ne suffit pas : il faut re-checker après le raster,
 *      dans addPdfBackground (après le décodage async), et après le bloc fond /
 *      avant l'overlay (avec endProgrammaticApply pour ne pas fuiter le depth).
 *
 *  (2) previousPdfFileRef initialisé à undefined provoquait un loadPage superflu
 *      au premier re-render avec un nouvel objet page à pageId/pdfFile stables
 *      (le montage charge via l'effet d'init Fabric, qui ne renseigne pas ce
 *      ref). Initialisé à pdfFile ⇒ pas de rechargement superflu.
 *
 *  Courses couvertes en bonus : changement de source PENDANT loadDocument
 *  (l'ancien renderer est disposé, jamais utilisé pour rendre) et dispose
 *  différé tant qu'un render est en vol (activeRenders > 0).
 *
 * Harnais : faux fabric.Canvas permissif (copie de editor-canvas-reorder),
 * PDFRenderer factice à raster/loadDocument contrôlables par promesse, et
 * render-elements mocké pour épier l'overlay (le test cible loadPage, pas le
 * rendu réel des éléments).
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, waitFor, act } from "@testing-library/react";
import type { PageObject, Element } from "@giga-pdf/types";
import {
  EditorCanvas,
  __clearPdfDocumentCacheForTests,
} from "../editor-canvas";

// --- Faux fabric.Canvas permissif.
const createdCanvases: Array<Record<string, unknown>> = [];

function createFakeCanvas(): Record<string, unknown> {
  const lower = document.createElement("canvas");
  const objects: Array<Record<string, unknown>> = [];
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
    getObjects: () => objects,
    add: (...o: Array<Record<string, unknown>>) => {
      objects.push(...o);
      return base;
    },
    insertAt: () => base,
    remove: () => base,
    clear: () => {
      objects.length = 0;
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
    on: () => base,
    off: () => base,
    fire: () => base,
    getActiveObject: () => null,
    getActiveObjects: () => [],
    setActiveObject: () => base,
    discardActiveObject: () => base,
    dispose: () => Promise.resolve(),
    getElement: () => lower,
    getContext: () => lower.getContext("2d"),
  };
  return new Proxy(base, {
    get(t, prop) {
      if (typeof prop === "symbol") return t[prop as unknown as string];
      if (prop in t) return t[prop];
      if (prop === "then") return undefined;
      return () => base;
    },
    set(t, prop, value) {
      t[prop as string] = value;
      return true;
    },
  }) as unknown as Record<string, unknown>;
}

class FakeCanvasCtor {
  constructor() {
    const inst = createFakeCanvas();
    createdCanvases.push(inst);
    return inst as unknown as FakeCanvasCtor;
  }
}
class Stub {}

// FabricImage.fromURL épiera les dataUrl décodés (preuve qu'un fond a été ajouté).
const fromUrlCalls: string[] = [];
class StubFabricImage {
  static async fromURL(url: string) {
    fromUrlCalls.push(url);
    return { set: () => {}, data: undefined };
  }
}

vi.mock("fabric", () => ({
  Canvas: FakeCanvasCtor,
  Rect: Stub,
  Circle: Stub,
  Ellipse: Stub,
  Triangle: Stub,
  Line: Stub,
  IText: Stub,
  Group: Stub,
  FabricText: Stub,
  FabricImage: StubFabricImage,
  Polyline: Stub,
  ActiveSelection: Stub,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/api")>();
  return { ...mod, getAuthToken: async () => null };
});

// --- Overlay épié : enregistre les éléments rendus + ajoute un marqueur par
// élément pour détecter une pollution overlay périmée sur le canvas.
const overlayCalls: Array<Array<{ elementId?: string }>> = [];
vi.mock("../render-elements", () => ({
  renderElementsOverlay: vi.fn(
    async (
      canvas: { add: (o: unknown) => unknown },
      elements: Array<{ elementId?: string }>,
    ) => {
      overlayCalls.push(elements);
      for (const el of elements) {
        canvas.add({ data: { overlayMarker: true, elementId: el.elementId } });
      }
    },
  ),
  beginParagraphEditSession: vi.fn(),
  restoreParagraphEditSession: vi.fn(),
  sealParagraphEditSession: vi.fn(),
}));

// --- Promesse contrôlable.
interface Gate<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function makeGate<T>(): Gate<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const URL_A = "data:image/png;base64," + "A".repeat(200);
const URL_B = "data:image/png;base64," + "B".repeat(200);

// rasterGate : bloque le raster de la page `rasterGatePage`. loadGate : bloque
// loadDocument des bytes A (byte 5 === 65).
let rasterGate: Gate<string> | null = null;
let rasterGatePage = 1;
let loadGate: Gate<void> | null = null;

interface FakeRenderer {
  loadDocument: ReturnType<typeof vi.fn>;
  renderPageToDataURL: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}
const rendererInstances: FakeRenderer[] = [];

vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    loadDocument = vi.fn(async (buf: ArrayBuffer) => {
      if (loadGate && new Uint8Array(buf)[5] === 65) await loadGate.promise;
    });
    renderPageToDataURL = vi.fn(async (pageNumber: number) => {
      if (rasterGate && pageNumber === rasterGatePage) return rasterGate.promise;
      return pageNumber === 1 ? URL_A : URL_B;
    });
    dispose = vi.fn();
    constructor() {
      rendererInstances.push(this as unknown as FakeRenderer);
    }
  },
}));

const BYTES_A = new Uint8Array([37, 80, 68, 70, 45, 65]); // %PDF-A
const BYTES_B = new Uint8Array([37, 80, 68, 70, 45, 66]); // %PDF-B
const fileA = new File([BYTES_A], "a.pdf", { type: "application/pdf" });
const fileB = new File([BYTES_B], "b.pdf", { type: "application/pdf" });

const fetchMock = vi.fn(async (_input: unknown, _init?: unknown) =>
  ({
    ok: true,
    status: 200,
    arrayBuffer: async () => BYTES_A.slice(0).buffer,
  }) as unknown as Response,
);

function downloadCalls(): Array<unknown[]> {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes("/download"));
}

function makeElement(elementId: string): Element {
  return {
    elementId,
    type: "text",
    bounds: { x: 10, y: 10, width: 50, height: 20 },
    content: "x",
    style: { fontFamily: "Helvetica" },
  } as unknown as Element;
}

function makePage(
  pageId: string,
  pageNumber: number,
  elements: Element[] = [],
): PageObject {
  return {
    pageId,
    pageNumber,
    dimensions: { width: 600, height: 800, rotation: 0 },
    elements,
  } as unknown as PageObject;
}

function mountEditor(page: PageObject, pdfFile: File | Blob | null) {
  return render(
    <EditorCanvas
      page={page}
      documentId="doc-gen"
      pdfFile={pdfFile}
      tool="select"
      zoom={1}
      embedded={false}
    />,
  );
}

/** Objets du canvas monté (fabricRef partagé entre générations). */
function canvasObjects(): Array<Record<string, unknown>> {
  return (createdCanvases[0]?._objects ?? []) as Array<Record<string, unknown>>;
}
function backgroundCount(): number {
  return canvasObjects().filter(
    (o) => (o.data as { isPdfBackground?: boolean } | undefined)?.isPdfBackground,
  ).length;
}
function overlayMarkerIds(): Array<string | undefined> {
  return canvasObjects()
    .filter((o) => (o.data as { overlayMarker?: boolean } | undefined)?.overlayMarker)
    .map((o) => (o.data as { elementId?: string }).elementId);
}

beforeEach(() => {
  createdCanvases.length = 0;
  rendererInstances.length = 0;
  fromUrlCalls.length = 0;
  overlayCalls.length = 0;
  rasterGate = null;
  rasterGatePage = 1;
  loadGate = null;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  cleanup();
  await __clearPdfDocumentCacheForTests();
});

describe("EditorCanvas — génération périmée (pollution fond/overlay)", () => {
  it("A lente, B courante : résolution A après B n'ajoute NI fond NI overlay périmés", async () => {
    rasterGate = makeGate<string>(); // bloque le raster de la page 1 (A)
    const elA = makeElement("el-A");
    const elB = makeElement("el-B");

    const { rerender } = mountEditor(makePage("pA", 1, [elA]), fileA);
    // A est en vol sur son raster (génération 1).
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        1,
        expect.anything(),
      ),
    );

    // B prend la main (génération 2) : raster immédiat, fond + overlay B.
    rerender(
      <EditorCanvas
        page={makePage("pB", 2, [elB])}
        documentId="doc-gen"
        pdfFile={fileA}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() => expect(fromUrlCalls).toContain(URL_B));
    await waitFor(() => expect(overlayMarkerIds()).toContain("el-B"));

    // A se résout APRÈS B : ne doit rien ajouter de périmé.
    await act(async () => {
      rasterGate!.resolve(URL_A);
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Aucun fond A décodé/ajouté, un seul fond (celui de B).
    expect(fromUrlCalls).not.toContain(URL_A);
    expect(backgroundCount()).toBe(1);
    // Aucun overlay A : l'overlay spy n'a jamais reçu el-A, et le canvas ne
    // porte que le marqueur B.
    expect(overlayCalls.some((els) => els.some((e) => e.elementId === "el-A"))).toBe(false);
    expect(overlayMarkerIds()).toEqual(["el-B"]);
    expect(downloadCalls().length).toBe(0);
  });

  it("nouvel objet page à pageId/pdfFile stables : pas de loadPage superflu", async () => {
    const page = makePage("pA", 1, [makeElement("el-A")]);
    const { rerender } = mountEditor(page, fileA);
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledTimes(1),
    );

    // Nouvel objet page (identité différente), mêmes pageId/pageNumber/pdfFile.
    rerender(
      <EditorCanvas
        page={makePage("pA", 1, [makeElement("el-A")])}
        documentId="doc-gen"
        pdfFile={fileA}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Pas de rechargement superflu : UN raster, UN renderer, UN loadDocument.
    expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledTimes(1);
    expect(rendererInstances.length).toBe(1);
    expect(rendererInstances[0]!.loadDocument).toHaveBeenCalledTimes(1);
  });
});

describe("EditorCanvas — courses bytes vivants / dispose", () => {
  it("source change PENDANT loadDocument : ancien renderer disposé, jamais utilisé", async () => {
    loadGate = makeGate<void>(); // bloque loadDocument des bytes A
    const { rerender } = mountEditor(makePage("pA", 1), fileA);
    await waitFor(() => expect(rendererInstances.length).toBe(1));
    await waitFor(() =>
      expect(rendererInstances[0]!.loadDocument).toHaveBeenCalled(),
    );

    // Swap de source alors que loadDocument A est encore en vol.
    rerender(
      <EditorCanvas
        page={makePage("pB", 2)}
        documentId="doc-gen"
        pdfFile={fileB}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() => expect(rendererInstances.length).toBe(2));
    await waitFor(() =>
      expect(rendererInstances[1]!.renderPageToDataURL).toHaveBeenCalledWith(
        2,
        expect.anything(),
      ),
    );
    expect(new Uint8Array(rendererInstances[1]!.loadDocument.mock.calls[0]![0] as ArrayBuffer)).toEqual(BYTES_B);

    // loadDocument A se résout tard : A ne rend jamais, son renderer est disposé.
    await act(async () => {
      loadGate!.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(rendererInstances[0]!.dispose).toHaveBeenCalled());
    expect(rendererInstances[0]!.renderPageToDataURL).not.toHaveBeenCalled();
    expect(downloadCalls().length).toBe(0);
  });

  it("dispose différé tant qu'un render est en vol (activeRenders > 0)", async () => {
    rasterGate = makeGate<string>(); // A rendu en vol sur la page 1
    const { rerender } = mountEditor(makePage("pA", 1), fileA);
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        1,
        expect.anything(),
      ),
    );

    // Swap de source pendant que le render A est en vol (activeRenders = 1).
    rerender(
      <EditorCanvas
        page={makePage("pB", 2)}
        documentId="doc-gen"
        pdfFile={fileB}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() =>
      expect(rendererInstances[1]!.renderPageToDataURL).toHaveBeenCalledWith(
        2,
        expect.anything(),
      ),
    );
    // Le renderer A n'est PAS disposé tant que son render est en vol.
    expect(rendererInstances[0]!.dispose).not.toHaveBeenCalled();

    // Le render A se termine → activeRenders retombe à 0 → dispose différé.
    await act(async () => {
      rasterGate!.resolve(URL_A);
      await Promise.resolve();
    });
    await waitFor(() => expect(rendererInstances[0]!.dispose).toHaveBeenCalled());
    expect(downloadCalls().length).toBe(0);
  });
});

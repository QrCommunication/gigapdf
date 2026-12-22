/**
 * editor-canvas-render-indicator.test.tsx
 *
 * Indicateur de rendu du fond PDF (raster WASM) pendant loadPage :
 *   - visible tant que renderPageToDataURL est en attente, retiré à la résolution ;
 *   - retiré aussi quand le rendu échoue (fallback compris) ;
 *   - absent quand aucun documentId n'est fourni (pas de raster).
 *
 * PageCanvasHost (pages inactives de la vue continue) :
 *   - skeleton plein cadre tant que le fond n'est pas prêt, retiré après onReady.
 *
 * Harnais identique à editor-canvas-download-cache.test.tsx : faux fabric.Canvas
 * permissif, PDFRenderer factice dont le render est contrôlé par une promesse
 * manuelle, fetch mocké. Le pool de PageCanvasHost est injecté faux (l'import
 * du module page-render-pool par le host est type-only).
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, waitFor, act, screen } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";
import {
  EditorCanvas,
  __clearPdfDocumentCacheForTests,
} from "../editor-canvas";
import { PageCanvasHost } from "../page-canvas-host";
import type { PageRenderPool } from "../lib/page-render-pool";

// --- Faux fabric.Canvas permissif (copie du harnais de editor-canvas-reorder).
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
class StubFabricImage {
  static async fromURL() {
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

// --- Promesse contrôlable : bloque le raster jusqu'à résolution manuelle.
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

const DEFAULT_DATA_URL = "data:image/png;base64," + "A".repeat(200);

// --- PDFRenderer factice : renderPageToDataURL renvoie la promesse du gate
// quand il est armé, sinon un data URL valide immédiat.
interface FakeRenderer {
  loadDocument: ReturnType<typeof vi.fn>;
  renderPageToDataURL: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}
const rendererInstances: FakeRenderer[] = [];
let renderGate: Gate<string> | null = null;

vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    loadDocument = vi.fn(async () => {});
    renderPageToDataURL = vi.fn(() =>
      renderGate ? renderGate.promise : Promise.resolve(DEFAULT_DATA_URL),
    );
    dispose = vi.fn();
    constructor() {
      rendererInstances.push(this as unknown as FakeRenderer);
    }
  },
}));

const PDF_BYTES = new Uint8Array([37, 80, 68, 70]).buffer;

const defaultFetchImpl = async (_input: unknown, _init?: unknown) =>
  ({
    ok: true,
    status: 200,
    arrayBuffer: async () => PDF_BYTES.slice(0),
  }) as unknown as Response;
const fetchMock = vi.fn(defaultFetchImpl);

function downloadCalls(): Array<unknown[]> {
  return fetchMock.mock.calls.filter((c) =>
    String(c[0]).includes("/download"),
  );
}

function makePage(pageId: string, pageNumber: number): PageObject {
  return {
    pageId,
    pageNumber,
    dimensions: { width: 600, height: 800, rotation: 0 },
    elements: [],
  } as unknown as PageObject;
}

function mountEditor(page: PageObject, documentId?: string) {
  return render(
    <EditorCanvas
      page={page}
      documentId={documentId}
      tool="select"
      zoom={1}
      embedded={false}
    />,
  );
}

beforeEach(() => {
  createdCanvases.length = 0;
  rendererInstances.length = 0;
  renderGate = null;
  fetchMock.mockReset();
  fetchMock.mockImplementation(defaultFetchImpl);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  cleanup();
  await __clearPdfDocumentCacheForTests();
});

describe("EditorCanvas — indicateur de rendu du fond", () => {
  it("visible pendant le raster en attente, retiré à la résolution", async () => {
    renderGate = makeGate<string>();
    mountEditor(makePage("p1", 1), "doc-1");

    await waitFor(() =>
      expect(screen.queryByText("renderingBackground")).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled(),
    );
    expect(screen.queryByText("renderingBackground")).toBeInTheDocument();

    await act(async () => {
      renderGate!.resolve(DEFAULT_DATA_URL);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.queryByText("renderingBackground"),
      ).not.toBeInTheDocument(),
    );
  });

  it("retiré aussi quand le rendu échoue", async () => {
    renderGate = makeGate<string>();
    mountEditor(makePage("p1", 1), "doc-err");

    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled(),
    );
    expect(screen.queryByText("renderingBackground")).toBeInTheDocument();

    await act(async () => {
      renderGate!.reject(new Error("raster failed"));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.queryByText("renderingBackground"),
      ).not.toBeInTheDocument(),
    );
  });

  it("aucun indicateur sans documentId", async () => {
    mountEditor(makePage("p1", 1));
    await waitFor(() => expect(createdCanvases.length).toBeGreaterThan(0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByText("renderingBackground"),
    ).not.toBeInTheDocument();
    expect(downloadCalls().length).toBe(0);
  });
});

describe("PageCanvasHost — skeleton de rendu", () => {
  function makeFakePool(renderBackground: () => Promise<string>) {
    const canvas = createFakeCanvas();
    return {
      acquire: vi.fn(async () => canvas),
      renderBackground: vi.fn(renderBackground),
      cancelBackground: vi.fn(() => true),
      release: vi.fn(),
    } as unknown as PageRenderPool;
  }

  it("skeleton présent avant ready, absent après", async () => {
    const gate = makeGate<string>();
    const pool = makeFakePool(() => gate.promise);
    const onReady = vi.fn();
    const { container } = render(
      <PageCanvasHost
        page={makePage("p1", 1)}
        index={0}
        scale={1}
        pool={pool}
        onReady={onReady}
      />,
    );

    expect(screen.getByTestId("page-canvas-skeleton")).toBeInTheDocument();
    // Le canvas est attaché impérativement ; React ne possède que le div.
    expect(container.querySelector("canvas")).not.toBeNull();

    await act(async () => {
      gate.resolve(DEFAULT_DATA_URL);
      await Promise.resolve();
    });
    await waitFor(() => expect(onReady).toHaveBeenCalledWith(0));
    expect(
      screen.queryByTestId("page-canvas-skeleton"),
    ).not.toBeInTheDocument();
  });

  it("annule le raster de fond au démontage (page sortie du viewport)", async () => {
    const gate = makeGate<string>();
    const pool = makeFakePool(() => gate.promise);
    const { unmount } = render(
      <PageCanvasHost
        page={makePage("p1", 1)}
        index={3}
        scale={1}
        pool={pool}
        onReady={vi.fn()}
      />,
    );

    // Le rendu de fond est en vol…
    await waitFor(() =>
      expect(pool.renderBackground).toHaveBeenCalledWith(3, expect.any(Number)),
    );
    expect(pool.cancelBackground).not.toHaveBeenCalled();

    // …et la page sort du viewport : le raster ne doit plus être calculé.
    unmount();
    expect(pool.cancelBackground).toHaveBeenCalledWith(3, expect.any(Number));

    // Une réponse tardive ne doit rien casser.
    await act(async () => {
      gate.resolve(DEFAULT_DATA_URL);
      await Promise.resolve();
    });
  });

  it("n'annule rien quand le fond est déjà prêt", async () => {
    const gate = makeGate<string>();
    const pool = makeFakePool(() => gate.promise);
    const onReady = vi.fn();
    const { unmount } = render(
      <PageCanvasHost
        page={makePage("p1", 1)}
        index={0}
        scale={1}
        pool={pool}
        onReady={onReady}
      />,
    );

    await act(async () => {
      gate.resolve(DEFAULT_DATA_URL);
      await Promise.resolve();
    });
    await waitFor(() => expect(onReady).toHaveBeenCalledWith(0));

    unmount();
    // `cancelBackground` est un no-op côté pool quand le rendu est terminé ;
    // le host peut l'appeler sans risque.
    expect(pool.cancelBackground).toHaveBeenCalledWith(0, expect.any(Number));
  });
});

/**
 * editor-canvas-download-cache.test.tsx
 *
 * Régression : avant le correctif, chaque `loadPage` (chaque activation de
 * page) refaisait GET /documents/{id}/download + arrayBuffer + new PDFRenderer
 * + loadDocument. Sur un scan de 800 pages, chaque clic retéléchargeait et
 * reparsait tout le PDF.
 *
 * Comportement attendu :
 *   - N changements de page sur le MÊME document = UN seul GET /download et UN
 *     seul renderer (document parsé une fois, réutilisé).
 *   - Un nouveau documentId = un nouveau GET /download.
 *   - Un téléchargement/chargement en échec ne reste PAS en cache : la page
 *     suivante retente le fetch.
 *   - Deux loadPage concurrents partagent le même fetch en vol (déduplication).
 *   - Après démontage (plus aucun consommateur), le renderer est disposé (pas
 *     de fuite WASM) une fois le délai d'oisiveté écoulé.
 *
 * Stratégie identique à editor-canvas-reorder.test.tsx : faux fabric.Canvas
 * contrôlable, PDFRenderer factice comptant ses instances, fetch mocké et
 * compté (seules les URL /download sont assertées).
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, waitFor, act } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";
import {
  EditorCanvas,
  __clearPdfDocumentCacheForTests,
} from "../editor-canvas";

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

// getAuthToken seul est dynamiquement importé par loadPage ; on préserve le
// reste du module réel pour les éventuels importeurs transitifs.
vi.mock("@/lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/api")>();
  return { ...mod, getAuthToken: async () => null };
});

// --- PDFRenderer factice : chaque instance est enregistrée (comptage des
// new PDFRenderer + loadDocument + dispose).
interface FakeRenderer {
  loadDocument: ReturnType<typeof vi.fn>;
  renderPageToDataURL: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}
const rendererInstances: FakeRenderer[] = [];

vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    loadDocument = vi.fn(async () => {});
    renderPageToDataURL = vi.fn(
      async () => "data:image/png;base64," + "A".repeat(200),
    );
    dispose = vi.fn();
    constructor() {
      rendererInstances.push(this as unknown as FakeRenderer);
    }
  },
}));

const PDF_BYTES = new Uint8Array([37, 80, 68, 70]).buffer;

/** fetch compté : succès par défaut, surchargeable par test. */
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

function mountEditor(page: PageObject, documentId: string) {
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
  // mockReset (et non mockClear) : purge AUSSI les implementations posées par
  // un test précédent (fetch bloqué du test de concurrence, 500 du test
  // d'erreur), sinon elles fuiteraient dans le test suivant.
  fetchMock.mockReset();
  fetchMock.mockImplementation(defaultFetchImpl);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  cleanup();
  await __clearPdfDocumentCacheForTests();
});

describe("EditorCanvas — cache du document PDF (fond de page)", () => {
  it("N changements de page sur le même document = UN seul GET /download", async () => {
    const { rerender } = mountEditor(makePage("p1", 1), "doc-1");
    await waitFor(() => expect(downloadCalls().length).toBe(1));
    await waitFor(() => expect(rendererInstances.length).toBe(1));

    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-1"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() =>
      expect(
        rendererInstances[0]!.renderPageToDataURL,
      ).toHaveBeenCalledWith(2, expect.anything()),
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(downloadCalls().length).toBe(1);
    // Un seul document parsé : pas de nouveau renderer, pas de rechargement.
    expect(rendererInstances.length).toBe(1);
    expect(rendererInstances[0]!.loadDocument).toHaveBeenCalledTimes(1);
    // Le renderer partagé n'est pas disposé entre deux pages.
    expect(rendererInstances[0]!.dispose).not.toHaveBeenCalled();
  });

  it("un nouveau documentId provoque un nouveau GET /download", async () => {
    const { rerender } = mountEditor(makePage("p1", 1), "doc-1");
    await waitFor(() => expect(downloadCalls().length).toBe(1));

    rerender(
      <EditorCanvas
        page={makePage("p1-b", 1)}
        documentId="doc-2"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() => expect(downloadCalls().length).toBe(2));

    const urls = downloadCalls().map((c) => String(c[0]));
    expect(urls[0]).toContain("/documents/doc-1/download");
    expect(urls[1]).toContain("/documents/doc-2/download");
    expect(rendererInstances.length).toBe(2);
  });

  it("un chargement en échec ne reste pas en cache : la page suivante retente", async () => {
    fetchMock.mockImplementationOnce(
      async () =>
        ({
          ok: false,
          status: 500,
          arrayBuffer: async () => PDF_BYTES.slice(0),
        }) as unknown as Response,
    );

    const { rerender } = mountEditor(makePage("p1", 1), "doc-err");
    await waitFor(() => expect(downloadCalls().length).toBe(1));
    await act(async () => {
      await Promise.resolve();
    });

    // La promesse rejetée a été purgée : le changement de page REFAIT un fetch.
    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-err"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() => expect(downloadCalls().length).toBe(2));
    expect(rendererInstances.length).toBe(1);
  });

  it("deux loadPage concurrents partagent le même fetch en vol", async () => {
    // fetch bloqué jusqu'à résolution manuelle : le loadPage de la page 1 et
    // celui de la page 2 (déclenché PENDANT que le fetch est en vol) doivent
    // se partager la même promesse de chargement.
    let resolveFetch: ((r: Response) => void) | null = null;
    fetchMock.mockImplementation(
      async () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { rerender } = mountEditor(makePage("p1", 1), "doc-conc");
    // Attendre que le premier fetch soit EN VOL (fabric initialisé, loadPage
    // lancé) avant de changer de page — sinon l'effet [page] sort tôt sur
    // fabricRef null (course préexistante au montage, hors périmètre ici).
    await waitFor(() => expect(downloadCalls().length).toBe(1));
    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-conc"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );

    await act(async () => {
      resolveFetch?.({
        ok: true,
        status: 200,
        arrayBuffer: async () => PDF_BYTES.slice(0),
      } as unknown as Response);
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(rendererInstances.length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(
        rendererInstances[0]!.renderPageToDataURL,
      ).toHaveBeenCalledWith(2, expect.anything()),
    );
    expect(downloadCalls().length).toBe(1);
  });

  it("après démontage, le renderer est disposé (pas de fuite WASM)", async () => {
    const { unmount } = mountEditor(makePage("p1", 1), "doc-ttl");
    await waitFor(() => expect(downloadCalls().length).toBe(1));
    await waitFor(() => expect(rendererInstances.length).toBe(1));
    // Laisser le render de fond se terminer (activeRenders retombe à 0) —
    // sinon le dispose est légitimement différé jusqu'à la fin du render.
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled(),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(rendererInstances[0]!.dispose).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      // act() flush synchrone des cleanups d'effets (release du document).
      act(() => {
        unmount();
      });
      // TTL d'oisiveté largement dépassé.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(rendererInstances[0]!.dispose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

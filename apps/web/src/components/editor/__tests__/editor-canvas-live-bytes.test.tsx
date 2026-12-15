/**
 * editor-canvas-live-bytes.test.tsx
 *
 * Régression : le fond de la page ACTIVE était chargé via getPdfDocument(docId)
 * (cache module-level keyed docId, jamais invalidé quand currentPdfFile change).
 * Après adoptModifiedPdf, l'overlay était re-parsé sur le nouveau binaire mais
 * le fond rasterisé pouvait rester l'ANCIEN — et un GET /download obsolète
 * pouvait resservir une version périmée.
 *
 * Comportement attendu :
 *   - pdfFile (bytes vivants) fourni ⇒ AUCUN GET /download ; le renderer ouvre
 *     CES bytes et rasterise la page.
 *   - Changement de pdfFile (nouveau File) ⇒ un SECOND renderer ouvre le second
 *     binaire et rasterise, sans requête download ; l'ancien renderer est disposé.
 *   - Le swap re-rasterise MÊME si page.pageId est stable (bake sans re-parse).
 *   - pdfFile identique + changement de page ⇒ réutilise le document parsé
 *     (UN seul renderer, UN loadDocument), toujours sans download.
 *   - pdfFile absent ⇒ fallback sur l'ancien GET /download (comportement préservé).
 *
 * Harnais identique à editor-canvas-download-cache.test.tsx : faux fabric.Canvas
 * permissif, PDFRenderer factice comptant ses instances (loadDocument enregistre
 * les bytes reçus), fetch mocké et compté (seules les URL /download sont assertées).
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

vi.mock("@/lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/api")>();
  return { ...mod, getAuthToken: async () => null };
});

// --- PDFRenderer factice : loadDocument enregistre les bytes reçus.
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

// Deux binaires distincts : le second doit être chargé/rasterisé après le swap.
const BYTES_A = new Uint8Array([37, 80, 68, 70, 45, 65]); // %PDF-A
const BYTES_B = new Uint8Array([37, 80, 68, 70, 45, 66]); // %PDF-B
const fileA = new File([BYTES_A], "a.pdf", { type: "application/pdf" });
const fileB = new File([BYTES_B], "b.pdf", { type: "application/pdf" });

/** fetch compté : succès par défaut (ne doit JAMAIS être appelé avec pdfFile). */
const defaultFetchImpl = async (_input: unknown, _init?: unknown) =>
  ({
    ok: true,
    status: 200,
    arrayBuffer: async () => BYTES_A.slice(0).buffer,
  }) as unknown as Response;
const fetchMock = vi.fn(defaultFetchImpl);

function downloadCalls(): Array<unknown[]> {
  return fetchMock.mock.calls.filter((c) =>
    String(c[0]).includes("/download"),
  );
}

/** Bytes effectivement passés au loadDocument du renderer i. */
function loadedBytes(i: number): Uint8Array {
  const arg = rendererInstances[i]!.loadDocument.mock.calls[0]![0] as ArrayBuffer;
  return new Uint8Array(arg);
}

function makePage(pageId: string, pageNumber: number): PageObject {
  return {
    pageId,
    pageNumber,
    dimensions: { width: 600, height: 800, rotation: 0 },
    elements: [],
  } as unknown as PageObject;
}

function mountEditor(
  page: PageObject,
  documentId: string,
  pdfFile?: File | Blob | null,
) {
  return render(
    <EditorCanvas
      page={page}
      documentId={documentId}
      pdfFile={pdfFile}
      tool="select"
      zoom={1}
      embedded={false}
    />,
  );
}

beforeEach(() => {
  createdCanvases.length = 0;
  rendererInstances.length = 0;
  fetchMock.mockReset();
  fetchMock.mockImplementation(defaultFetchImpl);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  cleanup();
  await __clearPdfDocumentCacheForTests();
});

describe("EditorCanvas — bytes vivants (fond de la page active)", () => {
  it("pdfFile fourni : le renderer ouvre CES bytes, aucun GET /download", async () => {
    mountEditor(makePage("p1", 1), "doc-live", fileA);

    await waitFor(() => expect(rendererInstances.length).toBe(1));
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        1,
        expect.anything(),
      ),
    );

    expect(loadedBytes(0)).toEqual(BYTES_A);
    expect(downloadCalls().length).toBe(0);
  });

  it("swap de pdfFile + pageId : le second binaire est chargé/rasterisé, zéro download", async () => {
    const { rerender } = mountEditor(makePage("p1", 1), "doc-swap", fileA);
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        1,
        expect.anything(),
      ),
    );
    expect(loadedBytes(0)).toEqual(BYTES_A);

    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-swap"
        pdfFile={fileB}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );

    // Un SECOND renderer ouvre le second binaire et rasterise la nouvelle page.
    await waitFor(() => expect(rendererInstances.length).toBe(2));
    await waitFor(() =>
      expect(rendererInstances[1]!.renderPageToDataURL).toHaveBeenCalledWith(
        2,
        expect.anything(),
      ),
    );
    expect(loadedBytes(1)).toEqual(BYTES_B);

    // Aucune requête download obsolète : tout vient des bytes vivants.
    expect(downloadCalls().length).toBe(0);

    // L'ancien renderer (binaire périmé) est disposé après éviction.
    await waitFor(() =>
      expect(rendererInstances[0]!.dispose).toHaveBeenCalled(),
    );
  });

  it("swap de pdfFile à pageId STABLE : re-rasterise quand même (bake sans re-parse)", async () => {
    const { rerender } = mountEditor(makePage("p1", 1), "doc-stable", fileA);
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled(),
    );

    // Même pageId, nouveau binaire : le fond doit suivre currentPdfFile.
    rerender(
      <EditorCanvas
        page={makePage("p1", 1)}
        documentId="doc-stable"
        pdfFile={fileB}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );

    await waitFor(() => expect(rendererInstances.length).toBe(2));
    await waitFor(() =>
      expect(rendererInstances[1]!.renderPageToDataURL).toHaveBeenCalled(),
    );
    expect(loadedBytes(1)).toEqual(BYTES_B);
    expect(downloadCalls().length).toBe(0);
  });

  it("pdfFile identique + changement de page : réutilise le document parsé", async () => {
    const { rerender } = mountEditor(makePage("p1", 1), "doc-reuse", fileA);
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        1,
        expect.anything(),
      ),
    );

    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-reuse"
        pdfFile={fileA}
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalledWith(
        2,
        expect.anything(),
      ),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // UN seul renderer, UN loadDocument : pas de re-parse à chaque page.
    expect(rendererInstances.length).toBe(1);
    expect(rendererInstances[0]!.loadDocument).toHaveBeenCalledTimes(1);
    expect(downloadCalls().length).toBe(0);
  });

  it("pdfFile absent : fallback sur l'ancien GET /download (préservé)", async () => {
    mountEditor(makePage("p1", 1), "doc-fallback", null);

    await waitFor(() => expect(downloadCalls().length).toBe(1));
    await waitFor(() => expect(rendererInstances.length).toBe(1));
    expect(String(downloadCalls()[0]![0])).toContain(
      "/documents/doc-fallback/download",
    );
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled(),
    );
  });
});

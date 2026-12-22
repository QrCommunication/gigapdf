/**
 * editor-canvas-worker-background.test.tsx
 *
 * Fond de la PAGE ACTIVE rasterisé hors du thread principal.
 *
 * Avant ce travail, `loadPage` appelait le `renderPageToRgba` SYNCHRONE du
 * renderer partagé : le raster wasm bloquait l'interface pendant tout le rendu
 * (0,2 à 2,9 s par page). Le renderer partagé est désormais celui de
 * `createRasterRenderer` (worker, avec repli automatique sur le chemin direct),
 * et `loadPage` passe par sa variante asynchrone.
 *
 * Ces tests verrouillent le COMPORTEMENT de `loadPage` — pas le moteur (l'identité
 * pixel est prouvée sur le vrai wasm dans `raster-worker-real-engine.test.ts`) :
 *
 *  - le fond actif passe par `renderPageToRgbaAsync` (plus aucun appel
 *    synchrone bloquant) ;
 *  - une demande en vol est ANNULÉE quand la page change et au démontage ;
 *  - une réponse obsolète n'est JAMAIS appliquée au canvas ;
 *  - repli sur le chemin PNG quand la variante async est absente (raster
 *    serveur, stub léger) ou renvoie `null` ;
 *  - l'indicateur de rendu suit la réalité (visible pendant le raster déporté,
 *    retiré à la résolution comme à l'annulation).
 *
 * Le module `raster-worker-renderer` est mocké : on y injecte un renderer
 * scripté dont chaque demande est une promesse contrôlable.
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, waitFor, act, screen } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";
import {
  EditorCanvas,
  __clearPdfDocumentCacheForTests,
} from "../editor-canvas";

// --- Faux fabric.Canvas permissif (harnais commun aux tests editor-canvas).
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

/** Data URLs décodées par le chemin PNG (preuve d'un fond ajouté par ce chemin). */
const fromUrlCalls: string[] = [];
class StubFabricImage {
  data?: Record<string, unknown>;
  constructor(public element?: unknown) {}
  set(patch: Record<string, unknown>): void {
    Object.assign(this, patch);
  }
  static async fromURL(url: string) {
    fromUrlCalls.push(url);
    return new StubFabricImage();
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
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/api")>();
  return { ...mod, getAuthToken: async () => null };
});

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

// --- Renderer de raster scripté (remplace `createRasterRenderer`).
interface RasterPixels {
  width: number;
  height: number;
  rgba: Uint8Array;
}
interface FakeRasterRenderer {
  usesWorker: boolean;
  loadDocument: ReturnType<typeof vi.fn>;
  renderPageToDataURL: ReturnType<typeof vi.fn>;
  renderPageToRgbaAsync?: ReturnType<typeof vi.fn>;
  cancelRender: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

const rendererInstances: FakeRasterRenderer[] = [];
/** Bloque le raster RGBA de `rasterGatePage` tant que le gate n'est pas résolu. */
let rasterGate: Gate<RasterPixels | null> | null = null;
let rasterGatePage = 1;
/** Force `renderPageToRgbaAsync` à renvoyer `null` (→ repli PNG). */
let rgbaUnsupported = false;
/** Renderer « léger » : n'expose PAS la variante async (raster serveur / stub). */
let exposeAsync = true;
/** `cancelRender` rejette la demande en vol, comme le vrai client worker. */
let cancelRejects = true;

const PNG_URL = "data:image/png;base64," + "P".repeat(200);

function createFakeRasterRenderer(): FakeRasterRenderer {
  let pending: { page: number; reject: (e: unknown) => void } | null = null;

  const renderer: FakeRasterRenderer = {
    usesWorker: true,
    loadDocument: vi.fn(async () => {}),
    renderPageToDataURL: vi.fn(async (page: number) => `${PNG_URL}${page}`),
    cancelRender: vi.fn((page: number) => {
      if (!cancelRejects || !pending || pending.page !== page) return;
      const reject = pending.reject;
      pending = null;
      const err = new Error("Raster abandonné (cancelled)");
      err.name = "RasterCancelledError";
      reject(err);
    }),
    dispose: vi.fn(),
  };

  if (exposeAsync) {
    renderer.renderPageToRgbaAsync = vi.fn((page: number) => {
      if (rgbaUnsupported) return Promise.resolve(null);
      const pixels: RasterPixels = {
        width: 1,
        height: 1,
        // Le premier octet identifie la page : il est estampillé par le
        // `putImageData` ci-dessous, donc lisible dans les assertions.
        rgba: new Uint8Array([page, 0, 0, 255]),
      };
      if (rasterGate && page === rasterGatePage) {
        return new Promise<RasterPixels | null>((resolve, reject) => {
          pending = { page, reject };
          rasterGate!.promise.then(
            (v) => {
              if (pending?.page === page) pending = null;
              resolve(v);
            },
            (e) => {
              if (pending?.page === page) pending = null;
              reject(e);
            },
          );
        });
      }
      return Promise.resolve(pixels);
    });
  }

  return renderer;
}

vi.mock("../lib/raster-worker-renderer", () => ({
  createRasterRenderer: () => {
    const renderer = createFakeRasterRenderer();
    rendererInstances.push(renderer);
    return renderer;
  },
}));

// `@giga-pdf/canvas` ne doit jamais être chargé : le renderer partagé vient du
// module mocké ci-dessus. On le stubbe par sécurité (import dynamique).
vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    async loadDocument(): Promise<void> {}
    async renderPageToDataURL(): Promise<string> {
      return PNG_URL;
    }
    dispose(): void {}
  },
}));

const PDF_BYTES = new Uint8Array([37, 80, 68, 70]).buffer;

const fetchMock = vi.fn(async (_input: unknown, _init?: unknown) =>
  ({
    ok: true,
    status: 200,
    arrayBuffer: async () => PDF_BYTES.slice(0),
  }) as unknown as Response,
);

/** Premiers octets des `putImageData` du chemin RGBA (= page rasterisée). */
const rasterBlits: number[] = [];

function makePage(pageId: string, pageNumber: number): PageObject {
  return {
    pageId,
    pageNumber,
    dimensions: { width: 600, height: 800, rotation: 0 },
    elements: [],
  } as unknown as PageObject;
}

function mountEditor(page: PageObject) {
  return render(
    <EditorCanvas
      page={page}
      documentId="doc-worker"
      tool="select"
      zoom={1}
      embedded={false}
    />,
  );
}

function backgroundCount(): number {
  const objects = (createdCanvases[0]?._objects ?? []) as Array<
    Record<string, unknown>
  >;
  return objects.filter(
    (o) => (o.data as { isPdfBackground?: boolean } | undefined)?.isPdfBackground,
  ).length;
}

beforeEach(() => {
  createdCanvases.length = 0;
  rendererInstances.length = 0;
  fromUrlCalls.length = 0;
  rasterBlits.length = 0;
  rasterGate = null;
  rasterGatePage = 1;
  rgbaUnsupported = false;
  exposeAsync = true;
  cancelRejects = true;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  // jsdom n'a pas de contexte 2D : `addPdfBackgroundFromRgba` a besoin d'un
  // `putImageData` (on y estampille le premier octet du raster).
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement, kind: string) {
      if (kind !== "2d") return null;
      return {
        canvas: this,
        putImageData(image: { data: Uint8ClampedArray }) {
          rasterBlits.push(image.data[0] ?? -1);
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

describe("EditorCanvas — fond de la page active rasterisé dans le worker", () => {
  it("passe par le raster déporté asynchrone, sans appel synchrone bloquant", async () => {
    mountEditor(makePage("p1", 1));

    await waitFor(() => expect(rasterBlits).toEqual([1]));
    const renderer = rendererInstances[0]!;
    expect(renderer.renderPageToRgbaAsync).toHaveBeenCalledWith(1, { scale: 1 });
    // Le chemin PNG (bloquant sur le thread principal) n'est PAS emprunté.
    expect(renderer.renderPageToDataURL).not.toHaveBeenCalled();
    expect(fromUrlCalls).toEqual([]);
    expect(backgroundCount()).toBe(1);
  });

  it("partage UN renderer de raster par document (créé via createRasterRenderer)", async () => {
    mountEditor(makePage("p1", 1));
    await waitFor(() => expect(rasterBlits).toEqual([1]));
    expect(rendererInstances).toHaveLength(1);
    expect(rendererInstances[0]!.loadDocument).toHaveBeenCalledTimes(1);
  });

  it("annule le raster en vol quand la page change, et n'applique jamais la réponse obsolète", async () => {
    rasterGate = makeGate<RasterPixels | null>();
    rasterGatePage = 1;
    const { rerender } = mountEditor(makePage("p1", 1));

    // La page 1 est en vol sur son raster déporté.
    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToRgbaAsync).toHaveBeenCalledWith(
        1,
        { scale: 1 },
      ),
    );
    expect(rasterBlits).toEqual([]);

    // La page 2 prend la main : la demande de la page 1 doit être abandonnée.
    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-worker"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );

    await waitFor(() => expect(rasterBlits).toEqual([2]));
    expect(rendererInstances[0]!.cancelRender).toHaveBeenCalledWith(1, {
      scale: 1,
    });
    expect(backgroundCount()).toBe(1);

    // La réponse de la page 1 arrive APRÈS : rien ne doit être appliqué, et le
    // repli `skipText: false` ne doit pas être déclenché par une annulation.
    await act(async () => {
      rasterGate!.resolve({ width: 1, height: 1, rgba: new Uint8Array([1, 0, 0, 255]) });
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(rasterBlits).toEqual([2]);
    expect(rendererInstances[0]!.renderPageToDataURL).not.toHaveBeenCalled();
    expect(backgroundCount()).toBe(1);
  });

  it("n'applique pas une réponse arrivée après un changement de page (course avec l'annulation)", async () => {
    // Course réaliste : le worker a déjà posté sa réponse quand l'annulation
    // part — l'annulation ne rejette donc rien, la réponse arrive en retard.
    cancelRejects = false;
    rasterGate = makeGate<RasterPixels | null>();
    rasterGatePage = 1;
    const { rerender } = mountEditor(makePage("p1", 1));

    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToRgbaAsync).toHaveBeenCalledWith(
        1,
        { scale: 1 },
      ),
    );

    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-worker"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );
    await waitFor(() => expect(rasterBlits).toEqual([2]));

    // La réponse de la page 1 se résout enfin : elle ne doit rien peindre.
    await act(async () => {
      rasterGate!.resolve({ width: 1, height: 1, rgba: new Uint8Array([1, 0, 0, 255]) });
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(rasterBlits).toEqual([2]);
    expect(backgroundCount()).toBe(1);
  });

  it("annule le raster en vol au démontage et ignore sa réponse tardive", async () => {
    rasterGate = makeGate<RasterPixels | null>();
    rasterGatePage = 1;
    const { unmount } = mountEditor(makePage("p1", 1));

    await waitFor(() =>
      expect(rendererInstances[0]!.renderPageToRgbaAsync).toHaveBeenCalled(),
    );

    unmount();
    expect(rendererInstances[0]!.cancelRender).toHaveBeenCalledWith(1, {
      scale: 1,
    });

    await act(async () => {
      rasterGate!.resolve({ width: 1, height: 1, rgba: new Uint8Array([1, 0, 0, 255]) });
      await Promise.resolve();
    });

    // Aucun raster appliqué après démontage.
    expect(rasterBlits).toEqual([]);
  });

  it("retombe sur le chemin PNG quand la variante async est absente", async () => {
    // Renderer « léger » (raster serveur, stub de test) : pas de raster RGBA.
    exposeAsync = false;
    mountEditor(makePage("p1", 1));

    await waitFor(() => expect(fromUrlCalls.length).toBe(1));
    expect(rendererInstances[0]!.renderPageToRgbaAsync).toBeUndefined();
    expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled();
    expect(rasterBlits).toEqual([]);
    expect(backgroundCount()).toBe(1);
  });

  it("retombe sur le chemin PNG quand le raster RGBA déporté renvoie null", async () => {
    rgbaUnsupported = true;
    mountEditor(makePage("p1", 1));

    await waitFor(() => expect(fromUrlCalls.length).toBe(1));
    expect(rendererInstances[0]!.renderPageToRgbaAsync).toHaveBeenCalledWith(1, {
      scale: 1,
    });
    expect(rendererInstances[0]!.renderPageToDataURL).toHaveBeenCalled();
    expect(rasterBlits).toEqual([]);
    expect(backgroundCount()).toBe(1);
  });

  it("affiche l'indicateur de rendu pendant le raster déporté, et le retire à la résolution", async () => {
    rasterGate = makeGate<RasterPixels | null>();
    rasterGatePage = 1;
    mountEditor(makePage("p1", 1));

    await waitFor(() =>
      expect(screen.queryByText("renderingBackground")).toBeInTheDocument(),
    );
    expect(rasterBlits).toEqual([]);

    await act(async () => {
      rasterGate!.resolve({ width: 1, height: 1, rgba: new Uint8Array([1, 0, 0, 255]) });
      await Promise.resolve();
    });

    await waitFor(() => expect(rasterBlits).toEqual([1]));
    await waitFor(() =>
      expect(
        screen.queryByText("renderingBackground"),
      ).not.toBeInTheDocument(),
    );
  });

  it("retire l'indicateur quand le raster est annulé par un changement de page", async () => {
    rasterGate = makeGate<RasterPixels | null>();
    rasterGatePage = 1;
    const { rerender } = mountEditor(makePage("p1", 1));

    await waitFor(() =>
      expect(screen.queryByText("renderingBackground")).toBeInTheDocument(),
    );

    rerender(
      <EditorCanvas
        page={makePage("p2", 2)}
        documentId="doc-worker"
        tool="select"
        zoom={1}
        embedded={false}
      />,
    );

    await waitFor(() => expect(rasterBlits).toEqual([2]));
    await waitFor(() =>
      expect(
        screen.queryByText("renderingBackground"),
      ).not.toBeInTheDocument(),
    );
  });
});

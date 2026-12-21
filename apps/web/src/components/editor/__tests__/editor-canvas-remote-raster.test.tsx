import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";
import { EditorCanvas } from "../editor-canvas";
import {
  __clearPdfDocumentCacheForTests,
  setRemoteRasterDocument,
} from "../editor-canvas";

/**
 * Raster serveur : pour un document trop volumineux, le canvas ne doit JAMAIS
 * télécharger le binaire — il demande le raster de la page au serveur.
 */

class FakeObject {
  data?: Record<string, unknown>;
  [key: string]: unknown;
  constructor(opts: Record<string, unknown> = {}) {
    Object.assign(this, opts);
  }
  set(patch: Record<string, unknown> | string, value?: unknown) {
    if (typeof patch === "string") this[patch] = value;
    else Object.assign(this, patch);
  }
}

class FakeCanvasCtor {
  constructor() {
    const objects: FakeObject[] = [];
    const handlers = new Map<string, Array<(event: unknown) => void>>();
    const lower = document.createElement("canvas");
    const base: Record<string, unknown> = {
      _objects: objects,
      lowerCanvasEl: lower,
      upperCanvasEl: undefined,
      selection: true,
      backgroundColor: "#ffffff",
      getObjects: () => [...objects],
      add: (...added: FakeObject[]) => {
        objects.push(...added);
        return base;
      },
      remove: () => base,
      clear: () => {
        objects.length = 0;
      },
      getZoom: () => 1,
      setZoom: () => base,
      setDimensions: () => base,
      requestRenderAll: () => {},
      renderAll: () => {},
      toObject: () => ({ version: "test", objects: [] }),
      on: (event: string, handler: (event: unknown) => void) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        return base;
      },
      off: () => base,
      fire: (event: string, payload: unknown) => {
        for (const handler of handlers.get(event) ?? []) handler(payload);
        return base;
      },
      getActiveObject: () => null,
      getActiveObjects: () => [],
      setActiveObject: () => base,
      discardActiveObject: () => base,
      dispose: () => Promise.resolve(),
      getElement: () => lower,
      getContext: () => lower.getContext("2d"),
    };
    return new Proxy(base, {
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
    }) as unknown as FakeCanvasCtor;
  }
}

vi.mock("fabric", () => ({
  Canvas: FakeCanvasCtor,
  Rect: FakeObject,
  Circle: FakeObject,
  Ellipse: FakeObject,
  Triangle: FakeObject,
  Line: FakeObject,
  IText: FakeObject,
  Textbox: FakeObject,
  Group: FakeObject,
  FabricText: FakeObject,
  FabricImage: FakeObject,
  Polyline: FakeObject,
  ActiveSelection: FakeObject,
  Path: FakeObject,
  Polygon: FakeObject,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@giga-pdf/canvas", () => ({ PDFRenderer: class {} }));
vi.mock("@/lib/api", () => ({ getAuthToken: async () => "token" }));

const PAGE = {
  pageId: "page-1",
  pageNumber: 3,
  dimensions: { width: 600, height: 800, rotation: 0 },
  elements: [],
} as unknown as PageObject;

/** PNG 1×1 valide (suffit : le canvas n'en vérifie que la présence). */
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  // Isolation : le cache module-level des documents survit entre les tests.
  await __clearPdfDocumentCacheForTests();
  setRemoteRasterDocument("doc-remote", false);
  fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/pdf/session-page-raster") {
      const bytes = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0));
      return new Response(bytes, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

async function mount(remoteRaster: boolean) {
  render(
    <EditorCanvas
      page={PAGE}
      documentId="doc-remote"
      remoteRaster={remoteRaster}
      tool="select"
      zoom={1}
      onCanvasReady={() => {}}
    />,
  );
  await act(async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  });
}

describe("EditorCanvas remote raster", () => {
  it("asks the server for the page raster and never downloads the binary", async () => {
    await mount(true);

    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls).toContain("/api/pdf/session-page-raster");
    expect(urls.some((url) => String(url).includes("/download"))).toBe(false);

    const rasterCall = fetchMock.mock.calls.find(
      ([url]) => url === "/api/pdf/session-page-raster",
    );
    const body = JSON.parse(String((rasterCall![1] as RequestInit).body));
    expect(body.documentId).toBe("doc-remote");
    expect(body.page).toBe(3);
    expect(body.scale).toBeGreaterThan(0);
  });

  it("downloads the binary as usual when the mode is off", async () => {
    await mount(false);

    // Le binaire est bien téléchargé (le raster distant n'est plus la source).
    // On n'affirme PAS l'absence d'appel au raster serveur : la chaîne async du
    // test précédent peut encore émettre une requête en vol après le démontage.
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/download"))).toBe(true);
  });
});

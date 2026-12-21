import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";
import { EditorCanvas } from "../editor-canvas";
import {
  __resetPdfDownloadProgressForTests,
  beginPdfDownload,
  failPdfDownload,
  finishPdfDownload,
  reportPdfDownload,
} from "../lib/pdf-download-progress";

/**
 * Le téléchargement du binaire PDF (raster de fond) est la seule étape du
 * chargement absente des phases de `useDocument` : sans overlay, un scan
 * volumineux laisse un canvas blanc, sans étape ni aperçu.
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

const PAGE = {
  pageId: "page-1",
  pageNumber: 1,
  dimensions: { width: 600, height: 800, rotation: 0 },
  elements: [],
} as unknown as PageObject;

beforeEach(() => {
  __resetPdfDownloadProgressForTests();
  // Le chargement de fond du canvas ne doit jamais publier d'état concurrent
  // (échec réseau en environnement de test) : on fige `fetch`.
  vi.stubGlobal("fetch", () => new Promise(() => {}));
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

async function mount() {
  render(
    <EditorCanvas
      page={PAGE}
      documentId="doc-1"
      tool="select"
      zoom={1}
      onCanvasReady={() => {}}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

describe("EditorCanvas PDF download progress", () => {
  it("shows the download stage with received bytes while the binary streams", async () => {
    await mount();

    await act(async () => {
      beginPdfDownload("doc-1");
      reportPdfDownload("doc-1", 5_000_000, 20_000_000);
    });

    expect(screen.getByText("downloadingPdf")).toBeTruthy();
    expect(screen.getByText("downloadingPdfProgress")).toBeTruthy();
  });

  it("shows an explicit error instead of a blank canvas when the download fails", async () => {
    await mount();

    await act(async () => {
      beginPdfDownload("doc-1");
      failPdfDownload("doc-1", "PDF download failed (HTTP 502)");
    });

    const alert = await waitFor(() => screen.getByRole("alert"));
    expect(alert.textContent).toContain("downloadFailed");
  });

  it("removes the overlay once the download completes", async () => {
    await mount();

    await act(async () => {
      beginPdfDownload("doc-1");
      reportPdfDownload("doc-1", 20_000_000, 20_000_000);
    });
    expect(screen.queryByText("downloadingPdf")).toBeTruthy();

    await act(async () => {
      finishPdfDownload("doc-1");
    });
    expect(screen.queryByText("downloadingPdf")).toBeNull();
  });
});

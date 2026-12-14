/**
 * Teste `addPdfBackgroundFromRgba` (chemin RGBA brut) : le fond Fabric produit
 * est IDENTIQUE en réglages/dimensions à celui du chemin PNG (`addPdfBackground`),
 * et les pixels passent par `putImageData` (pas de PNG/base64). jsdom n'a pas de
 * contexte 2d natif → on le mocke, ainsi que `ImageData`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPdfBackground, addPdfBackgroundFromRgba } from "../pdf-background";

class FakeFabricImage {
  static async fromURL(url: string): Promise<FakeFabricImage> {
    const img = new FakeFabricImage({ url });
    return img;
  }
  element: unknown;
  settings: Record<string, unknown> = {};
  data: unknown;
  constructor(element: unknown) {
    this.element = element;
  }
  set(s: Record<string, unknown>): void {
    Object.assign(this.settings, s);
  }
}

const fabric = { FabricImage: FakeFabricImage } as unknown as typeof import("fabric");

function makeCanvas() {
  const added: unknown[] = [];
  return { canvas: { add: (o: unknown) => added.push(o) } as never, added };
}

const putImageData = vi.fn();

beforeEach(() => {
  putImageData.mockReset();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData,
  } as unknown as CanvasRenderingContext2D);
  class FakeImageData {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  }
  vi.stubGlobal("ImageData", FakeImageData);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("addPdfBackgroundFromRgba", () => {
  it("ajoute le fond à l'index 0 avec scale=1/renderScale, origin left/top, data.isPdfBackground", () => {
    const { canvas, added } = makeCanvas();
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]); // 2 px, 2×1
    const bg = addPdfBackgroundFromRgba(canvas, fabric, rgba, 2, 1, 2);

    expect(bg).not.toBeNull();
    expect(added).toHaveLength(1);
    const img = added[0] as FakeFabricImage;
    expect(img.settings.scaleX).toBe(0.5);
    expect(img.settings.scaleY).toBe(0.5);
    expect(img.settings.originX).toBe("left");
    expect(img.settings.originY).toBe("top");
    expect(img.settings.selectable).toBe(false);
    expect(img.settings.evented).toBe(false);
    expect(img.data).toEqual({ isPdfBackground: true });
  });

  it("blitte les pixels via putImageData sur un canvas offscreen aux dimensions du raster", () => {
    const { canvas, added } = makeCanvas();
    const rgba = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]); // 2 px, 2×1
    addPdfBackgroundFromRgba(canvas, fabric, rgba, 2, 1, 2);

    expect(putImageData).toHaveBeenCalledTimes(1);
    const imageData = putImageData.mock.calls[0]?.[0] as { data: Uint8ClampedArray; width: number; height: number };
    expect(Array.from(imageData.data)).toEqual(Array.from(rgba));
    expect(imageData.width).toBe(2);
    expect(imageData.height).toBe(1);
    const off = (added[0] as FakeFabricImage).element as HTMLCanvasElement;
    expect(off.width).toBe(2);
    expect(off.height).toBe(1);
  });

  it("produit les MÊMES réglages que le chemin PNG (addPdfBackground)", async () => {
    const renderScale = 2;
    const { canvas: c1, added: a1 } = makeCanvas();
    const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
    addPdfBackgroundFromRgba(c1, fabric, rgba, 2, 1, renderScale);
    const rgbaImg = a1[0] as FakeFabricImage;

    const { canvas: c2, added: a2 } = makeCanvas();
    await addPdfBackground(c2, fabric, "data:image/png;base64,xxxx", renderScale);
    const pngImg = a2[0] as FakeFabricImage;

    expect(rgbaImg.settings).toEqual(pngImg.settings);
    expect(rgbaImg.data).toEqual(pngImg.data);
  });

  it("renvoie null si le contexte 2d est indisponible (fallback PNG côté appelant)", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { canvas, added } = makeCanvas();
    const bg = addPdfBackgroundFromRgba(canvas, fabric, new Uint8Array(8), 2, 1, 2);
    expect(bg).toBeNull();
    expect(added).toHaveLength(0);
  });
});

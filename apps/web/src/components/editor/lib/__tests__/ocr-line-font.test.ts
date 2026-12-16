import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCR_LINE_FONT_FAMILY } from "../ocr-line";
import {
  __resetOcrLineFontForTests,
  ensureOcrLineFontLoaded,
} from "../ocr-line-font";

class MockFontFace {
  static instances: MockFontFace[] = [];
  status = "unloaded";
  weight: string;
  style: string;
  constructor(
    public family: string,
    public source: ArrayBuffer | string,
    descriptors?: FontFaceDescriptors,
  ) {
    this.weight = descriptors?.weight ?? "normal";
    this.style = descriptors?.style ?? "normal";
    MockFontFace.instances.push(this);
  }
  async load(): Promise<MockFontFace> {
    this.status = "loaded";
    return this;
  }
}

interface MockFontFaceSet {
  add: ReturnType<typeof vi.fn>;
  forEach: (cb: (face: MockFontFace) => void) => void;
  registered: MockFontFace[];
}

let fonts: MockFontFaceSet;
let fetchMock: ReturnType<typeof vi.fn>;

function installFonts(): void {
  fonts = {
    registered: [],
    add: vi.fn((face: MockFontFace) => {
      fonts.registered.push(face);
      return fonts;
    }),
    forEach: (cb) => fonts.registered.forEach(cb),
  };
  Object.defineProperty(document, "fonts", {
    value: fonts,
    configurable: true,
  });
}

beforeEach(() => {
  __resetOcrLineFontForTests();
  MockFontFace.instances = [];
  installFonts();
  vi.stubGlobal("FontFace", MockFontFace);
  fetchMock = vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  delete (document as { fonts?: unknown }).fonts;
});

describe("ensureOcrLineFontLoaded", () => {
  it("registers the bundled Liberation Sans face under the session family", async () => {
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/fonts/LiberationSans-Regular.ttf");
    expect(MockFontFace.instances).toHaveLength(1);
    const face = MockFontFace.instances[0]!;
    expect(face.family).toBe(OCR_LINE_FONT_FAMILY);
    expect(face.source).toBeInstanceOf(ArrayBuffer);
    expect(face.status).toBe("loaded");
    expect(fonts.add).toHaveBeenCalledWith(face);
  });

  it("registers a bold italic variant with matching descriptors", async () => {
    await expect(
      ensureOcrLineFontLoaded("LiberationSerif-Regular", "bold", "italic"),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/fonts/LiberationSerif-BoldItalic.ttf",
    );
    const face = MockFontFace.instances[0]!;
    expect(face.family).toBe("LiberationSerif-Regular");
    expect(face.weight).toBe("bold");
    expect(face.style).toBe("italic");
  });

  it("deduplicates concurrent loads and caches the success", async () => {
    const [a, b] = await Promise.all([
      ensureOcrLineFontLoaded(),
      ensureOcrLineFontLoaded(),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns false on a failed asset and allows a later retry", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(false);
    expect(fonts.add).not.toHaveBeenCalled();
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns false when the asset responds with an HTTP error", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(false);
    expect(fonts.add).not.toHaveBeenCalled();
  });

  it("skips the fetch when the family is already registered and loaded", async () => {
    const existing = new MockFontFace(OCR_LINE_FONT_FAMILY, new ArrayBuffer(4));
    existing.status = "loaded";
    fonts.registered.push(existing);
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fonts.add).not.toHaveBeenCalled();
  });

  it("returns false when the FontFace API is unavailable", async () => {
    vi.stubGlobal("FontFace", undefined);
    await expect(ensureOcrLineFontLoaded()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
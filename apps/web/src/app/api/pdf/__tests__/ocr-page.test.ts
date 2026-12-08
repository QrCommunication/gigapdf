/**
 * Tests for POST /api/pdf/ocr-page — fenêtre bornée `pages` (#85).
 *
 * L'éditeur découpe l'indexation OCR en fenêtres de pages pour éviter un POST
 * unique qui boucle tout le document (timeouts, aucune progression). La route
 * accepte jusqu'à 20 pages par requête via des champs `pages` répétés
 * (1-based), traitées en UN appel `extractOcrBlocks`. `page` (singulier)
 * reste accepté pour compatibilité ; fournir les deux est un 400 explicite.
 * La validation est stricte : entiers 1-based, dédupliqués, non vide,
 * ≤ 20 pages, et dans les limites du document (le moteur filtre silencieusement
 * les pages hors limites — un `pagesProcessed` inférieur aux pages demandées
 * trahit une page hors document → 400).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

if (!("arrayBuffer" in File.prototype)) {
  Object.defineProperty(File.prototype, "arrayBuffer", {
    configurable: true,
    writable: true,
    value: function (this: File): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
  });
}

const engine = vi.hoisted(() => ({
  extractOcrBlocks: vi.fn(),
}));

vi.mock("@giga-pdf/pdf-engine", () => ({
  extractOcrBlocks: engine.extractOcrBlocks,
  OcrUnavailableError: class OcrUnavailableError extends Error {},
  PDFCorruptedError: class PDFCorruptedError extends Error {},
}));
vi.mock("@/lib/auth-helpers", () => ({
  requireSession: vi.fn(async () => ({ ok: true, context: { userId: "user-1" } })),
}));
vi.mock("@/lib/server-logger", () => ({
  serverLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

import { POST } from "../ocr-page/route";

const PDF = new Uint8Array(Array.from("%PDF-1.7\nscan\n%%EOF", (c) => c.charCodeAt(0)));

const blockFor = (page: number) => ({
  page,
  text: `ligne ${page}`,
  bbox: { x: 0, y: 0, w: 10, h: 10 },
});

function ocrPageRequest(pages: string[]): Request {
  const fd = new FormData();
  fd.append("file", new File([PDF], "scan.pdf", { type: "application/pdf" }));
  for (const value of pages) fd.append("pages", value);
  const req = new Request("http://localhost/api/pdf/ocr-page", {
    method: "POST",
    body: "dummy",
    headers: { "Content-Type": "text/plain" },
  });
  Object.defineProperty(req, "formData", { value: () => Promise.resolve(fd) });
  return req;
}

function ocrPageRequestWithFields(fields: Record<string, string>): Request {
  const fd = new FormData();
  fd.append("file", new File([PDF], "scan.pdf", { type: "application/pdf" }));
  for (const [key, value] of Object.entries(fields)) fd.append(key, value);
  const req = new Request("http://localhost/api/pdf/ocr-page", {
    method: "POST",
    body: "dummy",
    headers: { "Content-Type": "text/plain" },
  });
  Object.defineProperty(req, "formData", { value: () => Promise.resolve(fd) });
  return req;
}

/** Options passées au moteur lors du dernier appel. */
const engineOptions = () =>
  engine.extractOcrBlocks.mock.calls[0]?.[1] as { pages?: number[] };

beforeEach(() => {
  engine.extractOcrBlocks.mockReset();
  // Par défaut le moteur traite toutes les pages demandées.
  engine.extractOcrBlocks.mockImplementation(
    async (_bytes: Uint8Array, options: { pages?: number[] }) => {
      const pages = options.pages ?? [1];
      return {
        blocks: pages.map(blockFor),
        pagesProcessed: pages.length,
      };
    },
  );
});

describe("POST /api/pdf/ocr-page — fenêtre `pages`", () => {
  it("traite une fenêtre valide en UN appel moteur, blocks agrégés dans l'ordre", async () => {
    const res = await POST(ocrPageRequest(["1", "2", "3"]));

    expect(res.status).toBe(200);
    expect(engine.extractOcrBlocks).toHaveBeenCalledTimes(1);
    expect(engineOptions().pages).toEqual([1, 2, 3]);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.pages).toEqual([1, 2, 3]);
    expect(body.pagesProcessed).toBe(3);
    expect(body.blocks).toEqual([blockFor(1), blockFor(2), blockFor(3)]);
  });

  it("déduplique les pages en préservant l'ordre de première occurrence", async () => {
    const res = await POST(ocrPageRequest(["2", "1", "2"]));

    expect(res.status).toBe(200);
    expect(engineOptions().pages).toEqual([2, 1]);
  });

  it("`page` seul continue de fonctionner (compatibilité)", async () => {
    const res = await POST(ocrPageRequestWithFields({ page: "3" }));

    expect(res.status).toBe(200);
    expect(engineOptions().pages).toEqual([3]);
    const body = await res.json();
    expect(body.page).toBe(3);
    // `pages` n'est renvoyé que lorsque le champ fenêtre a été utilisé.
    expect(body.pages).toBeNull();
  });

  it("sans `page` ni `pages`, OCR tout le document (défaut actuel)", async () => {
    const res = await POST(ocrPageRequest([]));

    expect(res.status).toBe(200);
    expect(engineOptions().pages).toBeUndefined();
    const body = await res.json();
    expect(body.page).toBeNull();
    expect(body.pages).toBeNull();
  });

  it("`page` ET `pages` fournis → 400 explicite", async () => {
    const fd = new FormData();
    fd.append("file", new File([PDF], "scan.pdf", { type: "application/pdf" }));
    fd.append("page", "1");
    fd.append("pages", "2");
    const req = new Request("http://localhost/api/pdf/ocr-page", {
      method: "POST",
      body: "dummy",
      headers: { "Content-Type": "text/plain" },
    });
    Object.defineProperty(req, "formData", { value: () => Promise.resolve(fd) });

    const res = await POST(req);

    expect(res.status).toBe(400);
    expect(engine.extractOcrBlocks).not.toHaveBeenCalled();
  });

  it.each([
    ["non entier", ["abc"]],
    ["décimal", ["1.5"]],
    ["zéro", ["0"]],
    ["négatif", ["-2"]],
  ])("pages %s → 400", (_label, pages) => {
    return POST(ocrPageRequest(pages)).then(async (res) => {
      expect(res.status).toBe(400);
      expect(engine.extractOcrBlocks).not.toHaveBeenCalled();
      const body = await res.json();
      expect(body.success).toBe(false);
    });
  });

  it("plus de 20 pages → 400 (fenêtre bornée)", async () => {
    const tooMany = Array.from({ length: 21 }, (_, i) => String(i + 1));

    const res = await POST(ocrPageRequest(tooMany));

    expect(res.status).toBe(400);
    expect(engine.extractOcrBlocks).not.toHaveBeenCalled();
  });

  it("exactement 20 pages → accepté", async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => String(i + 1));

    const res = await POST(ocrPageRequest(twenty));

    expect(res.status).toBe(200);
    expect(engineOptions().pages).toHaveLength(20);
  });

  it("page hors limites du document → 400 (pagesProcessed < demandé)", async () => {
    // Document de 2 pages : le moteur filtre silencieusement la page 3.
    engine.extractOcrBlocks.mockResolvedValue({
      blocks: [blockFor(1), blockFor(2)],
      pagesProcessed: 2,
    });

    const res = await POST(ocrPageRequest(["1", "2", "3"]));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
  });
});

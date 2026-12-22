import { describe, it, expect, vi, beforeEach } from "vitest";
import { PageRenderPool, DEFAULT_MAX_LIVE } from "../page-render-pool";
import { RasterCancelledError } from "../raster-worker-renderer";

// Stub the canvas package so the real PDFRenderer (and its engine import) never
// loads. The pool receives an injected renderer factory in most tests; the stub
// is only exercised by the tests that go through the DEFAULT factory (no Worker
// available under jsdom → repli sur le chemin direct).
vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    async loadDocument(): Promise<void> {}
    async renderPageToDataURL(
      page: number,
      opts: { scale?: number } = {},
    ): Promise<string> {
      return `default-direct:${page}@${opts.scale ?? 1}`;
    }
    dispose(): void {}
  },
}));
// Stub the dynamic `import("fabric")` path used when no fabric module is injected.
vi.mock("fabric", () => ({ Canvas: class {} }));

/** Minimal fake `fabric.Canvas`: tracks clear/dispose + a stable id. */
class FakeFabricCanvas {
  static nextId = 0;
  id = FakeFabricCanvas.nextId++;
  cleared = 0;
  disposed = 0;
  lowerCanvasEl: { replaceWith: () => void } = { replaceWith: () => {} };
  clear() {
    this.cleared += 1;
  }
  dispose() {
    this.disposed += 1;
  }
}

/** Fabric module stub: `new fabric.Canvas(el)` → a FakeFabricCanvas. */
function fakeFabric() {
  return {
    Canvas: FakeFabricCanvas,
  } as unknown as typeof import("fabric");
}

/** Renderer stub recording load + per-page render calls. */
class FakeRenderer {
  loaded = 0;
  renderCalls: Array<{ page: number; scale: number }> = [];
  async loadDocument() {
    this.loaded += 1;
  }
  async renderPageToDataURL(page: number, opts: { scale?: number } = {}) {
    this.renderCalls.push({ page, scale: opts.scale ?? 1 });
    return `data:image/png;base64,page${page}@${opts.scale ?? 1}`;
  }
  dispose() {}
}

function makeEl(): HTMLCanvasElement {
  // The pool only needs `replaceWith` on the element for rebind; a bare object
  // is enough since we never touch a real DOM here.
  return { replaceWith: () => {} } as unknown as HTMLCanvasElement;
}

function makePool(
  opts: Partial<{
    maxLive: number;
    maxBackgrounds: number;
    renderer: FakeRenderer;
    withBytes: boolean;
  }> = {}
) {
  const renderer = opts.renderer ?? new FakeRenderer();
  const pool = new PageRenderPool({
    ...(opts.withBytes === false ? {} : { pdfBytes: new Uint8Array([1, 2, 3]) }),
    ...(opts.maxLive !== undefined ? { maxLive: opts.maxLive } : {}),
    ...(opts.maxBackgrounds !== undefined ? { maxBackgrounds: opts.maxBackgrounds } : {}),
    fabric: fakeFabric(),
    createRenderer: () => renderer as unknown as never,
  });
  return { pool, renderer };
}

beforeEach(() => {
  FakeFabricCanvas.nextId = 0;
});

describe("PageRenderPool.acquire / release", () => {
  it("returns the same canvas for a repeated acquire of the same index", async () => {
    const { pool } = makePool();
    const a = await pool.acquire(0, makeEl());
    const b = await pool.acquire(0, makeEl());
    expect(a).toBe(b);
    expect(pool.liveCount).toBe(1);
  });

  it("recycles a released canvas instead of allocating a new one", async () => {
    const { pool } = makePool();
    const first = (await pool.acquire(0, makeEl())) as unknown as FakeFabricCanvas;
    expect(pool.liveCount).toBe(1);

    pool.release(0);
    expect(pool.liveCount).toBe(0);
    expect(pool.freeCount).toBe(1);
    expect(first.cleared).toBe(1); // cleared on release

    const reused = (await pool.acquire(1, makeEl())) as unknown as FakeFabricCanvas;
    expect(reused.id).toBe(first.id); // same instance recycled
    expect(pool.freeCount).toBe(0);
  });

  it("release of an unknown index is a no-op", async () => {
    const { pool } = makePool();
    await pool.acquire(0, makeEl());
    expect(() => pool.release(99)).not.toThrow();
    expect(pool.liveCount).toBe(1);
  });
});

describe("PageRenderPool LRU eviction", () => {
  it("never exceeds maxLive and evicts the least-recently-used canvas", async () => {
    const { pool } = makePool({ maxLive: 2 });
    const c0 = (await pool.acquire(0, makeEl())) as unknown as FakeFabricCanvas;
    await pool.acquire(1, makeEl());
    expect(pool.liveCount).toBe(2);

    // Touch index 1 so index 0 becomes the LRU victim.
    await pool.acquire(1, makeEl());
    // Acquire a 3rd page → cap exceeded → index 0 evicted (disposed).
    await pool.acquire(2, makeEl());

    expect(pool.liveCount).toBe(2);
    expect(c0.disposed).toBe(1);
    // Evicted canvas is disposed, NOT recycled.
    expect(pool.freeCount).toBe(0);
  });

  it("defaults to DEFAULT_MAX_LIVE", async () => {
    const { pool } = makePool({ maxLive: undefined });
    for (let i = 0; i < DEFAULT_MAX_LIVE + 3; i += 1) {
      // Always re-touch index 0 so it stays the most-recently-used and survives.
      await pool.acquire(i, makeEl());
      await pool.acquire(0, makeEl());
    }
    expect(pool.liveCount).toBeLessThanOrEqual(DEFAULT_MAX_LIVE);
  });
});

describe("PageRenderPool.renderBackground", () => {
  it("loads the document once and memoises per (index, scaleBucket)", async () => {
    const { pool, renderer } = makePool();

    const a = await pool.renderBackground(0, 2);
    const b = await pool.renderBackground(0, 2);
    expect(a).toBe(b);
    expect(renderer.loaded).toBe(1); // doc opened once
    expect(renderer.renderCalls).toHaveLength(1);
    // 0-based index → 1-based page for the renderer.
    expect(renderer.renderCalls[0]).toEqual({ page: 1, scale: 2 });
  });

  it("treats near-identical scales as the same bucket (cache hit)", async () => {
    const { pool, renderer } = makePool();
    await pool.renderBackground(0, 2.001);
    await pool.renderBackground(0, 2.002);
    expect(renderer.renderCalls).toHaveLength(1); // bucketed to the same key
  });

  it("renders distinct buckets for clearly different scales", async () => {
    const { pool, renderer } = makePool();
    await pool.renderBackground(0, 1);
    await pool.renderBackground(0, 3);
    expect(renderer.renderCalls).toHaveLength(2);
  });

  it("evicts the least-recently-used background beyond maxBackgrounds", async () => {
    const { pool, renderer } = makePool({ maxBackgrounds: 2 });
    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2);
    await pool.renderBackground(0, 2); // refresh page 0; page 1 becomes LRU
    await pool.renderBackground(2, 2); // evicts page 1

    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2); // evicted page must re-render
    expect(renderer.renderCalls.map((call) => call.page)).toEqual([1, 2, 3, 2]);
  });

  it("rejects when no pdfBytes were provided", async () => {
    const { pool } = makePool({ withBytes: false });
    await expect(pool.renderBackground(0, 2)).rejects.toThrow(/pdfBytes/);
  });
});

describe("PageRenderPool.replaceBytes", () => {
  it("invalidates only the changed pages' backgrounds, preserving live + free canvases", async () => {
    const { pool, renderer } = makePool();

    // Populate the background cache for three pages.
    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2);
    await pool.renderBackground(2, 2);
    expect(renderer.renderCalls).toHaveLength(3);
    expect(renderer.loaded).toBe(1);

    // One live + one recycled canvas — neither must be touched by replaceBytes.
    await pool.acquire(0, makeEl());
    await pool.acquire(1, makeEl());
    pool.release(1);
    expect(pool.liveCount).toBe(1);
    expect(pool.freeCount).toBe(1);

    pool.replaceBytes(new Uint8Array([9, 9, 9]), [2]);

    // Canvases are left intact (no re-create, no dispose).
    expect(pool.liveCount).toBe(1);
    expect(pool.freeCount).toBe(1);

    // Unchanged pages (0, 1) keep their memoised bitmaps → no re-render.
    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2);
    expect(renderer.renderCalls).toHaveLength(3);

    // The changed page (2) was invalidated → re-renders against reloaded bytes.
    await pool.renderBackground(2, 2);
    expect(renderer.renderCalls).toHaveLength(4);
    expect(renderer.renderCalls[3]).toEqual({ page: 3, scale: 2 });
    // Renderer was disposed + lazily reloaded once for the changed page.
    expect(renderer.loaded).toBe(2);
  });

  it("clears the entire background cache when no indices are given", async () => {
    const { pool, renderer } = makePool();
    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2);
    expect(renderer.renderCalls).toHaveLength(2);

    pool.replaceBytes(new Uint8Array([7]));

    // Every page re-renders (whole cache dropped).
    await pool.renderBackground(0, 2);
    await pool.renderBackground(1, 2);
    expect(renderer.renderCalls).toHaveLength(4);
  });

  it("is a no-op after dispose", () => {
    const { pool } = makePool();
    pool.dispose();
    expect(() => pool.replaceBytes(new Uint8Array([1]), [0])).not.toThrow();
  });
});

describe("PageRenderPool.dispose", () => {
  it("disposes live + free canvases and blocks further use", async () => {
    const { pool } = makePool();
    const live = (await pool.acquire(0, makeEl())) as unknown as FakeFabricCanvas;
    await pool.acquire(1, makeEl());
    pool.release(1);

    pool.dispose();
    expect(live.disposed).toBe(1);
    expect(pool.liveCount).toBe(0);
    expect(pool.freeCount).toBe(0);

    await expect(pool.acquire(2, makeEl())).rejects.toThrow(/dispose/);
    await expect(pool.renderBackground(0, 2)).rejects.toThrow(/dispose/);
  });
});

describe("PageRenderPool — déduplication des demandes en vol", () => {
  it("ne rasterise pas deux fois la même page en parallèle", async () => {
    const { pool, renderer } = makePool();
    const [a, b] = await Promise.all([
      pool.renderBackground(0, 2),
      pool.renderBackground(0, 2),
    ]);
    expect(a).toBe(b);
    expect(renderer.renderCalls).toHaveLength(1);
  });
});

// ── Renderer annulable (contrat du client worker) ───────────────────────────

/**
 * Renderer dont les rendus restent en vol jusqu'à ce que le test les termine :
 * il expose `cancelRender` (comme le client worker) et rejette alors la
 * promesse, exactement comme le fait le vrai client.
 */
class CancelableRenderer extends FakeRenderer {
  disposed = 0;
  readonly cancelCalls: Array<{ page: number; scale: number }> = [];
  protected readonly pending = new Map<
    string,
    { resolve: (value: string) => void; reject: (err: unknown) => void }
  >();

  override renderPageToDataURL(
    page: number,
    opts: { scale?: number } = {},
  ): Promise<string> {
    this.renderCalls.push({ page, scale: opts.scale ?? 1 });
    const key = `${page}@${opts.scale ?? 1}`;
    return new Promise<string>((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
    });
  }

  cancelRender(page: number, opts: { scale?: number } = {}): void {
    const key = `${page}@${opts.scale ?? 1}`;
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    this.cancelCalls.push({ page, scale: opts.scale ?? 1 });
    entry.reject(new RasterCancelledError("cancelled"));
  }

  /** Termine un rendu en vol avec `value`. */
  finish(page: number, scale: number, value: string): void {
    const key = `${page}@${scale}`;
    const entry = this.pending.get(key);
    if (!entry) throw new Error(`aucun rendu en vol pour ${key}`);
    this.pending.delete(key);
    entry.resolve(value);
  }

  override dispose(): void {
    this.disposed += 1;
    for (const entry of this.pending.values()) {
      entry.reject(new RasterCancelledError("disposed"));
    }
    this.pending.clear();
  }
}

/** Variante qui sait recharger un binaire sans être détruite (chemin worker). */
class ReloadableRenderer extends CancelableRenderer {
  readonly replaced: Array<ArrayBuffer | Uint8Array> = [];

  async replaceDocument(bytes: ArrayBuffer | Uint8Array): Promise<void> {
    this.replaced.push(bytes);
    // Un nouveau document périme les rendus en vol.
    for (const entry of this.pending.values()) {
      entry.reject(new RasterCancelledError("superseded"));
    }
    this.pending.clear();
  }
}

/** Laisse les microtâches s'exécuter jusqu'à ce que `pred()` soit vrai. */
async function waitFor(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !pred(); i += 1) {
    await Promise.resolve();
  }
  if (!pred()) throw new Error("waitFor: condition jamais atteinte");
}

function makeCancelablePool(renderer: CancelableRenderer) {
  const pool = new PageRenderPool({
    pdfBytes: new Uint8Array([1, 2, 3]),
    fabric: fakeFabric(),
    createRenderer: () => renderer as unknown as never,
  });
  return pool;
}

describe("PageRenderPool.cancelBackground", () => {
  it("annule le rendu en vol et re-rend à la demande suivante", async () => {
    const renderer = new CancelableRenderer();
    const pool = makeCancelablePool(renderer);

    const pending = pool.renderBackground(0, 2);
    await waitFor(() => renderer.renderCalls.length === 1);

    expect(pool.cancelBackground(0, 2)).toBe(true);
    expect(renderer.cancelCalls).toEqual([{ page: 1, scale: 2 }]);
    await expect(pending).rejects.toBeInstanceOf(RasterCancelledError);

    // L'entrée a été purgée du cache : une nouvelle demande re-rasterise.
    const again = pool.renderBackground(0, 2);
    await waitFor(() => renderer.renderCalls.length === 2);
    renderer.finish(1, 2, "re-rendered");
    await expect(again).resolves.toBe("re-rendered");

    pool.dispose();
  });

  it("est un no-op sur un rendu terminé, absent ou déjà annulé", async () => {
    const renderer = new CancelableRenderer();
    const pool = makeCancelablePool(renderer);

    expect(pool.cancelBackground(3, 2)).toBe(false); // jamais demandé

    const pending = pool.renderBackground(0, 2);
    await waitFor(() => renderer.renderCalls.length === 1);
    renderer.finish(1, 2, "done");
    await expect(pending).resolves.toBe("done");

    expect(pool.cancelBackground(0, 2)).toBe(false); // déjà résolu
    expect(renderer.cancelCalls).toHaveLength(0);

    pool.dispose();
  });

  it("n'annule rien après dispose()", async () => {
    const renderer = new CancelableRenderer();
    const pool = makeCancelablePool(renderer);
    pool.dispose();
    expect(pool.cancelBackground(0, 2)).toBe(false);
  });
});

describe("PageRenderPool.replaceBytes — rendu déporté", () => {
  it("recharge le binaire dans le renderer sans le détruire quand il le permet", async () => {
    const renderer = new ReloadableRenderer();
    const pool = makeCancelablePool(renderer);

    const page0 = pool.renderBackground(0, 2);
    const page1 = pool.renderBackground(1, 2);
    await waitFor(() => renderer.renderCalls.length === 2);

    const bytes = new Uint8Array([9, 9, 9]);
    pool.replaceBytes(bytes, [1]);

    // Le renderer survit : le worker garde son moteur wasm.
    expect(renderer.disposed).toBe(0);
    expect(renderer.replaced).toEqual([bytes]);
    // Les rendus en vol sont périmés (le document a changé sous eux).
    await expect(page0).rejects.toMatchObject({ reason: "superseded" });
    await expect(page1).rejects.toMatchObject({ reason: "superseded" });

    // Une nouvelle demande passe par le nouveau binaire, sans recharger le doc.
    const again = pool.renderBackground(1, 2);
    await waitFor(() => renderer.renderCalls.length === 3);
    renderer.finish(2, 2, "fresh");
    await expect(again).resolves.toBe("fresh");
    expect(renderer.loaded).toBe(1);

    pool.dispose();
  });

  it("annule les rendus en vol via le renderer quand il ne sait pas recharger", async () => {
    const renderer = new CancelableRenderer();
    const pool = makeCancelablePool(renderer);

    const pending = pool.renderBackground(0, 2);
    await waitFor(() => renderer.renderCalls.length === 1);

    pool.replaceBytes(new Uint8Array([7]), [0]);

    // Comportement historique : le renderer est détruit (donc ses rendus en vol).
    expect(renderer.disposed).toBe(1);
    await expect(pending).rejects.toBeInstanceOf(RasterCancelledError);
  });
});

describe("PageRenderPool — repli sans Worker", () => {
  it("utilise le renderer direct par défaut quand aucun Worker n'est disponible", async () => {
    // Pas de `createRenderer` : la fabrique par défaut doit retomber sur le
    // chemin direct (`PDFRenderer`) sans lever, sous jsdom (pas de Worker).
    const pool = new PageRenderPool({ pdfBytes: new Uint8Array([1, 2, 3]) });
    await expect(pool.renderBackground(0, 2)).resolves.toBe("default-direct:1@2");
    pool.dispose();
  });
});

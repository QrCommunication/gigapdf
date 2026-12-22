/**
 * Tests du module WORKER lui-même (`attachRasterWorker`), avec un faux moteur :
 * ils verrouillent ce que le client ne peut pas voir —
 *
 *  - la file FIFO et le rendu de la main entre deux jobs ;
 *  - un job annulé avant son tour n'est JAMAIS rasterisé (pas de CPU gaspillé) ;
 *  - un `cancel` portant sur un identifiant inconnu est ignoré ;
 *  - le dispatch de rendu est le miroir exact de `PDFRenderer` (mêmes branches) ;
 *  - un seul moteur + un seul document pour toutes les pages ;
 *  - les erreurs sont qualifiées (`fatal` = infrastructure, sinon rendu) ;
 *  - le buffer RGBA est transféré, pas copié.
 */

import { describe, it, expect } from "vitest";
import { attachRasterWorker } from "../raster-worker";
import type {
  RasterRenderRequest,
  RasterWorkerRequest,
  RasterWorkerResponse,
} from "../raster-worker-protocol";

/** PNG minimal mais valide (signature + IHDR) — suffit au worker. */
function fakePng(width = 4, height = 3): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([1, 2, 3, 4, 5, 6, 7, 8], 24);
  return bytes;
}

/** Faux `GigaPdfDoc` qui trace ses appels. */
function fakeDoc(calls: string[], options: { failRender?: boolean } = {}) {
  const png = fakePng();
  return {
    renderPage(page: number, scale: number) {
      calls.push(`renderPage:${page}@${scale}`);
      if (options.failRender) throw new Error("page hors limites");
      return png;
    },
    renderPageNoText(page: number, scale: number) {
      calls.push(`renderPageNoText:${page}@${scale}`);
      return png;
    },
    renderPageExcluding(page: number, indices: number[], scale: number) {
      calls.push(`renderPageExcluding:${page}[${indices.join(",")}]@${scale}`);
      return png;
    },
    renderPageExcludingMarkedContent(
      page: number,
      scale: number,
      skipText: boolean,
    ) {
      calls.push(`renderPageExcludingMarkedContent:${page}@${scale}:${skipText}`);
      return png;
    },
    renderPageNoTextRgba(page: number, scale: number) {
      calls.push(`renderPageNoTextRgba:${page}@${scale}`);
      return { width: 2, height: 1, rgba: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) };
    },
    textElements(page: number) {
      calls.push(`textElements:${page}`);
      return [{ index: 7 }, { index: 9 }];
    },
    close() {
      calls.push("close");
    },
  };
}

function makeWorker(
  options: {
    failEngine?: boolean;
    failRender?: boolean;
    /** Octets renvoyés par le moteur (défaut : un PNG valide). */
    pngBytes?: Uint8Array;
  } = {},
) {
  const calls: string[] = [];
  const responses: Array<{ message: RasterWorkerResponse; transfer: Transferable[] }> = [];
  const host = {
    onmessage: null as ((event: { data: RasterWorkerRequest }) => void) | null,
    postMessage(message: RasterWorkerResponse, transfer?: Transferable[]) {
      responses.push({ message, transfer: transfer ?? [] });
    },
  };
  let engineLoads = 0;
  attachRasterWorker(host, {
    loadEngine: async () => {
      engineLoads += 1;
      if (options.failEngine) throw new Error("wasm introuvable");
      return {
        open(bytes: Uint8Array) {
          calls.push(`open:${bytes.length}`);
          const doc = fakeDoc(calls, options);
          if (options.pngBytes) {
            doc.renderPage = () => options.pngBytes!;
          }
          return doc as unknown as never;
        },
      } as unknown as never;
    },
    // Microtâche : suffisant pour que les messages synchrones du test arrivent
    // avant le job suivant.
    yieldToEventLoop: () => Promise.resolve(),
  });

  const send = (message: RasterWorkerRequest) => host.onmessage?.({ data: message });
  const render = (overrides: Partial<RasterRenderRequest> = {}) =>
    send({
      type: "render",
      id: 1,
      page: 1,
      scale: 1,
      skipText: false,
      format: "png",
      ...overrides,
    } as RasterRenderRequest);

  return {
    calls,
    responses,
    send,
    render,
    get engineLoads() {
      return engineLoads;
    },
  };
}

/** Laisse les microtâches s'exécuter. */
async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

describe("attachRasterWorker", () => {
  it("ouvre le document une fois et partage un seul moteur pour toutes les pages", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1, 2, 3]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    worker.render({ id: 2, page: 1, scale: 2 });
    worker.render({ id: 3, page: 2, scale: 2 });
    await flush();

    expect(worker.engineLoads).toBe(1);
    expect(worker.calls.filter((c) => c.startsWith("open:"))).toEqual(["open:3"]);
    expect(worker.responses[0]).toEqual({
      message: { type: "loaded", id: 1 },
      transfer: [],
    });
    expect(
      worker.responses.filter((r) => r.message.type === "rendered"),
    ).toHaveLength(2);
  });

  it("renvoie une data URL PNG dont les octets sont ceux du moteur", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    worker.render({ id: 2, page: 3, scale: 1.5 });
    await flush();

    const rendered = worker.responses.find((r) => r.message.type === "rendered");
    expect(rendered).toBeDefined();
    const message = rendered!.message as Extract<
      RasterWorkerResponse,
      { type: "rendered" }
    >;
    expect(message.id).toBe(2);
    expect(message.width).toBe(4);
    expect(message.height).toBe(3);
    expect(message.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
    const binary = atob(message.dataUrl!.slice("data:image/png;base64,".length));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    expect(bytes).toEqual(fakePng());
  });

  it("renvoie des dimensions nulles quand le moteur ne produit pas un PNG", async () => {
    const junk = new Uint8Array([1, 2, 3, 4]);
    const worker = makeWorker({ pngBytes: junk });
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    worker.render({ id: 2 });
    await flush();

    const rendered = worker.responses.find((r) => r.message.type === "rendered");
    const message = rendered!.message as Extract<
      RasterWorkerResponse,
      { type: "rendered" }
    >;
    expect(message.width).toBe(0);
    expect(message.height).toBe(0);
    // Les octets sont quand même renvoyés tels quels (base64 standard).
    const binary = atob(message.dataUrl!.slice("data:image/png;base64,".length));
    expect(Uint8Array.from(binary, (c) => c.charCodeAt(0))).toEqual(junk);
  });

  it("ne rasterise jamais un job annulé avant son tour", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();

    worker.render({ id: 2, page: 1 });
    worker.render({ id: 3, page: 2 }); // en file derrière le job 2
    worker.send({ type: "cancel", id: 3 }); // annulé avant de démarrer
    await flush();

    expect(worker.calls.filter((c) => c.startsWith("renderPage:"))).toEqual([
      "renderPage:1@1",
    ]);
    expect(
      worker.responses.some(
        (r) => r.message.type === "cancelled" && r.message.id === 3,
      ),
    ).toBe(true);
    expect(
      worker.responses.some(
        (r) => r.message.type === "rendered" && r.message.id === 3,
      ),
    ).toBe(false);
  });

  it("ignore un cancel portant sur un identifiant inconnu", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();

    worker.send({ type: "cancel", id: 999 });
    await flush();

    expect(
      worker.responses.some((r) => r.message.type === "cancelled"),
    ).toBe(false);
    // Le worker reste utilisable.
    worker.render({ id: 2, page: 1 });
    await flush();
    expect(
      worker.responses.some(
        (r) => r.message.type === "rendered" && r.message.id === 2,
      ),
    ).toBe(true);
  });

  it("applique le même dispatch que PDFRenderer", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();

    worker.render({ id: 2, page: 1, scale: 2 });
    await flush();
    worker.render({ id: 3, page: 1, scale: 2, skipText: true });
    await flush();
    worker.render({ id: 4, page: 1, scale: 2, excludeIndices: [3] });
    await flush();
    worker.render({
      id: 5,
      page: 1,
      scale: 2,
      skipText: true,
      excludeIndices: [3],
    });
    await flush();
    worker.render({
      id: 6,
      page: 1,
      scale: 2,
      excludeMarkedContent: true,
      skipText: true,
    });
    await flush();

    expect(worker.calls).toContain("renderPage:1@2");
    expect(worker.calls).toContain("renderPageNoText:1@2");
    expect(worker.calls).toContain("renderPageExcluding:1[3]@2");
    // skipText + excludeIndices : union des indices de runs de texte (7, 9).
    expect(worker.calls).toContain("renderPageExcluding:1[7,9,3]@2");
    expect(worker.calls).toContain(
      "renderPageExcludingMarkedContent:1@2:true",
    );
  });

  it("transfère le buffer RGBA et signale les rasters non supportés", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();

    worker.render({ id: 2, page: 1, format: "rgba" });
    await flush();
    const rgba = worker.responses.find(
      (r) => r.message.type === "rendered" && r.message.id === 2,
    );
    expect(rgba).toBeDefined();
    const message = rgba!.message as Extract<
      RasterWorkerResponse,
      { type: "rendered" }
    >;
    expect(message.width).toBe(2);
    expect(message.height).toBe(1);
    expect(message.rgba).toBeInstanceOf(ArrayBuffer);
    // Zéro copie : le buffer voyage dans la liste de transfert.
    expect(rgba!.transfer).toEqual([message.rgba]);

    // Options non supportées en RGBA (comme `PDFRenderer.renderPageToRgba`) :
    // dimensions nulles ⇒ l'appelant retombe sur le PNG.
    worker.render({ id: 3, page: 1, format: "rgba", excludeIndices: [1] });
    await flush();
    const unsupported = worker.responses.find(
      (r) => r.message.type === "rendered" && r.message.id === 3,
    );
    const unsupportedMessage = unsupported!.message as Extract<
      RasterWorkerResponse,
      { type: "rendered" }
    >;
    expect(unsupportedMessage.width).toBe(0);
    expect(unsupportedMessage.height).toBe(0);
    expect(unsupportedMessage.rgba).toBeUndefined();
    expect(worker.calls.some((c) => c.startsWith("renderPageNoTextRgba"))).toBe(
      true,
    );
  });

  it("qualifie une panne de moteur comme fatale et une erreur de rendu comme non fatale", async () => {
    const broken = makeWorker({ failEngine: true });
    broken.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    expect(broken.responses[0]?.message).toMatchObject({
      type: "error",
      id: 1,
      fatal: true,
    });

    const failing = makeWorker({ failRender: true });
    failing.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    failing.render({ id: 2, page: 9 });
    await flush();
    const error = failing.responses.find((r) => r.message.type === "error");
    expect(error?.message).toMatchObject({
      type: "error",
      id: 2,
      fatal: false,
      message: "page hors limites",
    });
  });

  it("ferme l'ancien document quand un nouveau binaire est chargé", async () => {
    const worker = makeWorker();
    worker.send({
      type: "load",
      id: 1,
      bytes: new Uint8Array([1, 2]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();
    worker.send({
      type: "load",
      id: 2,
      bytes: new Uint8Array([1, 2, 3]).buffer,
      wasmUrl: "/gigapdf.wasm",
    });
    await flush();

    expect(worker.calls.filter((c) => c.startsWith("open:"))).toEqual([
      "open:2",
      "open:3",
    ]);
    expect(worker.calls.filter((c) => c === "close")).toHaveLength(1);
    // Un seul moteur, même après un rechargement de document.
    expect(worker.engineLoads).toBe(1);
  });

  it("signale une erreur non fatale quand aucun document n'est chargé", async () => {
    const worker = makeWorker();
    worker.render({ id: 1, page: 1 });
    await flush();
    expect(worker.responses[0]?.message).toMatchObject({
      type: "error",
      id: 1,
      fatal: false,
    });
  });
});

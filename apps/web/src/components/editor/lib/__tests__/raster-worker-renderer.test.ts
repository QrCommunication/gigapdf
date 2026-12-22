/**
 * Contrat du renderer de raster déporté dans un Web Worker.
 *
 * Ces tests n'utilisent PAS le vrai moteur wasm : le Worker est un faux
 *(scripté) qui enregistre les messages reçus et répond à la demande. Ils
 * verrouillent donc le PROTOCOLE et les garanties du client :
 *
 *  - un seul message `load` par document, octets transférés (copie dédiée) ;
 *  - déduplication des demandes identiques en vol (une page n'est rasterisée
 *    qu'une fois) ;
 *  - annulation (message `cancel`, rejet de l'appelant, réponse tardive ignorée) ;
 *  - repli sans erreur sur le chemin direct (thread principal) dès que le Worker
 *    est indisponible, casse, ou signale une panne fatale ;
 *  - `dispose()` termine le worker et ne laisse aucune promesse en suspens.
 *
 * L'équivalence PIXEL avec le chemin direct est vérifiée ailleurs, sur le vrai
 * moteur (`raster-worker-real-engine.test.ts`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createRasterRenderer,
  RasterCancelledError,
} from "../raster-worker-renderer";
import type {
  RasterLoadRequest,
  RasterRenderRequest,
  RasterWorkerRequest,
  RasterWorkerResponse,
} from "../raster-worker-protocol";
import type { SharedRenderer } from "../page-render-pool";

// `@giga-pdf/canvas` n'est chargé que par la fabrique de repli PAR DÉFAUT
// (import dynamique) : on le remplace par un stub léger pour ne jamais charger
// fabric/react dans ce fichier.
vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    async loadDocument(): Promise<void> {}
    async renderPageToDataURL(
      page: number,
      options: { scale?: number } = {},
    ): Promise<string> {
      return `default-direct:${page}@${options.scale ?? 1}`;
    }
    dispose(): void {}
  },
}));

// ── Faux Worker (même thread, livraison asynchrone) ─────────────────────────

class FakeWorker {
  static instances: FakeWorker[] = [];

  onmessage: ((event: { data: RasterWorkerResponse }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  /** Messages reçus du thread principal, dans l'ordre. */
  readonly posted: RasterWorkerRequest[] = [];
  /** Liste de transfert associée à chaque message posté. */
  readonly transfers: Transferable[][] = [];
  terminated = 0;
  /** Quand `false`, le worker ne répond plus : le test pilote les réponses. */
  autoRespond = true;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: RasterWorkerRequest, transfer?: Transferable[]): void {
    this.posted.push(message);
    this.transfers.push(transfer ?? []);
    if (!this.autoRespond) return;
    if (message.type === "load") {
      this.emit({ type: "loaded", id: message.id });
    } else if (message.type === "render") {
      this.emit({
        type: "rendered",
        id: message.id,
        width: 4,
        height: 3,
        dataUrl: `worker:${message.page}@${message.scale}:${message.skipText}`,
      });
    }
  }

  /** Livre une réponse au thread principal (asynchrone, comme un vrai worker). */
  emit(response: RasterWorkerResponse): void {
    queueMicrotask(() => {
      this.onmessage?.({ data: response });
    });
  }

  terminate(): void {
    this.terminated += 1;
  }

  get renders(): RasterRenderRequest[] {
    return this.posted.filter(
      (m): m is RasterRenderRequest => m.type === "render",
    );
  }

  get loads(): RasterLoadRequest[] {
    return this.posted.filter((m): m is RasterLoadRequest => m.type === "load");
  }
}

// ── Faux renderer direct (chemin actuel, thread principal) ──────────────────

class FakeDirectRenderer {
  loaded = 0;
  disposed = 0;
  readonly renders: Array<{ page: number; scale: number }> = [];
  /** Fait échouer la PROCHAINE demande (erreur de rendu). */
  failNext: Error | null = null;
  /** Fait échouer le prochain `loadDocument` (binaire invalide). */
  failLoad: Error | null = null;

  async loadDocument(): Promise<void> {
    if (this.failLoad) {
      const err = this.failLoad;
      this.failLoad = null;
      throw err;
    }
    this.loaded += 1;
  }

  async renderPageToDataURL(
    page: number,
    options: { scale?: number } = {},
  ): Promise<string> {
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    this.renders.push({ page, scale: options.scale ?? 1 });
    return `direct:${page}@${options.scale ?? 1}`;
  }

  renderPageToRgba(
    page: number,
    options: { scale?: number } = {},
  ): { width: number; height: number; rgba: Uint8Array } {
    this.renders.push({ page, scale: options.scale ?? 1 });
    return { width: 2, height: 1, rgba: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) };
  }

  dispose(): void {
    this.disposed += 1;
  }
}

function makeRenderer(options: {
  worker?: () => FakeWorker;
  direct?: FakeDirectRenderer;
  useWorker?: boolean;
} = {}) {
  const direct = options.direct ?? new FakeDirectRenderer();
  const workers: FakeWorker[] = [];
  const renderer = createRasterRenderer({
    createFallbackRenderer: () => direct as unknown as SharedRenderer,
    ...(options.worker
      ? {
          createWorker: () => {
            const worker = options.worker!();
            workers.push(worker);
            return worker as unknown as Worker;
          },
        }
      : {}),
    ...(options.useWorker !== undefined ? { useWorker: options.useWorker } : {}),
  });
  return { renderer, direct, workers };
}

/** Accuse réception du `load` en vol (worker piloté à la main). */
function ackLoad(worker: FakeWorker, index = 0): void {
  const load = worker.loads[index];
  if (!load) throw new Error("aucun message load à acquitter");
  worker.emit({ type: "loaded", id: load.id });
}

const BYTES = new Uint8Array([1, 2, 3, 4]);

beforeEach(() => {
  FakeWorker.instances = [];
});

describe("createRasterRenderer — chemin worker", () => {
  it("route les rendus par le worker sans jamais toucher le renderer direct", async () => {
    const { renderer, direct, workers } = makeRenderer({
      worker: () => new FakeWorker(),
    });
    expect(renderer.usesWorker).toBe(true);

    await renderer.loadDocument(BYTES);
    await expect(renderer.renderPageToDataURL(1, { scale: 2 })).resolves.toBe(
      "worker:1@2:false",
    );

    expect(workers[0]!.renders).toHaveLength(1);
    expect(direct.loaded).toBe(0);
    expect(direct.renders).toHaveLength(0);
  });

  it("envoie les octets du PDF une seule fois, en copie transférée", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;

    await renderer.loadDocument(BYTES);
    await renderer.renderPageToDataURL(1, { scale: 1 });
    await renderer.renderPageToDataURL(2, { scale: 1 });

    // Un seul `load` pour tout le document, pas un par page.
    expect(worker.loads).toHaveLength(1);
    const load = worker.loads[0]!;
    expect(new Uint8Array(load.bytes)).toEqual(BYTES);
    // Copie dédiée : les octets du thread principal restent intacts.
    expect(load.bytes).not.toBe(BYTES.buffer);
    expect(Array.from(BYTES)).toEqual([1, 2, 3, 4]);
    // … et transférée (zéro copie vers le worker).
    expect(worker.transfers[worker.posted.indexOf(load)]).toEqual([load.bytes]);
  });

  it("déduplique les demandes identiques en vol (une seule rasterisation)", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);

    const [a, b] = await Promise.all([
      renderer.renderPageToDataURL(3, { scale: 2 }),
      renderer.renderPageToDataURL(3, { scale: 2 }),
    ]);

    expect(a).toBe(b);
    expect(worker.renders).toHaveLength(1);

    // Des options différentes = une demande distincte.
    await renderer.renderPageToDataURL(3, { scale: 2, skipText: true });
    expect(worker.renders).toHaveLength(2);
    expect(worker.renders[1]).toMatchObject({ page: 3, scale: 2, skipText: true });
  });

  it("annule une demande en vol et ignore sa réponse tardive", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const pending = renderer.renderPageToDataURL(2, { scale: 2 });
    const request = worker.renders[0]!;
    renderer.cancelRender(2, { scale: 2 });

    expect(
      worker.posted.some((m) => m.type === "cancel" && m.id === request.id),
    ).toBe(true);
    await expect(pending).rejects.toBeInstanceOf(RasterCancelledError);

    // Réponse arrivée APRÈS l'annulation : ignorée, aucune promesse en suspens.
    worker.emit({
      type: "rendered",
      id: request.id,
      width: 4,
      height: 3,
      dataUrl: "late",
    });
    await Promise.resolve();

    // Le worker reste utilisable pour la demande suivante.
    worker.autoRespond = true;
    await expect(renderer.renderPageToDataURL(2, { scale: 2 })).resolves.toBe(
      "worker:2@2:false",
    );
  });

  it("ne coupe pas le rendu tant qu'un autre appelant attend la même page", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);

    const first = renderer.renderPageToDataURL(2, { scale: 2 });
    const second = renderer.renderPageToDataURL(2, { scale: 2 });
    renderer.cancelRender(2, { scale: 2 });

    await expect(first).rejects.toBeInstanceOf(RasterCancelledError);
    await expect(second).resolves.toBe("worker:2@2:false");
    expect(worker.renders).toHaveLength(1);
    expect(worker.posted.some((m) => m.type === "cancel")).toBe(false);
  });

  it("annule sans effet une demande absente ou déjà terminée", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);

    renderer.cancelRender(7, { scale: 2 }); // jamais demandée
    await renderer.renderPageToDataURL(1, { scale: 2 });
    renderer.cancelRender(1, { scale: 2 }); // déjà résolue

    expect(worker.posted.some((m) => m.type === "cancel")).toBe(false);
  });

  it("retransmet les options de rendu et transfère le buffer RGBA", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const pending = renderer.renderPageToRgbaAsync(1, { scale: 1.5 });
    const request = worker.renders[0]!;
    expect(request).toMatchObject({
      page: 1,
      scale: 1.5,
      skipText: false,
      format: "rgba",
    });

    const pixels = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    worker.emit({
      type: "rendered",
      id: request.id,
      width: 2,
      height: 1,
      rgba: pixels.buffer,
    });

    await expect(pending).resolves.toEqual({
      width: 2,
      height: 1,
      rgba: pixels,
    });
  });

  it("renvoie null quand le worker ne sait pas produire le raster demandé", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const pending = renderer.renderPageToRgbaAsync(1, { scale: 1, excludeIndices: [3] });
    const request = worker.renders[0]!;
    expect(request.excludeIndices).toEqual([3]);
    // Même contrat que `PDFRenderer.renderPageToRgba` : null → repli PNG côté appelant.
    worker.emit({ type: "rendered", id: request.id, width: 0, height: 0 });

    await expect(pending).resolves.toBeNull();
  });

  it("périme les demandes en vol quand le document est rechargé", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const pending = renderer.renderPageToDataURL(1, { scale: 1 });
    const reloading = renderer.loadDocument(new Uint8Array([9, 9, 9]));

    expect(worker.loads).toHaveLength(2);
    await expect(pending).rejects.toMatchObject({
      name: "RasterCancelledError",
      reason: "superseded",
    });

    ackLoad(worker, 1);
    await reloading;
    // Le worker n'est PAS détruit : il garde son moteur wasm pour le nouveau binaire.
    expect(worker.terminated).toBe(0);
  });

  it("ignore les réponses d'identifiants inconnus", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);

    worker.emit({
      type: "rendered",
      id: 9999,
      width: 1,
      height: 1,
      dataUrl: "ghost",
    });
    await Promise.resolve();

    await expect(renderer.renderPageToDataURL(1, { scale: 1 })).resolves.toBe(
      "worker:1@1:false",
    );
  });

  it("déduplique les demandes RGBA identiques en vol (page active rechargée)", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const first = renderer.renderPageToRgbaAsync(1, { scale: 2 });
    const second = renderer.renderPageToRgbaAsync(1, { scale: 2 });
    expect(worker.renders).toHaveLength(1);

    const pixels = new Uint8Array([9, 8, 7, 6]);
    worker.emit({
      type: "rendered",
      id: worker.renders[0]!.id,
      width: 1,
      height: 1,
      rgba: pixels.buffer,
    });

    // Les DEUX appelants reçoivent les mêmes pixels, pour UN seul message worker.
    await expect(first).resolves.toEqual({ width: 1, height: 1, rgba: pixels });
    await expect(second).resolves.toEqual({ width: 1, height: 1, rgba: pixels });
  });

  it("annule puis re-demande la MÊME clé : la nouvelle demande survit", async () => {
    // Cas réel de la page active : l'utilisateur change de page (annulation)
    // puis revient sur la page quittée — la nouvelle demande ne doit PAS être
    // annulée par l'annulation de l'ancienne.
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const stale = renderer.renderPageToRgbaAsync(1, { scale: 2 });
    renderer.cancelRender(1, { scale: 2 });
    await expect(stale).rejects.toBeInstanceOf(RasterCancelledError);

    // Nouvelle demande sur la même clé : un NOUVEL identifiant, toujours en vol.
    const fresh = renderer.renderPageToRgbaAsync(1, { scale: 2 });
    const freshRequest = worker.renders[1]!;
    expect(freshRequest.id).not.toBe(worker.renders[0]!.id);

    // La réponse tardive de l'ancienne demande est ignorée…
    worker.emit({
      type: "rendered",
      id: worker.renders[0]!.id,
      width: 1,
      height: 1,
      rgba: new Uint8Array([1, 1, 1, 1]).buffer,
    });
    // …et la nouvelle aboutit normalement.
    const pixels = new Uint8Array([2, 2, 2, 2]);
    worker.emit({
      type: "rendered",
      id: freshRequest.id,
      width: 1,
      height: 1,
      rgba: pixels.buffer,
    });

    await expect(fresh).resolves.toEqual({ width: 1, height: 1, rgba: pixels });
  });

  it("rejette les demandes en vol et termine le worker à dispose()", async () => {
    const { renderer, workers } = makeRenderer({ worker: () => new FakeWorker() });
    const worker = workers[0]!;
    worker.autoRespond = false;
    const loading = renderer.loadDocument(BYTES);
    ackLoad(worker);
    await loading;

    const pending = renderer.renderPageToDataURL(1, { scale: 1 });
    renderer.dispose();

    await expect(pending).rejects.toMatchObject({
      name: "RasterCancelledError",
      reason: "disposed",
    });
    expect(worker.terminated).toBe(1);
    // `terminate()` suffit : aucun message n'est envoyé à un worker mort.
    expect(worker.posted.some((m) => m.type === "cancel")).toBe(false);
    await expect(renderer.renderPageToDataURL(1, { scale: 1 })).rejects.toThrow(
      /dispose/,
    );

    renderer.dispose(); // idempotent
    expect(worker.terminated).toBe(1);
  });
});

describe("createRasterRenderer — repli sur le chemin direct", () => {
  it("utilise le renderer direct quand aucun Worker n'est disponible", async () => {
    const { renderer, direct, workers } = makeRenderer();
    expect(renderer.usesWorker).toBe(false);
    expect(workers).toHaveLength(0);

    await renderer.loadDocument(BYTES);
    await expect(renderer.renderPageToDataURL(1, { scale: 2 })).resolves.toBe(
      "direct:1@2",
    );
    expect(direct.loaded).toBe(1);
    expect(direct.renders).toEqual([{ page: 1, scale: 2 }]);

    renderer.dispose();
    expect(direct.disposed).toBe(1);
  });

  it("utilise le vrai PDFRenderer par défaut quand le Worker est indisponible", async () => {
    // Aucun `createFallbackRenderer` : la fabrique par défaut importe
    // `@giga-pdf/canvas` (stubé ci-dessus).
    const renderer = createRasterRenderer();
    expect(renderer.usesWorker).toBe(false);
    await renderer.loadDocument(BYTES);
    await expect(renderer.renderPageToDataURL(4, { scale: 1.5 })).resolves.toBe(
      "default-direct:4@1.5",
    );
    renderer.dispose();
  });

  it("retombe sur le chemin direct quand le constructeur du Worker lève", async () => {
    const direct = new FakeDirectRenderer();
    const renderer = createRasterRenderer({
      createWorker: () => {
        throw new Error("Worker bloqué par la CSP");
      },
      createFallbackRenderer: () => direct as unknown as SharedRenderer,
    });

    expect(renderer.usesWorker).toBe(false);
    await renderer.loadDocument(BYTES);
    await expect(renderer.renderPageToDataURL(1, { scale: 1 })).resolves.toBe(
      "direct:1@1",
    );
  });

  it("bascule définitivement quand le worker signale une panne fatale au chargement", async () => {
    const { renderer, direct, workers } = makeRenderer({
      worker: () => new FakeWorker(),
    });
    const worker = workers[0]!;
    worker.autoRespond = false;

    const loading = renderer.loadDocument(BYTES);
    worker.emit({
      type: "error",
      id: worker.loads[0]!.id,
      message: "wasm introuvable",
      fatal: true,
    });
    await loading;

    expect(renderer.usesWorker).toBe(false);
    expect(worker.terminated).toBe(1);
    expect(direct.loaded).toBe(1);

    await expect(renderer.renderPageToDataURL(1, { scale: 2 })).resolves.toBe(
      "direct:1@2",
    );
    expect(worker.renders).toHaveLength(0);
  });

  it("rejoue sur le chemin direct une demande dont le worker a échoué", async () => {
    const { renderer, direct, workers } = makeRenderer({
      worker: () => new FakeWorker(),
    });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);
    worker.autoRespond = false;

    const pending = renderer.renderPageToDataURL(1, { scale: 2 });
    worker.emit({
      type: "error",
      id: worker.renders[0]!.id,
      message: "page hors limites",
      fatal: false,
    });

    await expect(pending).resolves.toBe("direct:1@2");
    expect(direct.loaded).toBe(1);
    // Erreur de RENDU : le worker reste vivant pour les pages suivantes.
    expect(worker.terminated).toBe(0);
  });

  it("propage l'erreur du chemin direct quand le rejeu échoue aussi", async () => {
    const direct = new FakeDirectRenderer();
    direct.failNext = new Error("page hors limites");
    const { renderer, workers } = makeRenderer({
      worker: () => new FakeWorker(),
      direct,
    });
    const worker = workers[0]!;
    await renderer.loadDocument(BYTES);
    worker.autoRespond = false;

    const pending = renderer.renderPageToDataURL(9, { scale: 2 });
    worker.emit({
      type: "error",
      id: worker.renders[0]!.id,
      message: "page hors limites",
      fatal: false,
    });

    await expect(pending).rejects.toThrow("page hors limites");
  });

  it("bascule sur le chemin direct quand le worker lève une erreur non gérée", async () => {
    const { renderer, direct, workers } = makeRenderer({
      worker: () => new FakeWorker(),
    });
    const worker = workers[0]!;
    worker.autoRespond = false;

    const loading = renderer.loadDocument(BYTES);
    const pending = renderer.renderPageToDataURL(1, { scale: 2 });
    worker.onerror?.({ message: "boom" });

    await loading;
    await expect(pending).resolves.toBe("direct:1@2");
    expect(renderer.usesWorker).toBe(false);
    expect(worker.terminated).toBe(1);
    expect(direct.loaded).toBe(1);
  });

  it("bascule sur le chemin direct quand le worker reste muet (chien de garde)", async () => {
    const direct = new FakeDirectRenderer();
    const worker = new FakeWorker();
    worker.autoRespond = false; // worker qui ne répond JAMAIS
    const renderer = createRasterRenderer({
      createWorker: () => worker as unknown as Worker,
      createFallbackRenderer: () => direct as unknown as SharedRenderer,
      loadTimeoutMs: 10,
      renderTimeoutMs: 10,
    });

    // Sans chien de garde, cette promesse ne se réglerait jamais.
    await renderer.loadDocument(BYTES);

    expect(renderer.usesWorker).toBe(false);
    expect(worker.terminated).toBe(1);
    expect(direct.loaded).toBe(1);
    await expect(renderer.renderPageToDataURL(1, { scale: 2 })).resolves.toBe(
      "direct:1@2",
    );
  });

  it("rejoue sur le chemin direct un rendu resté sans réponse", async () => {
    const direct = new FakeDirectRenderer();
    const worker = new FakeWorker();
    const renderer = createRasterRenderer({
      createWorker: () => worker as unknown as Worker,
      createFallbackRenderer: () => direct as unknown as SharedRenderer,
      loadTimeoutMs: 10_000,
      renderTimeoutMs: 10,
    });
    await renderer.loadDocument(BYTES); // acquitté normalement
    worker.autoRespond = false;

    const pending = renderer.renderPageToDataURL(1, { scale: 2 });
    await expect(pending).resolves.toBe("direct:1@2");
    expect(worker.terminated).toBe(1);
  });

  it("expose le raster RGBA synchrone du chemin direct via la variante async", async () => {
    // SSR / jsdom / navigateur restreint : pas de Worker, donc `DirectRenderer`.
    // L'éditeur appelle la variante async ; elle doit rendre les MÊMES pixels
    // que `renderPageToRgba` (ici le stub `FakeDirectRenderer`).
    const { renderer, direct } = makeRenderer();
    expect(renderer.usesWorker).toBe(false);
    await renderer.loadDocument(BYTES);

    await expect(renderer.renderPageToRgbaAsync(3, { scale: 2 })).resolves.toEqual({
      width: 2,
      height: 1,
      rgba: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    expect(direct.renders).toEqual([{ page: 3, scale: 2 }]);
  });

  it("renvoie null sur le chemin direct quand le renderer n'expose pas le raster RGBA", async () => {
    // Renderer « léger » (raster serveur, stub de test) : l'appelant doit
    // retomber sur le chemin PNG sans erreur.
    const light = {
      async loadDocument(): Promise<void> {},
      async renderPageToDataURL(page: number): Promise<string> {
        return `light:${page}`;
      },
      dispose(): void {},
    };
    const renderer = createRasterRenderer({
      useWorker: false,
      createFallbackRenderer: () => light as unknown as SharedRenderer,
    });
    await renderer.loadDocument(BYTES);

    await expect(renderer.renderPageToRgbaAsync(1, { scale: 1 })).resolves.toBeNull();
    await expect(renderer.renderPageToDataURL(1, { scale: 1 })).resolves.toBe("light:1");
  });

  it("propage l'erreur de chargement du chemin direct quand le repli échoue aussi", async () => {
    const direct = new FakeDirectRenderer();
    direct.failLoad = new Error("PDF invalide");
    const { renderer, workers } = makeRenderer({
      worker: () => new FakeWorker(),
      direct,
    });
    const worker = workers[0]!;
    worker.autoRespond = false;

    const loading = renderer.loadDocument(BYTES);
    worker.emit({
      type: "error",
      id: worker.loads[0]!.id,
      message: "binaire invalide",
      fatal: true,
    });

    await expect(loading).rejects.toThrow("PDF invalide");
  });
});

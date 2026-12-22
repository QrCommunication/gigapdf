/**
 * raster-worker-renderer.ts
 *
 * Client (thread principal) du worker de raster : il implémente le MÊME contrat
 * que `PDFRenderer` ({@link SharedRenderer}), si bien que le
 * {@link ./page-render-pool.ts pool} — ou n'importe quel autre consommateur —
 * n'a rien à savoir du mode de rendu.
 *
 * Garanties :
 *
 *  - **Déduplication** : deux demandes identiques (`page` + options + format)
 *    en vol partagent UN SEUL message worker (une page n'est jamais rasterisée
 *    deux fois en parallèle) ; chaque appelant a sa propre promesse.
 *  - **Annulation** : `cancelRender(page, options)` abandonne UN appelant (le
 *    plus ancien) et ne demande au worker d'arrêter le travail que lorsque plus
 *    personne n'attend la page — donc jamais de CPU gaspillé, jamais de file
 *    bloquée par une page devenue inutile. Les réponses obsolètes (identifiant
 *    inconnu, demande annulée ou périmée) sont ignorées.
 *  - **Repli** : si le Worker est indisponible (SSR, jsdom, navigateur
 *    restreint), s'il casse, ou s'il signale une panne fatale, le rendu
 *    repasse par le chemin direct historique (`PDFRenderer` sur le thread
 *    principal). Aucune erreur n'est levée et les pixels sont identiques.
 *  - **Périmétrie** : `loadDocument` / `replaceDocument` annule les rendus en
 *    vol (le document a changé sous eux) sans détruire le worker.
 *  - **dispose()** : termine le worker, rejette les demandes en vol, libère le
 *    renderer de repli. Aucune fuite.
 */

import { clientLogger } from "@/lib/client-logger";
import type { SharedRenderer } from "./page-render-pool";
import {
  DEFAULT_RASTER_WASM_URL,
  type RasterOutputFormat,
  type RasterRenderOptions,
  type RasterWorkerRequest,
  type RasterWorkerResponse,
} from "./raster-worker-protocol";

/** Raison d'un abandon de demande. */
export type RasterCancelReason = "cancelled" | "superseded" | "disposed";

/**
 * Erreur d'abandon d'une demande de raster. Distincte d'une erreur de rendu :
 * l'appelant peut l'ignorer silencieusement (la page est sortie du viewport,
 * le document a changé, le composant a été démonté).
 */
export class RasterCancelledError extends Error {
  readonly reason: RasterCancelReason;

  constructor(reason: RasterCancelReason, message?: string) {
    super(message ?? `Raster abandonné (${reason})`);
    this.name = "RasterCancelledError";
    this.reason = reason;
  }
}

type RasterPixels = { width: number; height: number; rgba: Uint8Array };
type RasterResult = string | RasterPixels | null;

/** Contrat du renderer de raster (worker ou direct). */
export interface RasterRenderer extends SharedRenderer {
  /**
   * Variante ASYNCHRONE du `renderPageToRgba` de {@link SharedRenderer} : le
   * raster déporté ne peut pas être synchrone. Le contrat partagé (synchrone,
   * utilisé tel quel par `editor-canvas`) n'est PAS modifié : un `RasterRenderer`
   * ne l'implémente donc pas, et les appelants qui font
   * `renderer.renderPageToRgba?.(…)` retombent sur le chemin PNG — comme
   * aujourd'hui avec un renderer qui ne l'expose pas.
   */
  renderPageToRgbaAsync(
    pageNumber: number,
    options?: RasterRenderOptions,
  ): Promise<RasterPixels | null>;
  /**
   * Abandonne UNE demande en vol pour `(pageNumber, options)` — la plus
   * ancienne. No-op si aucune demande correspondante n'est en vol.
   */
  cancelRender(pageNumber: number, options?: RasterRenderOptions): void;
  /** `true` tant que les rendus passent réellement par un Worker. */
  readonly usesWorker: boolean;
  /** Recharge un binaire sans détruire le worker (absent du chemin direct). */
  replaceDocument?(source: ArrayBuffer | Uint8Array): Promise<void>;
}

export interface CreateRasterRendererOptions {
  /**
   * Fabrique du Worker (injectée en test). Par défaut :
   * `new Worker(new URL("./raster-worker.ts", import.meta.url))` — le worker
   * est bundlé à part par webpack/turbopack.
   */
  createWorker?: () => Worker;
  /** Fabrique du renderer de repli (chemin direct). Par défaut `PDFRenderer`. */
  createFallbackRenderer?: () => SharedRenderer | Promise<SharedRenderer>;
  /** URL du wasm (défaut `/gigapdf.wasm`, comme `PDFRenderer`). */
  wasmUrl?: string;
  /** Force le chemin direct (`false`) — utile pour tests et kill-switch. */
  useWorker?: boolean;
  /**
   * Délai maximal d'acquittement d'un `load` par le worker (défaut 20 s). Un
   * worker muet — module jamais exécuté, wasm injoignable, minifieur qui a
   * supprimé l'auto-branchement… — ne doit JAMAIS geler l'interface : au-delà,
   * le client termine le worker et bascule sur le chemin direct.
   */
  loadTimeoutMs?: number;
  /**
   * Filet de sécurité pour un rendu qui ne répondrait jamais (défaut 180 s).
   * Très au-dessus des rasters légitimes (quelques secondes par page) : il ne
   * sert qu'à transformer un gel silencieux en repli sur le chemin direct.
   */
  renderTimeoutMs?: number;
}

const FORMATS: readonly RasterOutputFormat[] = ["png", "rgba"];

/** Délai maximal d'acquittement d'un `load` par le worker (wasm + ouverture). */
const DEFAULT_LOAD_TIMEOUT_MS = 30_000;
/** Filet de sécurité pour un rendu qui ne répondrait jamais. */
const DEFAULT_RENDER_TIMEOUT_MS = 180_000;

function jobKey(
  page: number,
  options: RasterRenderOptions,
  format: RasterOutputFormat,
): string {
  const scale = options.scale ?? 1;
  const skipText = options.skipText ?? false;
  const marked = options.excludeMarkedContent ?? false;
  const exclude = options.excludeIndices?.join(",") ?? "";
  return `${format}|${page}|${scale}|${skipText}|${marked}|${exclude}`;
}

/** Copie les octets dans un ArrayBuffer dédié, transférable sans risque. */
function toTransferableBuffer(source: ArrayBuffer | Uint8Array): ArrayBuffer {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function defaultCreateWorker(): Worker {
  // Pattern supporté par webpack/turbopack (Next) : le worker est bundlé à part.
  return new Worker(new URL("./raster-worker.ts", import.meta.url));
}

async function defaultCreateFallbackRenderer(): Promise<SharedRenderer> {
  const { PDFRenderer } = await import("@giga-pdf/canvas");
  return new PDFRenderer();
}

/**
 * Crée le renderer de raster : worker si possible, sinon chemin direct.
 * Ne lève JAMAIS — l'absence de Worker est un mode de fonctionnement normal.
 */
export function createRasterRenderer(
  options: CreateRasterRendererOptions = {},
): RasterRenderer {
  const createFallbackRenderer =
    options.createFallbackRenderer ?? defaultCreateFallbackRenderer;
  const wasmUrl = options.wasmUrl ?? DEFAULT_RASTER_WASM_URL;
  const loadTimeoutMs = options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
  const renderTimeoutMs = options.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;

  if (options.useWorker !== false) {
    try {
      const worker = (options.createWorker ?? defaultCreateWorker)();
      return new WorkerBackedRenderer(worker, {
        createFallbackRenderer,
        wasmUrl,
        loadTimeoutMs,
        renderTimeoutMs,
      });
    } catch (err) {
      clientLogger.warn(
        "[raster] Web Worker indisponible — repli sur le thread principal :",
        err,
      );
    }
  }
  return new DirectRenderer(createFallbackRenderer);
}

// ── Chemin direct (repli) ───────────────────────────────────────────────────

/**
 * Enveloppe du renderer direct : mêmes méthodes, `cancelRender` neutralisé
 * (un rendu wasm synchrone ne peut pas être interrompu) et `usesWorker: false`.
 */
class DirectRenderer implements RasterRenderer {
  readonly usesWorker = false;
  private renderer: SharedRenderer | null = null;
  private creating: Promise<SharedRenderer> | null = null;
  private disposed = false;

  constructor(
    private readonly create: () => SharedRenderer | Promise<SharedRenderer>,
  ) {}

  private ensure(): Promise<SharedRenderer> {
    if (!this.creating) {
      const creating = Promise.resolve()
        .then(() => this.create())
        .then((renderer) => {
          this.renderer = renderer;
          return renderer;
        });
      this.creating = creating;
      creating.catch(() => {
        // Permet un nouvel essai au prochain appel.
        if (this.creating === creating) this.creating = null;
      });
    }
    return this.creating;
  }

  async loadDocument(source: ArrayBuffer | Uint8Array): Promise<void> {
    if (this.disposed) {
      throw new Error("raster renderer: loadDocument after dispose");
    }
    const renderer = await this.ensure();
    await renderer.loadDocument(source);
  }

  async renderPageToDataURL(
    pageNumber: number,
    options?: RasterRenderOptions,
  ): Promise<string> {
    if (this.disposed) {
      throw new Error("raster renderer: renderPageToDataURL after dispose");
    }
    const renderer = await this.ensure();
    return renderer.renderPageToDataURL(pageNumber, options);
  }

  async renderPageToRgbaAsync(
    pageNumber: number,
    options?: RasterRenderOptions,
  ): Promise<RasterPixels | null> {
    if (this.disposed) {
      throw new Error("raster renderer: renderPageToRgbaAsync after dispose");
    }
    const renderer = await this.ensure();
    return renderer.renderPageToRgba?.(pageNumber, options) ?? null;
  }

  /** No-op : le rendu direct est synchrone, il ira à son terme. */
  cancelRender(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const renderer = this.renderer;
    this.renderer = null;
    if (renderer) {
      try {
        renderer.dispose();
      } catch (err) {
        clientLogger.warn("[raster] dispose du renderer direct impossible :", err);
      }
      return;
    }
    // Création encore en vol : on disposera dès qu'elle aboutira.
    const creating = this.creating;
    this.creating = null;
    if (creating) {
      void creating.then(
        (late) => {
          try {
            late.dispose();
          } catch {
            // rien à faire
          }
        },
        () => {
          // création échouée : rien à disposer
        },
      );
    }
  }
}

// ── Chemin worker ───────────────────────────────────────────────────────────

interface RenderWaiter {
  resolve: (value: RasterResult) => void;
  reject: (err: unknown) => void;
}

interface RenderJob {
  readonly id: number;
  readonly key: string;
  readonly page: number;
  readonly options: RasterRenderOptions;
  readonly format: RasterOutputFormat;
  /** Appelants en attente, du plus ancien au plus récent. */
  readonly waiters: RenderWaiter[];
}

interface LoadWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

class WorkerBackedRenderer implements RasterRenderer {
  private worker: Worker | null;
  private disposed = false;
  private nextId = 1;
  private readonly jobs = new Map<number, RenderJob>();
  private readonly jobsByKey = new Map<string, RenderJob>();
  private readonly loads = new Map<number, LoadWaiter>();
  /** Chiens de garde des demandes en vol (worker muet ⇒ repli). */
  private readonly watchdogs = new Map<number, ReturnType<typeof setTimeout>>();
  /** Dernier binaire chargé (pour le repli). */
  private bytes: ArrayBuffer | Uint8Array | null = null;

  private fallback: SharedRenderer | null = null;
  private fallbackBytes: ArrayBuffer | Uint8Array | null = null;
  private fallbackLoading: Promise<SharedRenderer> | null = null;

  constructor(
    worker: Worker,
    private readonly deps: {
      createFallbackRenderer: () => SharedRenderer | Promise<SharedRenderer>;
      wasmUrl: string;
      loadTimeoutMs: number;
      renderTimeoutMs: number;
    },
  ) {
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<RasterWorkerResponse>) => {
      this.onMessage(event.data);
    };
    worker.onerror = () => {
      // Panne non gérée (module cassé, wasm introuvable…) : repli.
      clientLogger.warn("[raster] erreur du worker — repli sur le thread principal");
      this.switchToFallback();
    };
  }

  get usesWorker(): boolean {
    return this.worker !== null;
  }

  // ── API publique ──────────────────────────────────────────────────────────

  async loadDocument(source: ArrayBuffer | Uint8Array): Promise<void> {
    if (this.disposed) {
      throw new Error("raster renderer: loadDocument after dispose");
    }
    this.bytes = source;
    if (!this.worker) {
      await this.ensureFallbackLoaded(source);
      return;
    }
    // Le document change : les rendus en vol portent sur l'ancien binaire.
    this.dropAllJobs("superseded");

    const id = this.nextId++;
    const promise = new Promise<void>((resolve, reject) => {
      this.loads.set(id, { resolve, reject });
    });
    this.arm(id, this.deps.loadTimeoutMs);
    const buffer = toTransferableBuffer(source);
    this.post({ type: "load", id, bytes: buffer, wasmUrl: this.deps.wasmUrl }, [
      buffer,
    ]);
    return promise;
  }

  /** Recharge un binaire sans détruire le worker (moteur wasm conservé). */
  async replaceDocument(source: ArrayBuffer | Uint8Array): Promise<void> {
    return this.loadDocument(source);
  }

  renderPageToDataURL(
    pageNumber: number,
    options?: RasterRenderOptions,
  ): Promise<string> {
    if (this.disposed) {
      return Promise.reject(
        new Error("raster renderer: renderPageToDataURL after dispose"),
      );
    }
    if (!this.worker) {
      return this.ensureFallbackLoaded(this.bytes).then((renderer) =>
        renderer.renderPageToDataURL(pageNumber, options),
      );
    }
    return this.enqueue(pageNumber, options ?? {}, "png") as Promise<string>;
  }

  renderPageToRgbaAsync(
    pageNumber: number,
    options?: RasterRenderOptions,
  ): Promise<RasterPixels | null> {
    if (this.disposed) {
      return Promise.reject(
        new Error("raster renderer: renderPageToRgbaAsync after dispose"),
      );
    }
    if (!this.worker) {
      return this.ensureFallbackLoaded(this.bytes).then(
        (renderer) => renderer.renderPageToRgba?.(pageNumber, options) ?? null,
      );
    }
    return this.enqueue(pageNumber, options ?? {}, "rgba") as Promise<
      RasterPixels | null
    >;
  }

  cancelRender(pageNumber: number, options: RasterRenderOptions = {}): void {
    for (const format of FORMATS) {
      const job = this.jobsByKey.get(jobKey(pageNumber, options, format));
      if (!job) continue;
      // Un seul appelant est abandonné (le plus ancien) : les autres gardent
      // leur rendu.
      const waiter = job.waiters.shift();
      if (!waiter) continue;
      waiter.reject(new RasterCancelledError("cancelled"));
      if (job.waiters.length === 0) {
        this.dropJob(job, "cancelled");
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.clearAllWatchdogs();
    this.dropAllJobs("disposed");
    this.jobs.clear();
    this.jobsByKey.clear();

    for (const load of this.loads.values()) {
      load.reject(new RasterCancelledError("disposed"));
    }
    this.loads.clear();

    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.terminate();
      } catch (err) {
        clientLogger.warn("[raster] terminate du worker impossible :", err);
      }
    }

    const fallback = this.fallback;
    this.fallback = null;
    this.fallbackBytes = null;
    this.fallbackLoading = null;
    this.bytes = null;
    if (fallback) {
      try {
        fallback.dispose();
      } catch (err) {
        clientLogger.warn("[raster] dispose du renderer de repli impossible :", err);
      }
    }
  }

  // ── Interne ───────────────────────────────────────────────────────────────

  /**
   * Arme un chien de garde pour `id` : si le worker ne répond pas dans `ms`,
   * il est considéré comme mort et le rendu bascule sur le chemin direct.
   * C'est ce qui évite qu'un worker muet (jamais démarré, wasm injoignable,
   * auto-branchement supprimé par un minifieur…) gèle l'interface.
   */
  private arm(id: number, ms: number): void {
    this.clearWatchdog(id);
    const handle = setTimeout(() => {
      this.watchdogs.delete(id);
      if (this.disposed || !this.worker) return;
      clientLogger.warn(
        `[raster] worker muet depuis ${ms} ms — repli sur le thread principal`,
      );
      this.switchToFallback();
    }, ms);
    this.watchdogs.set(id, handle);
  }

  private clearWatchdog(id: number): void {
    const handle = this.watchdogs.get(id);
    if (handle !== undefined) {
      clearTimeout(handle);
      this.watchdogs.delete(id);
    }
  }

  private clearAllWatchdogs(): void {
    for (const handle of this.watchdogs.values()) clearTimeout(handle);
    this.watchdogs.clear();
  }

  private post(message: RasterWorkerRequest, transfer?: Transferable[]): void {
    const worker = this.worker;
    if (!worker) return;
    try {
      if (transfer && transfer.length > 0) {
        worker.postMessage(message, transfer);
      } else {
        worker.postMessage(message);
      }
    } catch (err) {
      clientLogger.warn("[raster] postMessage vers le worker impossible :", err);
      this.switchToFallback();
    }
  }

  /** Ajoute un appelant à la demande (en la créant si besoin). */
  private enqueue(
    page: number,
    options: RasterRenderOptions,
    format: RasterOutputFormat,
  ): Promise<RasterResult> {
    const key = jobKey(page, options, format);
    const existing = this.jobsByKey.get(key);
    if (existing) {
      // Déduplication : UN seul message worker pour tous les appelants.
      return new Promise<RasterResult>((resolve, reject) => {
        existing.waiters.push({ resolve, reject });
      });
    }

    const id = this.nextId++;
    const job: RenderJob = { id, key, page, options, format, waiters: [] };
    this.jobs.set(id, job);
    this.jobsByKey.set(key, job);

    const promise = new Promise<RasterResult>((resolve, reject) => {
      job.waiters.push({ resolve, reject });
    });
    this.arm(id, this.deps.renderTimeoutMs);

    this.post({
      type: "render",
      id,
      page,
      scale: options.scale ?? 1,
      skipText: options.skipText ?? false,
      excludeIndices: options.excludeIndices ?? [],
      excludeMarkedContent: options.excludeMarkedContent ?? false,
      format,
    });
    return promise;
  }

  private dropJob(job: RenderJob, reason: RasterCancelReason): void {
    this.clearWatchdog(job.id);
    this.jobs.delete(job.id);
    this.jobsByKey.delete(job.key);
    if (reason !== "disposed" && this.worker) {
      // Inutile d'envoyer un `cancel` à un worker qu'on termine.
      this.post({ type: "cancel", id: job.id });
    }
    const waiters = job.waiters.splice(0);
    for (const waiter of waiters) {
      waiter.reject(new RasterCancelledError(reason));
    }
  }

  private dropAllJobs(reason: RasterCancelReason): void {
    for (const job of Array.from(this.jobs.values())) {
      this.dropJob(job, reason);
    }
  }

  private onMessage(response: RasterWorkerResponse): void {
    if (this.disposed) return;
    switch (response.type) {
      case "loaded": {
        this.clearWatchdog(response.id);
        const load = this.loads.get(response.id);
        if (!load) return; // document périmé
        this.loads.delete(response.id);
        load.resolve();
        return;
      }
      case "rendered": {
        this.clearWatchdog(response.id);
        const job = this.jobs.get(response.id);
        if (!job) return; // annulé, périmé ou inconnu : réponse ignorée
        this.jobs.delete(job.id);
        this.jobsByKey.delete(job.key);
        const waiters = job.waiters.splice(0);
        if (job.format === "rgba") {
          const pixels =
            response.rgba && response.width > 0 && response.height > 0
              ? {
                  width: response.width,
                  height: response.height,
                  rgba: new Uint8Array(response.rgba),
                }
              : null;
          for (const waiter of waiters) waiter.resolve(pixels);
          return;
        }
        if (typeof response.dataUrl !== "string") {
          const err = new Error("raster worker: réponse PNG sans data URL");
          for (const waiter of waiters) waiter.reject(err);
          return;
        }
        for (const waiter of waiters) waiter.resolve(response.dataUrl);
        return;
      }
      case "cancelled":
        // Le client a déjà rejeté ses appelants.
        return;
      case "error": {
        this.clearWatchdog(response.id);
        if (response.fatal) {
          this.switchToFallback();
          return;
        }
        const job = this.jobs.get(response.id);
        if (job) this.retryOnFallback(job);
        if (this.loads.has(response.id)) this.switchToFallback();
        return;
      }
    }
  }

  /** Crée (et charge) le renderer de repli pour `bytes`. */
  private ensureFallbackLoaded(
    bytes: ArrayBuffer | Uint8Array | null,
  ): Promise<SharedRenderer> {
    const ready = this.fallback;
    if (ready && this.fallbackBytes === bytes) return Promise.resolve(ready);
    if (!this.fallbackLoading) {
      const loading = (async () => {
        const renderer = this.fallback ?? (await this.deps.createFallbackRenderer());
        if (bytes) await renderer.loadDocument(bytes);
        this.fallback = renderer;
        this.fallbackBytes = bytes;
        return renderer;
      })();
      this.fallbackLoading = loading;
      loading.catch(() => {
        if (this.fallbackLoading === loading) this.fallbackLoading = null;
      });
    }
    return this.fallbackLoading;
  }

  /** Rejoue UNE demande sur le chemin direct (erreur de rendu côté worker). */
  private retryOnFallback(job: RenderJob): void {
    this.clearWatchdog(job.id);
    this.jobs.delete(job.id);
    this.jobsByKey.delete(job.key);
    const waiters = job.waiters.splice(0);
    void this.ensureFallbackLoaded(this.bytes).then(
      (renderer) => {
        for (const waiter of waiters) {
          this.runOnFallback(job, renderer, waiter);
        }
      },
      (err: unknown) => {
        for (const waiter of waiters) waiter.reject(err);
      },
    );
  }

  private runOnFallback(
    job: RenderJob,
    renderer: SharedRenderer,
    waiter: RenderWaiter,
  ): void {
    try {
      const result =
        job.format === "rgba"
          ? Promise.resolve(renderer.renderPageToRgba?.(job.page, job.options) ?? null)
          : renderer.renderPageToDataURL(job.page, job.options);
      result.then(waiter.resolve, waiter.reject);
    } catch (err) {
      waiter.reject(err);
    }
  }

  /**
   * Bascule DÉFINITIVEMENT sur le chemin direct : le worker est terminé et les
   * demandes en vol (chargement compris) sont rejouées sur le thread principal.
   */
  private switchToFallback(): void {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    worker.onmessage = null;
    worker.onerror = null;
    try {
      worker.terminate();
    } catch (err) {
      clientLogger.warn("[raster] terminate du worker impossible :", err);
    }

    this.clearAllWatchdogs();
    const jobs = Array.from(this.jobs.values());
    this.jobs.clear();
    this.jobsByKey.clear();
    const loads = Array.from(this.loads.values());
    this.loads.clear();

    void this.ensureFallbackLoaded(this.bytes).then(
      (renderer) => {
        for (const load of loads) load.resolve();
        for (const job of jobs) {
          const waiters = job.waiters.splice(0);
          for (const waiter of waiters) this.runOnFallback(job, renderer, waiter);
        }
      },
      (err: unknown) => {
        for (const load of loads) load.reject(err);
        for (const job of jobs) {
          for (const waiter of job.waiters.splice(0)) waiter.reject(err);
        }
      },
    );
  }
}

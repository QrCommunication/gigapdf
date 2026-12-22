/**
 * raster-worker.ts
 *
 * Entrée du Web Worker de raster : il instancie LUI-MÊME le moteur wasm
 * (`@qrcommunication/gigapdf-lib`), ouvre le document une fois, puis rasterise
 * les pages demandées hors du thread principal.
 *
 * Un seul moteur + un seul document pour toutes les pages (jamais un moteur par
 * page). Les octets du PDF arrivent dans le message `load` (buffer transféré).
 *
 * File d'attente
 * ──────────────
 * Le rendu wasm est SYNCHRONE : un message reçu pendant un rendu n'est traité
 * qu'après. Pour que les `cancel` soient pris en compte avant de lancer le
 * rendu suivant, les jobs passent par une file explicite et la boucle rend la
 * main à la boucle d'événements entre deux jobs (`setTimeout(0)`) : les
 * messages déjà en attente — dont les annulations — sont alors distribués
 * avant le job suivant.
 *
 * Le rendu en cours ne peut pas être interrompu (wasm synchrone) ; une demande
 * annulée pendant son rendu est simplement jetée à la fin, sans renvoyer ses
 * pixels (économie de transfert).
 *
 * Le dispatch de rendu est volontairement le MIROIR de
 * `PDFRenderer.renderPageToDataURL` / `renderPageToRgba` (packages/canvas) :
 * toute divergence produirait des pixels différents. Le test
 * `raster-worker-real-engine.test.ts` compare les deux chemins sur le vrai
 * moteur.
 */

import type { GigaPdfDoc, GigaPdfEngine } from "@qrcommunication/gigapdf-lib";
import {
  DEFAULT_RASTER_WASM_URL,
  type RasterLoadRequest,
  type RasterRenderRequest,
  type RasterWorkerRequest,
  type RasterWorkerResponse,
} from "./raster-worker-protocol";

/** Surface minimale du worker utilisée ici (`self` dans un vrai worker). */
export interface RasterWorkerHost {
  onmessage: ((event: { data: RasterWorkerRequest }) => void) | null;
  postMessage(message: RasterWorkerResponse, transfer?: Transferable[]): void;
}

export interface RasterWorkerDeps {
  /** Chargement du moteur (injecté en test ; défaut : import + `GigaPdfEngine.load`). */
  loadEngine?: (wasmUrl: string) => Promise<GigaPdfEngine>;
  /** Rend la main à la boucle d'événements entre deux jobs. */
  yieldToEventLoop?: () => Promise<void>;
}

// ── Encodage base64 (identique à celui d'un `FileReader.readAsDataURL`) ──────

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_PAD = 0x3d; // '='

/**
 * Encode des octets en base64 standard (alphabet + padding), comme le fait le
 * navigateur pour une data URL. Le résultat est purement ASCII : un décodage
 * UTF-8 le restitue à l'identique.
 */
function bytesToBase64(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let o = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out[o] = BASE64_ALPHABET.charCodeAt((triple >> 18) & 63);
    out[o + 1] = BASE64_ALPHABET.charCodeAt((triple >> 12) & 63);
    out[o + 2] =
      i + 1 < bytes.length
        ? BASE64_ALPHABET.charCodeAt((triple >> 6) & 63)
        : BASE64_PAD;
    out[o + 3] =
      i + 2 < bytes.length ? BASE64_ALPHABET.charCodeAt(triple & 63) : BASE64_PAD;
    o += 4;
  }
  return new TextDecoder().decode(out);
}

/** Signature PNG (8 octets) — vérifiée avant de lire l'en-tête IHDR. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Dimensions d'un PNG (en-tête IHDR) — `0, 0` si l'en-tête est illisible. */
function pngDimensions(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24) return { width: 0, height: 0 };
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (png[i] !== PNG_SIGNATURE[i]) return { width: 0, height: 0 };
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Charge le moteur wasm (un seul par worker). */
async function defaultLoadEngine(wasmUrl: string): Promise<GigaPdfEngine> {
  const { GigaPdfEngine } = await import("@qrcommunication/gigapdf-lib");
  return GigaPdfEngine.load(wasmUrl);
}

// ── Rendu (miroir de `PDFRenderer`) ─────────────────────────────────────────

/**
 * Raster PNG d'une page. Même ordre de branches que
 * `PDFRenderer.renderPageToDataURL` — voir l'avertissement qui y figure sur la
 * combinaison `skipText` + `excludeIndices`.
 */
function renderPng(doc: GigaPdfDoc, job: RasterRenderRequest): Uint8Array {
  const { page, scale, skipText, excludeIndices, excludeMarkedContent } = job;
  if (excludeMarkedContent) {
    return doc.renderPageExcludingMarkedContent(page, scale, skipText);
  }
  if (excludeIndices && excludeIndices.length > 0) {
    const indices = skipText
      ? [...doc.textElements(page).map((t) => t.index), ...excludeIndices]
      : excludeIndices;
    return doc.renderPageExcluding(page, indices, scale);
  }
  if (skipText) {
    return doc.renderPageNoText(page, scale);
  }
  return doc.renderPage(page, scale);
}

/** Raster RGBA brut — mêmes garde-fous que `PDFRenderer.renderPageToRgba`. */
function renderRgba(
  doc: GigaPdfDoc,
  job: RasterRenderRequest,
): { width: number; height: number; rgba: Uint8Array } | null {
  if (
    job.excludeMarkedContent ||
    (job.excludeIndices && job.excludeIndices.length > 0)
  ) {
    return null;
  }
  const raster = doc.renderPageNoTextRgba(job.page, job.scale);
  if (
    raster.width > 0 &&
    raster.height > 0 &&
    raster.rgba.length === raster.width * raster.height * 4
  ) {
    return raster;
  }
  return null;
}

// ── Boucle de traitement ────────────────────────────────────────────────────

/**
 * Branche le worker sur `host` (`self` dans un vrai worker). Idempotent côté
 * appelant : à appeler une seule fois.
 */
export function attachRasterWorker(
  host: RasterWorkerHost,
  deps: RasterWorkerDeps = {},
): void {
  const loadEngine = deps.loadEngine ?? defaultLoadEngine;
  const yieldToEventLoop =
    deps.yieldToEventLoop ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  let enginePromise: Promise<GigaPdfEngine> | null = null;
  let doc: GigaPdfDoc | null = null;

  /** Jobs en attente de traitement (FIFO). */
  const queue: Array<RasterLoadRequest | RasterRenderRequest> = [];
  /** Identifiants annulés pendant leur traitement. */
  const cancelled = new Set<number>();
  /** Job en cours de traitement (`null` entre deux jobs). */
  let currentJobId: number | null = null;
  let pumping = false;

  const post = (message: RasterWorkerResponse, transfer?: Transferable[]) => {
    if (transfer && transfer.length > 0) {
      host.postMessage(message, transfer);
    } else {
      host.postMessage(message);
    }
  };

  const ensureEngine = (wasmUrl: string): Promise<GigaPdfEngine> => {
    if (!enginePromise) {
      enginePromise = loadEngine(wasmUrl).catch((err: unknown) => {
        // Une panne de chargement doit rester récupérable (le client bascule
        // alors sur le chemin direct).
        enginePromise = null;
        throw err;
      });
    }
    return enginePromise;
  };

  const runLoad = async (job: RasterLoadRequest): Promise<void> => {
    const engine = await ensureEngine(job.wasmUrl || DEFAULT_RASTER_WASM_URL);
    doc?.close();
    doc = null;
    doc = engine.open(new Uint8Array(job.bytes));
  };

  const runRender = (job: RasterRenderRequest): void => {
    if (!doc) throw new Error("raster worker: document non chargé");
    if (job.format === "rgba") {
      const raster = renderRgba(doc, job);
      if (!raster) {
        // Même contrat que `PDFRenderer.renderPageToRgba` : dimensions nulles ⇒
        // l'appelant retombe sur le chemin PNG.
        post({ type: "rendered", id: job.id, width: 0, height: 0 });
        return;
      }
      // `raster.rgba` est une copie (`.slice()` côté SDK) : son buffer est
      // transférable sans détacher la mémoire wasm.
      const buffer = raster.rgba.buffer as ArrayBuffer;
      post(
        {
          type: "rendered",
          id: job.id,
          width: raster.width,
          height: raster.height,
          rgba: buffer,
        },
        [buffer],
      );
      return;
    }
    const png = renderPng(doc, job);
    const { width, height } = pngDimensions(png);
    post({
      type: "rendered",
      id: job.id,
      width,
      height,
      dataUrl: `data:image/png;base64,${bytesToBase64(png)}`,
    });
  };

  const run = async (job: RasterLoadRequest | RasterRenderRequest) => {
    try {
      if (job.type === "load") {
        await runLoad(job);
        post({ type: "loaded", id: job.id });
      } else {
        runRender(job);
      }
    } catch (err) {
      // `load` = infrastructure (wasm, module) ou binaire invalide : dans les
      // deux cas le client doit pouvoir rejouer sur le chemin direct.
      post({
        type: "error",
        id: job.id,
        message: err instanceof Error ? err.message : String(err),
        fatal: job.type === "load",
      });
    }
  };

  const pump = async (): Promise<void> => {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length > 0) {
        const job = queue.shift();
        if (!job) break;
        if (cancelled.delete(job.id)) {
          // Annulé pendant son attente : jamais rasterisé.
          post({ type: "cancelled", id: job.id });
        } else {
          currentJobId = job.id;
          try {
            await run(job);
          } finally {
            currentJobId = null;
          }
          if (cancelled.delete(job.id)) {
            // Annulé pendant le rendu : la réponse est jetée.
            post({ type: "cancelled", id: job.id });
          }
        }
        // Rend la main : les messages déjà en file (cancel) passent avant le
        // job suivant.
        await yieldToEventLoop();
      }
    } finally {
      pumping = false;
    }
  };

  host.onmessage = (event: { data: RasterWorkerRequest }) => {
    const message = event.data;
    if (message.type === "cancel") {
      const at = queue.findIndex((job) => job.id === message.id);
      if (at >= 0) {
        // Encore en file : on la retire sans jamais la rasteriser.
        queue.splice(at, 1);
        post({ type: "cancelled", id: message.id });
        return;
      }
      // En cours de rendu : on la jettera à la fin. Un identifiant inconnu
      // (job déjà terminé, réponse déjà partie) est IGNORÉ — sinon le set
      // grossirait indéfiniment.
      if (currentJobId === message.id) {
        cancelled.add(message.id);
      }
      return;
    }
    queue.push(message);
    void pump();
  };
}

// ── Auto-branchement ────────────────────────────────────────────────────────

/**
 * Branche le worker sur le scope global — mais UNIQUEMENT dans un vrai worker
 * dédié : le module est aussi importé par les tests (jsdom) et pourrait l'être
 * par le thread principal, où il ne doit rien faire.
 *
 * ⚠ On sonde des PROPRIÉTÉS de `globalThis` (`document`, `window`,
 * `postMessage`, `addEventListener`) et surtout pas les globals `window` /
 * `document` : un minifieur qui suppose un environnement « page » peut
 * constant-folder `typeof window === "undefined"` en `false` et supprimer
 * l'appel — le worker démarrerait alors sans jamais répondre (constaté sur un
 * build Turbopack, d'où le chien de garde côté client).
 */
const globalScope = globalThis as unknown as {
  window?: unknown;
  document?: unknown;
  postMessage?: unknown;
  addEventListener?: unknown;
};

const isDedicatedWorkerScope =
  typeof globalScope.document === "undefined" &&
  typeof globalScope.window === "undefined" &&
  typeof globalScope.postMessage === "function" &&
  typeof globalScope.addEventListener === "function";

if (isDedicatedWorkerScope) {
  attachRasterWorker(globalScope as unknown as RasterWorkerHost);
}

/**
 * raster-worker-protocol.ts
 *
 * Protocole typé entre le thread principal et le {@link
 * ./raster-worker.ts worker de raster}. Ce module ne contient QUE des types
 * (plus une constante) : il est importé à la fois par le client (thread
 * principal) et par l'entrée du worker, donc il ne doit rien exécuter.
 *
 * Cycle de vie d'un document :
 *
 *   main → worker : `{ type: "load", id, bytes, wasmUrl }`  (octets TRANSFÉRÉS)
 *   worker → main : `{ type: "loaded", id }` | `{ type: "error", id, fatal }`
 *
 * puis, pour chaque page :
 *
 *   main → worker : `{ type: "render", id, page, scale, skipText, excludeIndices, format }`
 *   worker → main : `{ type: "rendered", id, width, height, dataUrl | rgba }`
 *                 | `{ type: "error", id, message, fatal }`
 *                 | `{ type: "cancelled", id }`
 *
 * et, pour abandonner une demande devenue inutile :
 *
 *   main → worker : `{ type: "cancel", id }`
 *
 * `fatal: true` signale une panne d'INFRASTRUCTURE (wasm introuvable, module
 * cassé) : le client doit alors basculer sur le chemin direct (thread
 * principal). `fatal: false` signale une erreur de RENDU (page hors limites,
 * PDF invalide) : le chemin direct la produirait aussi, elle est propagée.
 */

/** URL du wasm du moteur, identique au défaut de `PDFRenderer`. */
export const DEFAULT_RASTER_WASM_URL = "/gigapdf.wasm";

/** Options de rendu — même sémantique que `PDFRenderOptions` de `@giga-pdf/canvas`. */
export interface RasterRenderOptions {
  /** Échelle de rendu (1 = 72 dpi). */
  scale?: number;
  /** Rend la page SANS son texte (fond de l'éditeur). */
  skipText?: boolean;
  /** Indices d'éléments unifiés à omettre du raster. */
  excludeIndices?: number[];
  /** Omet la bande d'en-tête/pied de page `/GPHF`. */
  excludeMarkedContent?: boolean;
}

/** Format de sortie demandé au worker. */
export type RasterOutputFormat = "png" | "rgba";

/** Ouvre un document : `bytes` est un ArrayBuffer TRANSFÉRÉ (copie dédiée). */
export interface RasterLoadRequest {
  type: "load";
  id: number;
  /** Octets du PDF — buffer transféré, le thread principal n'en garde qu'une copie. */
  bytes: ArrayBuffer;
  /** URL d'où charger le wasm du moteur (défaut {@link DEFAULT_RASTER_WASM_URL}). */
  wasmUrl: string;
}

/** Demande de raster d'une page (1-indexée, comme `PDFRenderer`). */
export interface RasterRenderRequest {
  type: "render";
  id: number;
  /** Numéro de page, 1-indexé. */
  page: number;
  scale: number;
  skipText: boolean;
  excludeIndices?: number[];
  excludeMarkedContent?: boolean;
  format: RasterOutputFormat;
}

/** Annule une demande en file ou en vol. */
export interface RasterCancelRequest {
  type: "cancel";
  id: number;
}

export type RasterWorkerRequest =
  | RasterLoadRequest
  | RasterRenderRequest
  | RasterCancelRequest;

export interface RasterLoadedResponse {
  type: "loaded";
  id: number;
}

export interface RasterRenderedResponse {
  type: "rendered";
  id: number;
  /** Dimensions en pixels du raster (0 quand le format demandé n'est pas supporté). */
  width: number;
  height: number;
  /** PNG encodé en `data:image/png;base64,…` — présent quand `format === "png"`. */
  dataUrl?: string;
  /**
   * Pixels RGBA bruts — présent quand `format === "rgba"` ET que le raster est
   * supporté. Buffer TRANSFÉRÉ (zéro copie) : il appartient au thread principal
   * dès la réception.
   */
  rgba?: ArrayBuffer;
}

export interface RasterErrorResponse {
  type: "error";
  id: number;
  message: string;
  /** `true` = panne d'infrastructure → repli sur le chemin direct obligatoire. */
  fatal: boolean;
}

export interface RasterCancelledResponse {
  type: "cancelled";
  id: number;
}

export type RasterWorkerResponse =
  | RasterLoadedResponse
  | RasterRenderedResponse
  | RasterErrorResponse
  | RasterCancelledResponse;

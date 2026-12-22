/**
 * Équivalence PIXEL entre le chemin worker et le chemin direct, sur le VRAI
 * moteur wasm (`@qrcommunication/gigapdf-lib`).
 *
 * C'est le garde-fou de la contrainte « rendu strictement identique pixel pour
 * pixel » : on rasterise la MÊME page avec
 *
 *   - le chemin direct historique (`PDFRenderer` de `@giga-pdf/canvas`, thread
 *     principal, PNG → FileReader → data URL) ;
 *   - le chemin worker (client → protocole → module worker réel → moteur wasm
 *     → PNG → base64 → data URL),
 *
 * puis on compare les octets PNG (donc les pixels) et les tampons RGBA bruts.
 *
 * Le worker est exécuté DANS le processus de test (pas de `Worker` navigateur
 * sous jsdom) : c'est le vrai code du worker qui répond, branché sur un hôte
 * `postMessage`/`onmessage` asynchrone. Le transport navigateur réel est vérifié
 * à part (harnais Chrome).
 *
 * `PDFRenderer` est importé depuis les SOURCES de `packages/canvas` : le test
 * reste ainsi indépendant du `dist` (et ne charge ni fabric ni React).
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { createRasterRenderer, RasterCancelledError } from "../raster-worker-renderer";
import { attachRasterWorker } from "../raster-worker";
import type {
  RasterWorkerRequest,
  RasterWorkerResponse,
} from "../raster-worker-protocol";
import { PDFRenderer } from "../../../../../../../packages/canvas/src/renderers/pdf-renderer";
import type { SharedRenderer } from "../page-render-pool";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../../../../..");

const WASM_BYTES = new Uint8Array(
  readFileSync(
    resolve(REPO_ROOT, "node_modules/@qrcommunication/gigapdf-lib/gigapdf.wasm"),
  ),
);
const PDF_BYTES = new Uint8Array(
  readFileSync(
    resolve(REPO_ROOT, "packages/pdf-engine/__tests__/fixtures/with-images.pdf"),
  ),
);

/** Décode la partie base64 d'une data URL PNG en octets. */
function pngBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const binary = atob(dataUrl.slice(comma + 1));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Faux `Worker` qui exécute le VRAI module worker dans le processus de test.
 * La livraison des messages est asynchrone, comme dans un navigateur.
 */
function createInProcessWorker(): Worker & { terminated: number } {
  let terminated = 0;
  const host = {
    onmessage: null as ((event: { data: RasterWorkerRequest }) => void) | null,
    postMessage(response: RasterWorkerResponse): void {
      queueMicrotask(() => {
        fake.onmessage?.({ data: response });
      });
    },
  };
  const fake = {
    onmessage: null as ((event: { data: RasterWorkerResponse }) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
    postMessage(request: RasterWorkerRequest): void {
      queueMicrotask(() => {
        host.onmessage?.({ data: request });
      });
    },
    terminate(): void {
      terminated += 1;
    },
    get terminated(): number {
      return terminated;
    },
  };
  attachRasterWorker(host);
  return fake as unknown as Worker & { terminated: number };
}

let direct: PDFRenderer | null = null;

/**
 * Renderer direct (thread principal), créé au premier besoin. `PDFRenderer`
 * charge le wasm via `fetch(<url>)` : le stub posé dans `beforeEach` sert les
 * octets locaux (pas de réseau, pas de dépendance au `public/` de l'app).
 */
async function getDirect(): Promise<PDFRenderer> {
  if (!direct) {
    direct = new PDFRenderer();
    await direct.loadDocument(PDF_BYTES);
  }
  return direct;
}

beforeEach(() => {
  vi.stubGlobal("fetch", async () => ({
    arrayBuffer: async () => WASM_BYTES.slice(0).buffer,
  }));
});

afterAll(() => {
  direct?.dispose();
  direct = null;
});

describe("rendu worker vs rendu direct (vrai moteur wasm)", () => {
  it("produit exactement la même image PNG que le chemin direct", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({
      createWorker: createInProcessWorker,
      createFallbackRenderer: () => {
        throw new Error("le repli ne doit pas être utilisé");
      },
    });
    expect(renderer.usesWorker).toBe(true);

    await renderer.loadDocument(PDF_BYTES);
    const workerUrl = await renderer.renderPageToDataURL(1, { scale: 1.5 });
    const directUrl = await directRenderer.renderPageToDataURL(1, { scale: 1.5 });

    // Data URL identique ⇒ octets PNG identiques ⇒ pixels identiques.
    expect(workerUrl).toBe(directUrl);
    expect(workerUrl.startsWith("data:image/png;base64,")).toBe(true);
    const workerPng = pngBytes(workerUrl);
    const directPng = pngBytes(directUrl);
    expect(workerPng.length).toBeGreaterThan(100);
    expect(Buffer.compare(Buffer.from(workerPng), Buffer.from(directPng))).toBe(0);

    renderer.dispose();
  });

  it("produit les mêmes pixels RGBA bruts que le chemin direct", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    const workerRgba = await renderer.renderPageToRgbaAsync(1, { scale: 1.5 });
    const directRgba = directRenderer.renderPageToRgba(1, { scale: 1.5 });

    expect(directRgba).not.toBeNull();
    expect(workerRgba).not.toBeNull();
    expect(workerRgba!.width).toBe(directRgba!.width);
    expect(workerRgba!.height).toBe(directRgba!.height);
    expect(workerRgba!.rgba.length).toBe(directRgba!.rgba.length);
    expect(workerRgba!.rgba.length).toBe(workerRgba!.width * workerRgba!.height * 4);
    // Comparaison octet par octet de TOUS les pixels.
    expect(
      Buffer.compare(Buffer.from(workerRgba!.rgba), Buffer.from(directRgba!.rgba)),
    ).toBe(0);

    renderer.dispose();
  });

  it("respecte les mêmes options de rendu que le chemin direct", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    const variants = [
      { scale: 1 },
      { scale: 2 },
      { scale: 1.25, skipText: true },
      { scale: 1, excludeIndices: [0] },
      { scale: 1, excludeMarkedContent: true },
    ];
    for (const options of variants) {
      const workerUrl = await renderer.renderPageToDataURL(1, options);
      const directUrl = await directRenderer.renderPageToDataURL(1, options);
      expect(workerUrl, `options=${JSON.stringify(options)}`).toBe(directUrl);
    }

    renderer.dispose();
  });

  it("rend plusieurs pages avec un seul moteur partagé dans le worker", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    const pageCount = directRenderer.getPageCount();
    expect(pageCount).toBeGreaterThan(0);
    for (let page = 1; page <= pageCount; page += 1) {
      const workerUrl = await renderer.renderPageToDataURL(page, { scale: 1 });
      const directUrl = await directRenderer.renderPageToDataURL(page, { scale: 1 });
      expect(workerUrl, `page=${page}`).toBe(directUrl);
    }

    renderer.dispose();
  });

  it("annule une demande devenue inutile sans casser les suivantes", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    const pending = renderer.renderPageToDataURL(1, { scale: 2 });
    renderer.cancelRender(1, { scale: 2 });
    await expect(pending).rejects.toBeInstanceOf(RasterCancelledError);

    // La page suivante est rendue correctement, identique au chemin direct.
    const workerUrl = await renderer.renderPageToDataURL(1, { scale: 2 });
    expect(workerUrl).toBe(await directRenderer.renderPageToDataURL(1, { scale: 2 }));

    renderer.dispose();
  });
});

/**
 * Page ACTIVE de l'éditeur (`editor-canvas.loadPage`).
 *
 * Elle appelle le raster déporté avec EXACTEMENT `{ scale }` — ni `skipText`, ni
 * `excludeIndices`, ni `excludeMarkedContent` — et `scale` vaut
 * `backgroundRenderScale(devicePixelRatio)`, soit 1, 1.5 ou 2 selon l'écran.
 * Ces tests verrouillent que cette forme d'appel produit les mêmes pixels que
 * le `renderPageToRgba` synchrone historique, à chacune de ces échelles.
 */
describe("page active — équivalence pixel du raster déporté", () => {
  const ACTIVE_PAGE_SCALES = [1, 1.5, 2];

  it("produit les mêmes pixels RGBA que le chemin direct à toutes les échelles de l'éditeur", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    for (const scale of ACTIVE_PAGE_SCALES) {
      const workerRgba = await renderer.renderPageToRgbaAsync(1, { scale });
      const directRgba = directRenderer.renderPageToRgba(1, { scale });

      expect(directRgba, `direct scale=${scale}`).not.toBeNull();
      expect(workerRgba, `worker scale=${scale}`).not.toBeNull();
      expect(workerRgba!.width, `width scale=${scale}`).toBe(directRgba!.width);
      expect(workerRgba!.height, `height scale=${scale}`).toBe(directRgba!.height);
      expect(
        Buffer.compare(Buffer.from(workerRgba!.rgba), Buffer.from(directRgba!.rgba)),
        `pixels scale=${scale}`,
      ).toBe(0);
    }

    renderer.dispose();
  });

  it("reproduit le repli PNG de la page active (bande d'en-tête/pied exclue)", async () => {
    const directRenderer = await getDirect();
    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(PDF_BYTES);

    // Mode H/F : `excludeMarkedContent` + `skipText` — le chemin RGBA ne le
    // supporte pas, l'éditeur retombe sur le PNG déporté.
    const options = { scale: 1.5, skipText: true, excludeMarkedContent: true };
    const workerUrl = await renderer.renderPageToDataURL(1, options);
    const directUrl = await directRenderer.renderPageToDataURL(1, options);
    expect(workerUrl).toBe(directUrl);

    renderer.dispose();
  });

  it("annule le raster de la page quittée puis rend la page suivante sans interférence", async () => {
    // Document multi-pages : c'est le vrai scénario « changement de page ».
    const multiPage = new Uint8Array(
      readFileSync(
        resolve(REPO_ROOT, "packages/pdf-engine/__tests__/fixtures/multi-page.pdf"),
      ),
    );
    const directRenderer = new PDFRenderer();
    await directRenderer.loadDocument(multiPage);
    const pageCount = directRenderer.getPageCount();
    expect(pageCount).toBeGreaterThan(1);

    const renderer = createRasterRenderer({ createWorker: createInProcessWorker });
    await renderer.loadDocument(multiPage);

    // Changement de page : la demande de la page 1 est abandonnée…
    const pending = renderer.renderPageToRgbaAsync(1, { scale: 1 });
    renderer.cancelRender(1, { scale: 1 });
    await expect(pending).rejects.toBeInstanceOf(RasterCancelledError);

    // …et la page 2 est rasterisée avec les pixels exacts du chemin direct.
    const workerRgba = await renderer.renderPageToRgbaAsync(2, { scale: 1 });
    const directRgba = directRenderer.renderPageToRgba(2, { scale: 1 });
    expect(directRgba).not.toBeNull();
    expect(workerRgba).not.toBeNull();
    expect(
      Buffer.compare(Buffer.from(workerRgba!.rgba), Buffer.from(directRgba!.rgba)),
    ).toBe(0);

    renderer.dispose();
    directRenderer.dispose();
  });

  it("ré-utilise le chemin direct quand le worker est indisponible, avec les mêmes pixels", async () => {
    const directRenderer = await getDirect();
    // `useWorker: false` = SSR / jsdom / navigateur restreint.
    const renderer = createRasterRenderer({
      useWorker: false,
      createFallbackRenderer: () => directRenderer as unknown as SharedRenderer,
    });
    expect(renderer.usesWorker).toBe(false);
    await renderer.loadDocument(PDF_BYTES);

    const fallbackRgba = await renderer.renderPageToRgbaAsync(1, { scale: 1.5 });
    const directRgba = directRenderer.renderPageToRgba(1, { scale: 1.5 });
    expect(fallbackRgba).not.toBeNull();
    expect(
      Buffer.compare(Buffer.from(fallbackRgba!.rgba), Buffer.from(directRgba!.rgba)),
    ).toBe(0);

    renderer.dispose();
  });
});

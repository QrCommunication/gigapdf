/**
 * pdf-download-progress.ts
 *
 * Progression du téléchargement du binaire PDF qui sert au RASTER de fond.
 *
 * Ce téléchargement est la seule étape du chargement qui n'apparaissait dans
 * aucune phase de `useDocument` : le hook a fini (`loading === false`), l'éditeur
 * est monté, mais le canvas reste BLANC pendant que le binaire arrive — sur un
 * scan de plusieurs centaines de pages, c'est ce qui donne l'impression d'un
 * chargement bloqué sans étape ni aperçu.
 *
 * Ce module est PUR (aucun DOM, aucun réseau) : un mini store par documentId +
 * une lecture de flux qui publie l'avancement. Le câblage réseau reste dans
 * `editor-canvas.tsx`.
 */

export interface PdfDownloadProgress {
  /** Octets déjà reçus. */
  loaded: number;
  /** Taille totale annoncée par `Content-Length` (null si inconnue). */
  total: number | null;
  /** Téléchargement terminé (succès). */
  done: boolean;
  /** Message d'erreur si le téléchargement a échoué. */
  error: string | null;
}

export type PdfDownloadListener = (progress: PdfDownloadProgress | null) => void;

const states = new Map<string, PdfDownloadProgress>();
const listeners = new Map<string, Set<PdfDownloadListener>>();

/** Progression courante d'un document (null si aucun téléchargement en cours). */
export function getPdfDownloadProgress(
  docId: string,
): PdfDownloadProgress | null {
  return states.get(docId) ?? null;
}

/** Abonne un listener aux changements de progression d'un document. */
export function subscribePdfDownloadProgress(
  docId: string,
  listener: PdfDownloadListener,
): () => void {
  const set = listeners.get(docId) ?? new Set<PdfDownloadListener>();
  set.add(listener);
  listeners.set(docId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(docId);
  };
}

function publish(docId: string, next: PdfDownloadProgress | null): void {
  if (next === null) states.delete(docId);
  else states.set(docId, next);
  for (const listener of listeners.get(docId) ?? []) listener(next);
}

/** Démarre (ou redémarre) le suivi d'un téléchargement. */
export function beginPdfDownload(docId: string): void {
  publish(docId, { loaded: 0, total: null, done: false, error: null });
}

/** Publie l'avancement courant. */
export function reportPdfDownload(
  docId: string,
  loaded: number,
  total: number | null,
): void {
  publish(docId, { loaded, total, done: false, error: null });
}

/** Marque le téléchargement terminé avec succès. */
export function finishPdfDownload(docId: string): void {
  const current = states.get(docId);
  publish(docId, {
    loaded: current?.loaded ?? 0,
    total: current?.total ?? null,
    done: true,
    error: null,
  });
}

/** Marque le téléchargement en échec (le canvas doit l'afficher, pas rester blanc). */
export function failPdfDownload(docId: string, message: string): void {
  const current = states.get(docId);
  publish(docId, {
    loaded: current?.loaded ?? 0,
    total: current?.total ?? null,
    done: false,
    error: message,
  });
}

/** Efface l'état (changement de document, démontage). */
export function clearPdfDownloadProgress(docId: string): void {
  publish(docId, null);
}

/** Remet le store à zéro (tests). */
export function __resetPdfDownloadProgressForTests(): void {
  states.clear();
  listeners.clear();
}

/**
 * Lit un `Response` en streaming et publie l'avancement octet par octet.
 *
 * Retombe sur `arrayBuffer()` quand le corps n'est pas lisible en flux (vieux
 * navigateurs, réponses sans `body`) : la progression est alors unknowable mais
 * le chargement reste correct.
 */
export async function readResponseWithProgress(
  docId: string,
  response: {
    headers?: { get?: (name: string) => string | null } | null;
    body?: { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }> } } | null;
    arrayBuffer: () => Promise<ArrayBuffer>;
  },
): Promise<ArrayBuffer> {
  // Défensif : une réponse mockée (tests) ou un runtime exotique peut ne pas
  // exposer `headers` — la progression reste alors inconnue, jamais une erreur.
  const totalHeader = response.headers?.get?.("content-length") ?? null;
  const total = totalHeader ? Number(totalHeader) : null;
  const knownTotal = total !== null && Number.isFinite(total) && total > 0 ? total : null;
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    reportPdfDownload(docId, buffer.byteLength, knownTotal);
    return buffer;
  }

  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    loaded += value.byteLength;
    reportPdfDownload(docId, loaded, knownTotal);
  }

  const buffer = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer.buffer;
}

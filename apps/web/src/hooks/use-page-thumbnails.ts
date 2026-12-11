"use client";

import { useEffect, useRef, useState } from "react";
import { clientLogger } from "@/lib/client-logger";

const DEFAULT_MAX_THUMBNAILS = 60;

/**
 * Empreinte de contenu du binaire PDF. SHA-256 via WebCrypto quand il est
 * disponible (navigateur en contexte sécurisé) ; sinon FNV-1a double graine
 * (32 + 32 bits) suffixé de la longueur — utilisé sous jsdom et en contexte
 * non sécurisé. Le buffer n'est lu qu'UNE fois (celui déjà obtenu via
 * `pdfFile.arrayBuffer()`), jamais deux fois.
 */
async function hashBuffer(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const bytes = new Uint8Array(buffer);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ bytes.length;
  for (const byte of bytes) {
    h1 = Math.imul(h1 ^ byte, 0x01000193);
    h2 = Math.imul(h2 ^ byte, 0x85ebca6b);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${hex(h1)}${hex(h2)}:${bytes.length}`;
}

/**
 * Génère les vignettes côté client, uniquement pour `pageNumbers` quand cette
 * liste est fournie. Le cache conserve les autres vignettes déjà calculées et
 * reste borné à `maxCached` entrées (les plus anciennes sont évincées).
 *
 * Deux garde-fous contre le travail redondant :
 *
 * - Batching : toutes les vignettes d'un batch sont agrégées dans UNE seule
 *   mise à jour d'état en fin de batch (au lieu d'un setState par page).
 *
 * - Déduplication par contenu : un nouveau `File` (ex. produit par un bake)
 *   dont les octets sont STRICTEMENT identiques au précédent — même empreinte
 *   ET même `pageCount`/`scale` — ne vide pas le cache et ne re-rend rien ;
 *   seules les pages cibles absentes du cache sont rendues. L'empreinte est
 *   calculée sur le contenu (pas sur byteLength+pageCount : deux contenus
 *   différents de même taille déclenchent bien un re-rendu).
 *
 * Limite connue : la déduplication ne détecte que les binaires octet pour
 * octet identiques. Un bake qui ré-écrit des octets différents pour un
 * contenu visuellement inchangé (re-sérialisation, métadonnées) invalide et
 * re-rend toutes les pages cibles — détecter l'équivalence visuelle exigerait
 * une signature sémantique produite en amont (page.tsx), non modifié ici.
 */
export interface UsePageThumbnailsOptions {
  /** Render scale for thumbnails. Default 0.18. */
  scale?: number;
  /**
   * If provided, only render these page numbers (1-indexed). When omitted, all
   * pages from 1 to `pageCount` are rendered. Useful for large documents where
   * only a subset of thumbnails is needed (e.g. visible range in a virtualised
   * list).
   */
  pageNumbers?: number[];
  /**
   * Maximum number of thumbnails retained in the returned map. When exceeded,
   * the oldest entries (lowest page numbers) are evicted. Prevents unbounded
   * memory growth on documents with hundreds of pages. Default: no limit.
   */
  maxCached?: number;
}

export function usePageThumbnails(
  pdfFile: File | null,
  pageCount: number,
options: UsePageThumbnailsOptions = {},
): Map<number, string> {
  const { scale = 0.18, pageNumbers, maxCached = DEFAULT_MAX_THUMBNAILS } = options;
  const [thumbnails, setThumbnails] = useState<Map<number, string>>(new Map());
  const thumbnailsRef = useRef<Map<number, string>>(thumbnails);
  const session = useRef<{ signature: string; pageCount: number; scale: number } | null>(null);
  const targetKey = pageNumbers?.join(",") ?? "*";
  const targetCache = useRef<{
    key: string;
    pageCount: number;
    pages: number[];
  } | null>(null);
  if (targetCache.current?.key !== targetKey || targetCache.current.pageCount !== pageCount) {
    targetCache.current = {
      key: targetKey,
      pageCount,
      pages: Array.from(
        new Set(pageNumbers ?? Array.from({ length: pageCount }, (_, index) => index + 1))
      )
        .filter((page) => Number.isInteger(page) && page >= 1 && page <= pageCount)
        .sort((a, b) => a - b),
    };
  }
  const targetPages = targetCache.current.pages;

  // Miroir à jour du dernier état commité, lu par l'effet de rendu pour
  // déterminer les pages cibles déjà en cache. Déclaré AVANT l'effet de
  // rendu pour qu'il s'exécute en premier après chaque commit.
  useEffect(() => {
    thumbnailsRef.current = thumbnails;
  }, [thumbnails]);

  useEffect(() => {
    if (!pdfFile || targetPages.length === 0) return;
    let cancelled = false;
    const cacheLimit = Math.max(1, maxCached);

    (async () => {
      let renderer: import("@giga-pdf/canvas").PDFRenderer | null = null;
      try {
        const arrayBuffer = await pdfFile.arrayBuffer();
        if (cancelled) return;
        const signature = await hashBuffer(arrayBuffer);
        if (cancelled) return;

        const prev = session.current;
        const sameContent =
          prev !== null &&
          prev.signature === signature &&
          prev.pageCount === pageCount &&
          prev.scale === scale;
        session.current = { signature, pageCount, scale };

        let cached = thumbnailsRef.current;
        if (!sameContent) {
          // Nouveau contenu binaire : toutes les vignettes cachées peuvent
          // être périmées. On ne vide que si nécessaire pour éviter un
          // re-rendu inutile au premier montage.
          cached = new Map();
          if (thumbnailsRef.current.size > 0) {
            thumbnailsRef.current = new Map();
            setThumbnails(new Map());
          }
        }

const missing = targetPages.filter((page) => !cached.has(page));
        if (missing.length === 0) return;

        const { PDFRenderer } = await import("@giga-pdf/canvas");
        renderer = new PDFRenderer();
        await renderer.loadDocument(arrayBuffer);

        const updates = new Map<number, string>();
        for (const pageNum of missing) {
          if (cancelled) return;
          try {
            updates.set(pageNum, await renderer.renderPageToDataURL(pageNum, { scale }));
          } catch (err) {
            clientLogger.warn(`[useThumbnails] failed for page ${pageNum}:`, err);
          }
        }
        if (cancelled || updates.size === 0) return;

        // UN seul commit pour tout le batch ; en cas de contenu identique on
        // fusionne avec le cache existant, sinon on repart d'une map vide.
        setThumbnails((current) => {
          const next = sameContent ? new Map(current) : new Map();
          for (const [pageNum, dataUrl] of updates) {
            next.delete(pageNum);
            next.set(pageNum, dataUrl);
          }
          while (next.size > cacheLimit) {
            const oldest = next.keys().next().value;
            if (oldest === undefined) break;
            next.delete(oldest);
          }
          return next;
        });
      } catch (err) {
        clientLogger.error("[useThumbnails] rendering failed:", err);
      } finally {
        renderer?.dispose();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfFile, targetPages, pageCount, scale, maxCached]);

  return thumbnails;
}

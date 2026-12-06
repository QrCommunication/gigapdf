"use client";

import { useEffect, useRef, useState } from "react";
import { clientLogger } from "@/lib/client-logger";

const DEFAULT_MAX_THUMBNAILS = 60;

/**
 * Génère les vignettes côté client, uniquement pour `pageNumbers` quand cette
 * liste est fournie. Le cache conserve les autres vignettes déjà calculées et
 * reste borné à `maxCached` entrées (les plus anciennes sont évincées).
 */
export function usePageThumbnails(
  pdfFile: File | null,
  pageCount: number,
  options: {
    scale?: number;
    pageNumbers?: readonly number[];
    maxCached?: number;
  } = {}
): Map<number, string> {
  const { scale = 0.18, pageNumbers, maxCached = DEFAULT_MAX_THUMBNAILS } = options;
  const [thumbnails, setThumbnails] = useState<Map<number, string>>(new Map());
  const previousFile = useRef<File | null>(null);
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

  useEffect(() => {
    if (!pdfFile || targetPages.length === 0) return;
    let cancelled = false;
    if (previousFile.current !== pdfFile) {
      previousFile.current = pdfFile;
      setThumbnails(new Map());
    }
    const cacheLimit = Math.max(1, maxCached);

    (async () => {
      let renderer: import("@giga-pdf/canvas").PDFRenderer | null = null;
      try {
        const arrayBuffer = await pdfFile.arrayBuffer();
        if (cancelled) return;

        const { PDFRenderer } = await import("@giga-pdf/canvas");
        renderer = new PDFRenderer();
        await renderer.loadDocument(arrayBuffer);

        for (const pageNum of targetPages) {
          if (cancelled) break;
          try {
            const dataUrl = await renderer.renderPageToDataURL(pageNum, { scale });
            if (!cancelled) {
              setThumbnails((current) => {
                const next = new Map(current);
                next.delete(pageNum);
                next.set(pageNum, dataUrl);
                while (next.size > cacheLimit) {
                  const oldest = next.keys().next().value;
                  if (oldest === undefined) break;
                  next.delete(oldest);
                }
                return next;
              });
            }
          } catch (err) {
            clientLogger.warn(`[useThumbnails] failed for page ${pageNum}:`, err);
          }
        }
      } catch (err) {
        clientLogger.error("[useThumbnails] rendering failed:", err);
      } finally {
        renderer?.dispose();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfFile, targetPages, scale, maxCached]);

  return thumbnails;
}

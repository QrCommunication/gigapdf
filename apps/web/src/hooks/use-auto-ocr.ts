"use client";

import { useEffect, useRef } from "react";
import { useMakeSearchablePdf, useIsOcrAvailable } from "@giga-pdf/api";
import type { PageObject, Element } from "@giga-pdf/types";
import { clientLogger } from "@/lib/client-logger";

const AUTO_OCR_DISABLED_KEY = "gigapdf-auto-ocr-disabled";

/**
 * Maximum page count for which automatic searchable OCR may fire on load.
 * Above this threshold the auto-trigger is disabled entirely — the manual
 * OcrDialog (whole document or current page) remains the way to OCR large documents.
 */
export const AUTO_OCR_MAX_PAGES = 50;

/**
 * Returns true when the user has opted out of automatic OCR for image-only PDFs.
 * Reads from localStorage; safe to call during SSR (returns false).
 */
function isAutoOcrDisabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(AUTO_OCR_DISABLED_KEY) === "true";
  } catch {
    return false;
  }
}

/**
 * Persist the user's opt-out preference for automatic OCR.
 */
export function setAutoOcrDisabled(disabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (disabled) {
      localStorage.setItem(AUTO_OCR_DISABLED_KEY, "true");
    } else {
      localStorage.removeItem(AUTO_OCR_DISABLED_KEY);
    }
  } catch {
    // localStorage unavailable (private browsing, quota exceeded) — silent no-op.
  }
}

/**
 * Returns true when every page in the document contains zero text elements,
 * indicating a scanned / image-only PDF that would benefit from OCR.
 * Mixed documents (at least one page with text) return false to avoid
 * auto-triggering on partially-scanned files.
 */
function isImageOnlyDocument(pages: PageObject[]): boolean {
  if (pages.length === 0) return false;
  return pages.every((page) => {
    const textElements = page.elements.filter(
      (el: Element) => el.type === "text" && (el.content ?? "").trim().length > 0
    );
    return textElements.length === 0;
  });
}

/**
 * Progression de l'auto-OCR page par page : `completed` pages réellement
 * terminées sur `total` pages du document (0/total au démarrage).
 */
export interface AutoOcrProgress {
  completed: number;
  total: number;
}

export interface UseAutoOcrOptions {
  /** Whether the initial document load has completed. */
  loading: boolean;
  /** Parsed pages from useDocument (available after load completes). */
  pages: PageObject[];
  /**
   * Stable identity of the loaded document. The auto-trigger is guarded by THIS
   * (not by the `pages` array reference): lazy hydration replaces `pages` without
   * changing the document, and re-triggering on every replacement would launch
   * concurrent whole-document OCRs that saturate the single-threaded OCR service
   * and time out. At most one attempt per documentId.
   */
  documentId: string | null;
  /** The current PDF file backing the editor (fed to makeSearchablePdf). */
  currentFile: File | null;
  /**
   * Called with the OCR'd blob so the editor can adopt it as the live
   * document (same contract as OcrDialog.onApplied).
   */
  onApplied: (blob: Blob) => void;
  /**
   * Optional toast/notification bridge. When provided, the hook calls
   * `onNotify("start")` before OCR begins, `onNotify("progress", { completed,
   * total })` at start (0/total) and after each page actually completes,
   * `onNotify("complete")` after success, or `onNotify("error", message)` on
   * failure — the message names the failing page (`page N/total`). A result
   * with zero words added across ALL pages (unchanged document) counts as a
   * failure: it is reported via `onNotify("error", …)` and `onApplied` is NOT
   * called. A single page with zero words does not stop the flow.
   */
  onNotify?: (
    event: "start" | "complete" | "error" | "progress",
    detail?: string | AutoOcrProgress
  ) => void;
}

/**
 * Post-parse hook that automatically runs searchable OCR on image-only PDFs.
 *
 * Trigger conditions (ALL must be met):
 *   - Initial load has completed (`loading === false`)
 *   - Every page has zero text elements (image-only document)
 *   - The document has at most AUTO_OCR_MAX_PAGES pages (50) — larger
 *     image-only documents never auto-trigger; use the manual OcrDialog
 *   - The OCR service is available (probed via useIsOcrAvailable)
 *   - The user has not opted out via localStorage (`gigapdf-auto-ocr-disabled`)
 *   - A currentFile is available to feed to the OCR pipeline
 *
 * The OCR runs SEQUENTIALLY, one bounded request per page
 * (`pageRange: { from: i, to: i }`), feeding each call the blob returned by the
 * previous one — a single whole-document request exceeded the proxy timeout on
 * large scans (HTTP 504 after >30 min, original scan left unchanged). The final
 * blob is applied ONCE via onApplied at the very end: applying an intermediate
 * blob would change currentFile and the effect cleanup would cancel the flow.
 *
 * The hook fires at most once per document identity (tracked by ref). Re-renders
 * caused by state updates during the OCR flow do not re-trigger it. Failures are
 * logged and surfaced via onNotify (naming the failing page) but never throw —
 * no partial result is ever applied, and the manual OcrDialog remains the fallback.
 */
export function useAutoOcr({
  loading,
  pages,
  documentId,
  currentFile,
  onApplied,
  onNotify,
}: UseAutoOcrOptions): void {
  const makeSearchable = useMakeSearchablePdf();
  const availabilityCheck = useIsOcrAvailable();

  // Un seul essai par IDENTITÉ DE DOCUMENT. `pages` est lu via une ref et n'est
  // PAS dans les deps de l'effet : l'hydratation lazy remplace `pages` à chaque
  // page, et le garder en deps re-exécuterait l'effet → le cleanup annulerait le
  // flux OCR en vol (pending availability/makeSearchable) puis le re-run skipperait
  // (documentId déjà « attempted ») → aucun OCR ne partirait. Les deps stables
  // `[loading, currentFile, documentId]` ne changent pas pendant l'hydratation
  // ni pendant le flux (onApplied n'est appelé qu'à la toute fin), donc le flux
  // lancé n'est jamais annulé par une mise à jour de pages.
  const attemptedDocRef = useRef<string | null>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    const currentPages = pagesRef.current;
    // Gate: only run after initial load completes with pages available.
    if (loading || currentPages.length === 0 || !currentFile || !documentId) return;
    if (attemptedDocRef.current === documentId) return;
    if (isAutoOcrDisabled()) return;
    if (!isImageOnlyDocument(currentPages)) return;
    // Garde-fou : au-delà de AUTO_OCR_MAX_PAGES, ne JAMAIS lancer l'OCR searchable
    // du document entier au chargement — le dialog manuel (document entier ou page
    // courante) reste la voie pour les gros documents.
    if (currentPages.length > AUTO_OCR_MAX_PAGES) {
      attemptedDocRef.current = documentId;
      clientLogger.info(
        "[useAutoOcr] Image-only document exceeds auto-OCR page limit — skipping auto-trigger",
        {
          pageCount: currentPages.length,
          maxPages: AUTO_OCR_MAX_PAGES,
        }
      );
      return;
    }

    let cancelled = false;
    attemptedDocRef.current = documentId;

    (async () => {
      const total = currentPages.length;
      // Page dont la requête est en vol (0 = aucune) : sert à localiser l'erreur.
      let pageInFlight = 0;
      try {
        const available = await availabilityCheck.mutateAsync();
        if (cancelled || !available) {
          if (!available) {
            clientLogger.debug("[useAutoOcr] OCR service unavailable — skipping auto-trigger");
          }
          return;
        }

        clientLogger.info("[useAutoOcr] Image-only document detected — triggering searchable OCR", {
          pageCount: total,
        });
        onNotify?.("start");
        onNotify?.("progress", { completed: 0, total });

        // UNE requête bornée par page, séquentielle : chaque réponse contient le
        // document entier avec le calque de texte de la page traitée, et le blob
        // résultat alimente l'appel suivant. Une requête whole-doc unique
        // dépassait le timeout proxy sur les gros scans (HTTP 504 après >30 min) ;
        // des requêtes courtes page par page restent sous le timeout.
        let working: File | Blob = currentFile;
        let wordsAdded = 0;
        for (let page = 1; page <= total; page++) {
          if (cancelled) return;
          pageInFlight = page;
          const result = await makeSearchable.mutateAsync({
            file: working,
            options: { dpi: 144, pageRange: { from: page, to: page } },
          });
          if (cancelled) return;
          // Une page sans mots ajoutés n'interrompt pas le flux : on chaîne
          // quand même son blob et on continue (le total decide du succès).
          working = result.blob;
          wordsAdded += result.wordsAdded;
          onNotify?.("progress", { completed: page, total });
        }
        pageInFlight = 0;

        if (cancelled) return;

        // Toutes les pages à 0 mot (X-Ocr-Words-Added: 0 partout) : le document
        // est inchangé. Ne JAMAIS l'adopter comme un succès — notifier l'absence
        // de texte cherchable. `attemptedDocRef` reste posé : pas de retry
        // automatique, le dialog manuel est le repli.
        if (wordsAdded <= 0) {
          clientLogger.warn("[useAutoOcr] Searchable OCR produced no text — blob not applied", {
            pagesProcessed: total,
            wordsAdded,
          });
          onNotify?.(
            "error",
            "OCR produced no searchable text (0 words added) — the document was left unchanged. Try the manual OCR dialog."
          );
          return;
        }

        clientLogger.info("[useAutoOcr] Searchable OCR complete", {
          pagesProcessed: total,
          wordsAdded,
        });
        onNotify?.("complete");
        // UNE seule application, du blob FINAL : adopter un blob intermédiaire
        // changerait currentFile → le cleanup de l'effet annulerait le flux en vol.
        onApplied(working);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Unknown error";
        // L'erreur indique la page fautive ; aucun succès partiel n'est appliqué.
        const detail =
          pageInFlight > 0 ? `OCR failed on page ${pageInFlight}/${total}: ${message}` : message;
        clientLogger.warn("[useAutoOcr] Auto-OCR failed — manual dialog remains available", {
          page: pageInFlight,
          total,
          err,
        });
        onNotify?.("error", detail);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, currentFile, documentId]);
}

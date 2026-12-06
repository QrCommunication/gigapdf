/**
 * Garde-fou auto-OCR : un document image-only de grande taille (> AUTO_OCR_MAX_PAGES)
 * ne doit JAMAIS déclencher automatiquement l'OCR éditable du document entier
 * au chargement — l'OCR reste accessible manuellement via OcrDialog (page courante),
 * comportement qui n'est PAS couvert ici (ce fichier ne teste que le hook).
 *
 * SCÉNARIOS TESTÉS :
 *  - pages > AUTO_OCR_MAX_PAGES (image-only) → aucun appel availability/OCR, aucune notif
 *  - pages === AUTO_OCR_MAX_PAGES (image-only) → comportement inchangé (OCR déclenché)
 *  - pages < AUTO_OCR_MAX_PAGES (image-only) → comportement inchangé (OCR déclenché)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";

// ---------------------------------------------------------------------------
// Mock du module @giga-pdf/api
// ---------------------------------------------------------------------------

const mockMakeEditable = vi.fn();
const mockIsOcrAvailable = vi.fn();

vi.mock("@giga-pdf/api", () => ({
  useMakeEditableOcrPdf: () => ({ mutateAsync: mockMakeEditable }),
  useIsOcrAvailable: () => ({ mutateAsync: mockIsOcrAvailable }),
}));

// Import après le mock
import { useAutoOcr, AUTO_OCR_MAX_PAGES } from "../use-auto-ocr";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Construit `count` pages sans aucun élément texte (document image-only). */
function imageOnlyPages(count: number): PageObject[] {
  return Array.from({ length: count }, (_, index) => ({
    pageNumber: index + 1,
    elements: [],
  })) as unknown as PageObject[];
}

function baseOptions(overrides: Partial<Parameters<typeof useAutoOcr>[0]> = {}) {
  return {
    loading: false,
    pages: imageOnlyPages(3),
    currentFile: new File(["%PDF-fake"], "scan.pdf", { type: "application/pdf" }),
    onApplied: vi.fn(),
    onNotify: vi.fn(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockIsOcrAvailable.mockResolvedValue(true);
  mockMakeEditable.mockResolvedValue({
    blob: new Blob(["%PDF-ocr"], { type: "application/pdf" }),
    pagesProcessed: 3,
    wordsAdded: 42,
    masksApplied: 3,
  });
});

// ---------------------------------------------------------------------------
// Garde-fou grande taille
// ---------------------------------------------------------------------------

describe("useAutoOcr — garde-fou document de grande taille", () => {
  it("un document image-only de plus de AUTO_OCR_MAX_PAGES pages ne déclenche JAMAIS l'OCR automatique", async () => {
    const options = baseOptions({ pages: imageOnlyPages(AUTO_OCR_MAX_PAGES + 1) });

    renderHook(() => useAutoOcr(options));

    // Laisser le temps à d'éventuelles micro-tâches async de se résoudre
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockIsOcrAvailable).not.toHaveBeenCalled();
    expect(mockMakeEditable).not.toHaveBeenCalled();
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("start");
  });

  it("un document image-only d'exactement AUTO_OCR_MAX_PAGES pages conserve le comportement automatique", async () => {
    const options = baseOptions({ pages: imageOnlyPages(AUTO_OCR_MAX_PAGES) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeEditable).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(options.onNotify).toHaveBeenCalledWith("start");
    expect(options.onNotify).toHaveBeenCalledWith("complete");
  });

  it("un petit document image-only (< AUTO_OCR_MAX_PAGES) conserve le comportement automatique", async () => {
    const options = baseOptions({ pages: imageOnlyPages(3) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeEditable).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
  });
});

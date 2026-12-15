/**
 * Garde-fou auto-OCR : un document image-only de grande taille (> AUTO_OCR_MAX_PAGES)
 * ne doit JAMAIS déclencher automatiquement l'OCR cherchable du document entier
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

const mockMakeSearchable = vi.fn();
const mockMakeEditable = vi.fn();
const mockIsOcrAvailable = vi.fn();

vi.mock("@giga-pdf/api", () => ({
  useMakeSearchablePdf: () => ({ mutateAsync: mockMakeSearchable }),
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
    documentId: "doc-test",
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
  mockMakeSearchable.mockResolvedValue({
    blob: new Blob(["%PDF-ocr"], { type: "application/pdf" }),
    pagesProcessed: 3,
    wordsAdded: 42,
    masksAdded: 3,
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
    expect(mockMakeSearchable).not.toHaveBeenCalled();
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("start");
  });

  it("un document image-only d'exactement AUTO_OCR_MAX_PAGES pages conserve le comportement automatique", async () => {
    const options = baseOptions({ pages: imageOnlyPages(AUTO_OCR_MAX_PAGES) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(options.onNotify).toHaveBeenCalledWith("start");
    expect(options.onNotify).toHaveBeenCalledWith("complete");
  });

  it("un petit document image-only (< AUTO_OCR_MAX_PAGES) utilise l'OCR searchable sans altérer le scan", async () => {
    const options = baseOptions({ pages: imageOnlyPages(3) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(mockMakeEditable).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Déduplication par identité de document (hydratation lazy)
// ---------------------------------------------------------------------------

describe("useAutoOcr — un seul essai par documentId", () => {
  it("ne relance PAS l'OCR quand la référence de `pages` change pour le même document (hydratation lazy)", async () => {
    const options = baseOptions({ pages: imageOnlyPages(3) });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });

    // L'hydratation lazy remplace le tableau `pages` (nouvelle référence, même
    // documentId) : l'OCR ne doit PAS être relancé (pas d'OCR concurrents).
    rerender({ ...options, pages: imageOnlyPages(3) });
    rerender({ ...options, pages: imageOnlyPages(3) });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    expect(options.onApplied).toHaveBeenCalledTimes(1);
  });

  it("relance l'OCR pour un NOUVEAU documentId", async () => {
    const options = baseOptions({ pages: imageOnlyPages(3), documentId: "doc-a" });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });

    rerender({ ...options, documentId: "doc-b", pages: imageOnlyPages(3) });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(2);
    });
  });

  it("ne déclenche pas si documentId est null", async () => {
    const options = baseOptions({ documentId: null });

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).not.toHaveBeenCalled();
  });

  it("l'OCR part même si `pages` s'hydrate PENDANT le check de disponibilité (pas d'annulation du flux en vol)", async () => {
    // Disponibilité bloquée : le flux async est en vol au moment où l'hydratation
    // lazy remplace `pages`. L'effet ne doit PAS être annulé/re-skipper.
    // Holder objet (pas un `let` nu) : TS ne narrow pas une propriété d'objet
    // assignée dans une closure, sinon `release?.()` devient `never` (TS2349).
    const gate: { release: (() => void) | null } = { release: null };
    mockIsOcrAvailable.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          gate.release = () => resolve(true);
        })
    );

    const options = baseOptions({ pages: imageOnlyPages(3) });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    // Hydratation lazy pendant que la disponibilité est encore en attente.
    rerender({ ...options, pages: imageOnlyPages(3) });
    rerender({ ...options, pages: imageOnlyPages(3) });

    gate.release?.();

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
  });
});

// ---------------------------------------------------------------------------
// Résultat sans texte cherchable (wordsAdded = 0) : pas de faux succès
// ---------------------------------------------------------------------------

describe("useAutoOcr — OCR terminé sans aucun mot ajouté (wordsAdded = 0)", () => {
  beforeEach(() => {
    // Réponse 200 mais X-Ocr-Words-Added: 0 (échec embed / scripts non couverts) :
    // le blob renvoyé est inchangé, il ne doit PAS être adopté comme un succès.
    mockMakeSearchable.mockResolvedValue({
      blob: new Blob(["%PDF-unchanged"], { type: "application/pdf" }),
      pagesProcessed: 3,
      wordsAdded: 0,
      masksAdded: 0,
    });
  });

  it("n'applique PAS le blob et ne notifie PAS 'complete' quand wordsAdded est 0", async () => {
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith("error", expect.any(String));
    });

    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
  });

  it("notifie honnêtement qu'aucun texte cherchable n'a pu être produit", async () => {
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith(
        "error",
        expect.stringMatching(/no searchable text/i)
      );
    });
  });

  it("ne relance PAS l'auto-OCR après un résultat à 0 mot (pas de boucle)", async () => {
    const options = baseOptions();
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith("error", expect.any(String));
    });

    // L'hydratation lazy remplace `pages` (toujours image-only) : aucun retry.
    rerender({ ...options, pages: imageOnlyPages(3) });
    rerender({ ...options, pages: imageOnlyPages(3) });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    expect(options.onApplied).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Erreurs existantes préservées
// ---------------------------------------------------------------------------

describe("useAutoOcr — échec du service OCR", () => {
  it("notifie 'error' avec le message et n'applique pas le blob quand makeSearchable rejette", async () => {
    mockMakeSearchable.mockRejectedValue(new Error("OCR service crashed"));
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith("error", "OCR service crashed");
    });

    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
  });
});

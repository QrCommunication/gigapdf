/**
 * Auto-OCR séquentiel PAGE PAR PAGE : le hook ne lance plus UNE requête
 * searchable whole-doc (timeout proxy HTTP 504 après >30 min sur les gros
 * scans), mais une requête bornée par page via useMakeSearchablePdf
 * { dpi: 144, pageRange: { from: i, to: i } }, en chaînant le blob résultat
 * de la page i dans l'appel de la page i+1.
 *
 * SCÉNARIOS TESTÉS :
 *  - 13 pages ⇒ 13 appels SÉQUENTIELS (jamais concurrents), bytes chaînés,
 *    options { dpi: 144, pageRange: { from: i, to: i } } ;
 *  - progress 0/13 puis 1/13…13/13, start avant, complete après ;
 *  - onApplied UNE seule fois, À LA FIN (un blob intermédiaire changerait
 *    currentFile → le cleanup annulerait le flux en vol) ;
 *  - une page à 0 mot n'interrompt pas le flux, mais un TOTAL à 0 mot est
 *    rejeté honnêtement (aucun blob appliqué) ;
 *  - échec page N : erreur indiquant la page, AUCUNE application partielle,
 *    pages suivantes jamais demandées ;
 *  - annulation (démontage / changement de document) silencieuse ;
 *  - garde-fous préservés : at-most-once par documentId (hydratation lazy),
 *    opt-out localStorage, seuil AUTO_OCR_MAX_PAGES, documents mixtes,
 *    service indisponible, documentId null, loading.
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

// onApplied/onNotify restent TOUJOURS des mocks vi.fn (le spread d'overrides
// typés UseAutoOcrOptions élargirait leur type en union fn | Mock, cassant
// l'accès à `.mock.calls` sous tsc).
type BaseOverrides = Partial<
  Omit<Parameters<typeof useAutoOcr>[0], "onApplied" | "onNotify">
>;

function baseOptions(overrides: BaseOverrides = {}) {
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

type SearchableCall = {
  file: File | Blob;
  options: { dpi: number; pageRange: { from: number; to: number } };
};

/** Résultat OCR d'UNE page : blob identifiable pour vérifier le chaînage. */
function pageResult(page: number, wordsAdded = 7) {
  return {
    blob: new Blob([`%PDF-ocr-page-${page}`], { type: "application/pdf" }),
    pagesProcessed: 1,
    wordsAdded,
  };
}

/**
 * Mock page par page : un blob distinct par page (capture dans `produced`),
 * résolution asynchrone et compteur de concurrence pour prouver que les
 * appels sont SÉQUENTIELS (jamais deux requêtes en vol).
 */
function mockPerPage(wordsForPage?: (page: number) => number) {
  const produced: Blob[] = [];
  const concurrency = { inFlight: 0, max: 0 };
  mockMakeSearchable.mockImplementation(async ({ options }: SearchableCall) => {
    const page = options.pageRange.from;
    concurrency.inFlight += 1;
    concurrency.max = Math.max(concurrency.max, concurrency.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 0));
    concurrency.inFlight -= 1;
    const result = pageResult(page, wordsForPage ? wordsForPage(page) : 7);
    produced.push(result.blob);
    return result;
  });
  return { produced, concurrency };
}

/** Progress events émis via onNotify, dans l'ordre. */
function progressEvents(onNotify: ReturnType<typeof vi.fn>) {
  return onNotify.mock.calls
    .filter(([event]) => event === "progress")
    .map(([, detail]) => detail);
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockIsOcrAvailable.mockResolvedValue(true);
});

// ---------------------------------------------------------------------------
// Traitement séquentiel page par page
// ---------------------------------------------------------------------------

describe("useAutoOcr — traitement séquentiel page par page", () => {
  it("13 pages ⇒ 13 appels séquentiels {dpi:144, pageRange:{from:i,to:i}}, bytes chaînés, onApplied final unique", async () => {
    const { produced, concurrency } = mockPerPage();
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });

    expect(mockMakeSearchable).toHaveBeenCalledTimes(13);
    // Jamais deux requêtes en vol : le flux est strictement séquentiel.
    expect(concurrency.max).toBe(1);

    mockMakeSearchable.mock.calls.forEach(([call], index) => {
      expect((call as SearchableCall).options).toEqual({
        dpi: 144,
        pageRange: { from: index + 1, to: index + 1 },
      });
    });

    // Chaînage : l'appel 1 reçoit le File original, l'appel i reçoit le blob
    // produit par l'appel i-1 (le document entier avec le calque accumulé).
    expect((mockMakeSearchable.mock.calls[0]![0] as SearchableCall).file).toBe(
      options.currentFile
    );
    for (let i = 1; i < 13; i++) {
      expect((mockMakeSearchable.mock.calls[i]![0] as SearchableCall).file).toBe(
        produced[i - 1]
      );
    }

    // UNE seule application, du blob FINAL (page 13 incluse).
    expect(options.onApplied).toHaveBeenCalledTimes(1);
    expect(options.onApplied).toHaveBeenCalledWith(produced[12]);
    expect(mockMakeEditable).not.toHaveBeenCalled();
  });

  it("émet progress 0/13 puis 1/13…13/13, start avant et complete après", async () => {
    mockPerPage();
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });

    const events = options.onNotify.mock.calls;
    expect(events[0]).toEqual(["start"]);
    expect(progressEvents(options.onNotify)).toEqual(
      Array.from({ length: 14 }, (_, completed) => ({ completed, total: 13 }))
    );
    expect(events[events.length - 1]).toEqual(["complete"]);
  });

  it("onApplied n'est appelé qu'À LA FIN : aucune application ni complete pendant que la dernière page est en vol", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const produced: Blob[] = [];
    mockMakeSearchable.mockImplementation(async ({ options }: SearchableCall) => {
      const page = options.pageRange.from;
      const result = pageResult(page);
      produced.push(result.blob);
      if (page === 13) {
        return new Promise((resolve) => {
          gate.release = () => resolve(result);
        });
      }
      return result;
    });
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(13);
    });
    // Les 12 premières pages sont terminées, la 13e est en vol : le blob
    // intermédiaire ne doit JAMAIS être appliqué (currentFile changerait →
    // le cleanup de l'effet annulerait le flux).
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");

    gate.release!();

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(options.onApplied).toHaveBeenCalledWith(produced[12]);
  });
});

// ---------------------------------------------------------------------------
// Pages sans mots : tolérées à l'unité, rejetées si le TOTAL est 0
// ---------------------------------------------------------------------------

describe("useAutoOcr — pages sans mots ajoutés", () => {
  it("une page à 0 mot n'interrompt pas le flux : 13 pages traitées, blob final appliqué", async () => {
    const { produced } = mockPerPage((page) => (page === 2 ? 0 : 7));
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(13);
    expect(options.onApplied).toHaveBeenCalledWith(produced[12]);
    expect(options.onNotify).toHaveBeenCalledWith("complete");
    expect(options.onNotify).not.toHaveBeenCalledWith("error", expect.anything());
  });

  it("TOTAL à 0 mot : erreur honnête, aucun blob appliqué, pas de faux succès", async () => {
    mockPerPage(() => 0);
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith(
        "error",
        expect.stringMatching(/no searchable text/i)
      );
    });
    // Toutes les pages ont été tentées (une page vide n'arrête pas le flux)…
    expect(mockMakeSearchable).toHaveBeenCalledTimes(13);
    // …mais le document reste inchangé : AUCUNE application.
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
  });

  it("ne relance PAS l'auto-OCR après un total à 0 mot (pas de boucle)", async () => {
    mockPerPage(() => 0);
    const options = baseOptions();
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith("error", expect.any(String));
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(3);

    // L'hydratation lazy remplace `pages` (toujours image-only) : aucun retry.
    rerender({ ...options, pages: imageOnlyPages(3) });
    rerender({ ...options, pages: imageOnlyPages(3) });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).toHaveBeenCalledTimes(3);
    expect(options.onApplied).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Échec en cours de flux : erreur page N, jamais de succès partiel
// ---------------------------------------------------------------------------

describe("useAutoOcr — échec d'une page en cours de flux", () => {
  it("échec page 5/13 : erreur indiquant la page, aucun blob appliqué, pages 6+ jamais demandées", async () => {
    mockMakeSearchable.mockImplementation(async ({ options }: SearchableCall) => {
      const page = options.pageRange.from;
      if (page === 5) throw new Error("HTTP 504 Gateway Timeout");
      return pageResult(page);
    });
    const options = baseOptions({ pages: imageOnlyPages(13) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("page 5/13")
      );
    });
    const errorCall = options.onNotify.mock.calls.find(([event]) => event === "error");
    expect(errorCall![1]).toContain("HTTP 504");

    // Pages 1..5 tentées, 6..13 jamais demandées, AUCUNE application partielle.
    expect(mockMakeSearchable).toHaveBeenCalledTimes(5);
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
    // La progression s'arrête à la dernière page RÉELLEMENT terminée (4/13).
    const progress = progressEvents(options.onNotify);
    expect(progress[progress.length - 1]).toEqual({ completed: 4, total: 13 });
  });

  it("échec dès la page 1 : le message d'erreur porte la page et le message original", async () => {
    mockMakeSearchable.mockRejectedValue(new Error("OCR service crashed"));
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onNotify).toHaveBeenCalledWith(
        "error",
        expect.stringContaining("page 1/3")
      );
    });
    const errorCall = options.onNotify.mock.calls.find(([event]) => event === "error");
    expect(errorCall![1]).toContain("OCR service crashed");
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
  });
});

// ---------------------------------------------------------------------------
// Annulation silencieuse
// ---------------------------------------------------------------------------

describe("useAutoOcr — annulation", () => {
  it("démontage en cours de flux : arrêt net, ni onApplied ni erreur, pages suivantes non demandées", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    mockMakeSearchable.mockImplementation(async ({ options }: SearchableCall) => {
      const page = options.pageRange.from;
      const result = pageResult(page);
      if (page === 2) {
        return new Promise((resolve) => {
          gate.release = () => resolve(result);
        });
      }
      return result;
    });
    const options = baseOptions();
    const { unmount } = renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(2);
    });

    unmount();
    gate.release!();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).toHaveBeenCalledTimes(2);
    expect(options.onApplied).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalledWith("complete");
    expect(options.onNotify).not.toHaveBeenCalledWith("error", expect.anything());
  });

  it("changement de document en cours de flux : l'ancien flux est annulé sans application, le nouveau repart", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    let callCount = 0;
    mockMakeSearchable.mockImplementation(async ({ options }: SearchableCall) => {
      callCount += 1;
      // Seul le 2e appel (page 2 du premier document) est bloqué.
      if (callCount === 2) {
        return new Promise((resolve) => {
          gate.release = () => resolve(pageResult(2));
        });
      }
      return pageResult(options.pageRange.from);
    });
    const options = baseOptions({ documentId: "doc-a" });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(2);
    });

    // Nouveau document : le cleanup annule le flux de doc-a, doc-b repart.
    rerender({
      ...options,
      documentId: "doc-b",
      pages: imageOnlyPages(3),
      currentFile: new File(["%PDF-doc-b"], "doc-b.pdf", { type: "application/pdf" }),
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(5); // 2 (doc-a) + 3 (doc-b)

    // La continuation de l'ancien flux (page 2 de doc-a) est silencieuse.
    gate.release!();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mockMakeSearchable).toHaveBeenCalledTimes(5);
    expect(options.onApplied).toHaveBeenCalledTimes(1);
    expect(options.onNotify).not.toHaveBeenCalledWith("error", expect.anything());
  });
});

// ---------------------------------------------------------------------------
// Garde-fous préservés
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

  it("un document image-only d'exactement AUTO_OCR_MAX_PAGES pages conserve le comportement automatique (50 appels page par page)", async () => {
    mockPerPage();
    const options = baseOptions({ pages: imageOnlyPages(AUTO_OCR_MAX_PAGES) });

    renderHook(() => useAutoOcr(options));

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(AUTO_OCR_MAX_PAGES);
    expect(options.onNotify).toHaveBeenCalledWith("start");
    expect(options.onNotify).toHaveBeenCalledWith("complete");
  });
});

describe("useAutoOcr — conditions de déclenchement préservées", () => {
  it("opt-out localStorage : aucun check de disponibilité, aucun OCR, aucune notification", async () => {
    localStorage.setItem("gigapdf-auto-ocr-disabled", "true");
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockIsOcrAvailable).not.toHaveBeenCalled();
    expect(mockMakeSearchable).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalled();
    expect(options.onApplied).not.toHaveBeenCalled();
  });

  it("document mixte (au moins une page avec texte) : pas d'auto-OCR", async () => {
    const pages = imageOnlyPages(3);
    pages[1] = {
      ...pages[1],
      elements: [{ type: "text", content: "texte déjà présent" }],
    } as unknown as PageObject;
    const options = baseOptions({ pages });

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockIsOcrAvailable).not.toHaveBeenCalled();
    expect(mockMakeSearchable).not.toHaveBeenCalled();
    expect(options.onApplied).not.toHaveBeenCalled();
  });

  it("ne déclenche pas si documentId est null", async () => {
    const options = baseOptions({ documentId: null });

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).not.toHaveBeenCalled();
  });

  it("ne déclenche pas pendant le chargement initial (loading=true)", async () => {
    const options = baseOptions({ loading: true });

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockIsOcrAvailable).not.toHaveBeenCalled();
    expect(mockMakeSearchable).not.toHaveBeenCalled();
  });

  it("service OCR indisponible : aucun appel searchable, pas de notification de démarrage", async () => {
    mockIsOcrAvailable.mockResolvedValue(false);
    const options = baseOptions();

    renderHook(() => useAutoOcr(options));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockIsOcrAvailable).toHaveBeenCalledTimes(1);
    expect(mockMakeSearchable).not.toHaveBeenCalled();
    expect(options.onNotify).not.toHaveBeenCalled();
    expect(options.onApplied).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Déduplication par identité de document (hydratation lazy)
// ---------------------------------------------------------------------------

describe("useAutoOcr — un seul essai par documentId", () => {
  it("ne relance PAS l'OCR quand la référence de `pages` change pour le même document (hydratation lazy)", async () => {
    mockPerPage();
    const options = baseOptions({ pages: imageOnlyPages(3) });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(3);

    // L'hydratation lazy remplace le tableau `pages` (nouvelle référence, même
    // documentId) : l'OCR ne doit PAS être relancé (pas d'OCR concurrents).
    rerender({ ...options, pages: imageOnlyPages(3) });
    rerender({ ...options, pages: imageOnlyPages(3) });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(mockMakeSearchable).toHaveBeenCalledTimes(3);
    expect(options.onApplied).toHaveBeenCalledTimes(1);
  });

  it("relance l'OCR pour un NOUVEAU documentId", async () => {
    mockPerPage();
    const options = baseOptions({ pages: imageOnlyPages(3), documentId: "doc-a" });
    const { rerender } = renderHook((props) => useAutoOcr(props), {
      initialProps: options,
    });

    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });

    rerender({ ...options, documentId: "doc-b", pages: imageOnlyPages(3) });

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(6);
    });
    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(2);
    });
  });

  it("l'OCR part même si `pages` s'hydrate PENDANT le check de disponibilité (pas d'annulation du flux en vol)", async () => {
    mockPerPage();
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
      expect(mockMakeSearchable).toHaveBeenCalledTimes(3);
    });
    await waitFor(() => {
      expect(options.onApplied).toHaveBeenCalledTimes(1);
    });
  });
});
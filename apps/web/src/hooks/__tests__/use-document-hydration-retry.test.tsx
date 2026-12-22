/**
 * use-document-hydration-retry.test.tsx
 *
 * Couvre la stratégie bornée de retry de `hydratePage` (pages en coquille
 * `pendingPages` hydratées à la demande via parse-from-s3) :
 *
 *  - échec de parse (500) sur une page visible → retries limités
 *    (HYDRATE_PAGE_MAX_ATTEMPTS au total) avec backoff, puis ARRÊT et état
 *    d'erreur par page exposé via `pageHydrationErrors` ;
 *  - publications répétées de `visiblePages` (nouvelle identité de Set à
 *    chaque render) ne déclenchent PAS d'appels supplémentaires pendant le
 *    backoff ni après l'abandon — comptage exact des fetches ;
 *  - succès après un échec transitoire → récupération propre (page remplacée,
 *    pas d'état d'erreur résiduel) ;
 *  - changement de document (reload) → état d'erreur par page effacé ;
 *  - `retryPageHydration` permet une nouvelle tentative manuelle après abandon ;
 *  - plusieurs pages visibles sont hydratées par une file à concurrence bornée
 *    (HYDRATE_PAGE_CONCURRENCY), jamais au-delà du plafond, sans doublon
 *    (timers réels pour mesurer la concurrence effective).
 *
 * Les tests de retry utilisent des timers fakés : le backoff est avancé
 * manuellement, ce qui rend le comptage des tentatives déterministe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Mock } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// ---------------------------------------------------------------------------
// Mock @/lib/api — `api` (top-level import) ET `getAuthToken` (dynamic import).
// ---------------------------------------------------------------------------
vi.mock("@/lib/api", () => ({
  api: {
    loadDocument: vi.fn(),
    getPageElements: vi.fn(),
  },
  getAuthToken: vi.fn().mockResolvedValue("test-token"),
}));

import { api } from "@/lib/api";
import {
  useDocument,
  HYDRATE_PAGE_MAX_ATTEMPTS,
  HYDRATE_PAGE_BACKOFF_BASE_MS,
  HYDRATE_PAGE_CONCURRENCY,
} from "../use-document";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Page minimale acceptée par le parser TS + mergeBackendElements. */
function page(n: number) {
  return {
    pageId: `p${n}`,
    pageNumber: n,
    dimensions: { width: 612, height: 792, rotation: 0 },
    mediaBox: { x: 0, y: 0, width: 612, height: 792 },
    cropBox: null,
    elements: [],
    preview: { thumbnailUrl: null, fullUrl: null },
  };
}

/** Réponse fetch minimale (le hook ne lit que .ok/.status/.json()). */
function okResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as unknown as Response;
}

function errorResponse(status: number): Response {
  return {
    ok: false,
    status,
    json: async () => ({}),
  } as unknown as Response;
}

const loadDocumentMock = api.loadDocument as unknown as Mock;
const getPageElementsMock = api.getPageElements as unknown as Mock;

/** Avance les fake timers par pas de `step` ms jusqu'à `cond` (ou timeout). */
async function flushUntil(cond: () => boolean, budgetMs = 30_000, step = 10) {
  for (let t = 0; t < budgetMs && !cond(); t += step) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(step);
    });
  }
  expect(cond()).toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  loadDocumentMock.mockResolvedValue({ document_id: "doc-1", name: "Doc" });
  getPageElementsMock.mockResolvedValue({ elements: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("useDocument hydratePage — retry borné", () => {
  it("caps retries on persistent 500 and exposes a per-page error state", async () => {
    // Load OK (pages 1-2, page 2 en coquille) puis TOUTES les hydratations en 500.
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({ pages: [page(1), { ...page(2), pageId: "shell-2" }], pendingPages: [2] })
      )
      .mockResolvedValue(errorResponse(500)) as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ visible }: { visible: ReadonlySet<number> }) =>
        useDocument({ storedDocumentId: "s1", visiblePages: visible }),
      { initialProps: { visible: new Set<number>([1]) } }
    );

    // Attendre la fin du chargement + l'épuisement des retries de la page 2.
    await flushUntil(() => Boolean(result.current.pageHydrationErrors[2]));

    // 1 fetch de load + exactement HYDRATE_PAGE_MAX_ATTEMPTS tentatives
    // d'hydratation : pas une de plus malgré l'échec.
    expect(global.fetch).toHaveBeenCalledTimes(1 + HYDRATE_PAGE_MAX_ATTEMPTS);
    expect(result.current.pageHydrationErrors[2]).toMatch(/500/);
    // La page reste en coquille (non hydratée).
    expect(result.current.document?.pages[1]?.pageId).toBe("shell-2");

    // Publications répétées de visiblePages (nouvelle identité de Set) :
    // aucune tentative supplémentaire après l'abandon.
    for (let i = 0; i < 5; i++) {
      rerender({ visible: new Set<number>([1]) });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HYDRATE_PAGE_BACKOFF_BASE_MS * 16);
    });
    expect(global.fetch).toHaveBeenCalledTimes(1 + HYDRATE_PAGE_MAX_ATTEMPTS);
  });

  it("does not fire extra fetches while a backoff retry is pending", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({ pages: [page(1), { ...page(2), pageId: "shell-2" }], pendingPages: [2] })
      )
      .mockResolvedValue(errorResponse(500)) as unknown as typeof fetch;

    const { result, rerender } = renderHook(
      ({ visible }: { visible: ReadonlySet<number> }) =>
        useDocument({ storedDocumentId: "s1", visiblePages: visible }),
      { initialProps: { visible: new Set<number>([1]) } }
    );

    // Première tentative d'hydratation échouée (2 fetches au total), un
    // backoff est maintenant armé.
    await flushUntil(() => (global.fetch as Mock).mock.calls.length >= 2);
    expect(result.current.pageHydrationErrors[2]).toBeUndefined();

    // Pendant la fenêtre de backoff, des publications répétées ne doivent
    // PAS court-circuiter le timer : toujours 2 fetches.
    for (let i = 0; i < 3; i++) {
      rerender({ visible: new Set<number>([1]) });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HYDRATE_PAGE_BACKOFF_BASE_MS - 1);
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);

    // Le backoff écoulé déclenche exactement UNE nouvelle tentative.
    await flushUntil(() => (global.fetch as Mock).mock.calls.length >= 3);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it("recovers cleanly after a transient failure (success on retry)", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({ pages: [page(1), { ...page(2), pageId: "shell-2" }], pendingPages: [2] })
      )
      .mockResolvedValueOnce(errorResponse(500))
      .mockResolvedValue(okResponse({ pages: [{ ...page(2), pageId: "full-2" }] })) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useDocument({ storedDocumentId: "s1", visiblePages: new Set([1]) })
    );

    await flushUntil(() => result.current.document?.pages[1]?.pageId === "full-2");

    // 1 load + 1 échec + 1 succès.
    expect(global.fetch).toHaveBeenCalledTimes(3);
    // Récupération propre : pas d'état d'erreur résiduel, page remplacée.
    expect(result.current.pageHydrationErrors).toEqual({});
    expect(result.current.document?.pages[1]?.pageId).toBe("full-2");
  });

  it("clears the per-page error state when the document changes (reload)", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({ pages: [page(1), { ...page(2), pageId: "shell-2" }], pendingPages: [2] })
      )
      .mockResolvedValue(errorResponse(500)) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useDocument({ storedDocumentId: "s1", visiblePages: new Set([1]) })
    );

    await flushUntil(() => Boolean(result.current.pageHydrationErrors[2]));

    // Le document suivant se charge proprement (plus de coquille).
    (global.fetch as Mock).mockResolvedValue(
      okResponse({ pages: [page(1), page(2)] })
    );
    await act(async () => {
      void result.current.reload();
    });
    await flushUntil(() => !result.current.loading);

    expect(result.current.pageHydrationErrors).toEqual({});
  });

  it("hydrates several visible pages with bounded concurrency", async () => {
    vi.useRealTimers();
    let releasePage2!: () => void;
    const page2Blocked = new Promise<void>((resolve) => {
      releasePage2 = resolve;
    });
    let inFlight = 0;
    let maxInFlight = 0;
    let call = 0;
    global.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (call++ === 0) {
        return okResponse({
          pages: [page(1), { ...page(2), pageId: "shell-2" }, { ...page(3), pageId: "shell-3" }],
          pendingPages: [2, 3],
        });
      }
      const pageNumber = JSON.parse(String(init?.body)).pages[0] as number;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (pageNumber === 2) await page2Blocked;
        return okResponse({ pages: [{ ...page(pageNumber), pageId: `full-${pageNumber}` }] });
      } finally {
        inFlight -= 1;
      }
    }) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useDocument({ storedDocumentId: "s1", visiblePages: new Set([1, 2]) })
    );

    const parseRequests = () =>
      (global.fetch as Mock).mock.calls.filter((call) => call[0] === "/api/pdf/parse-from-s3");

    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(inFlight).toBeGreaterThan(0));
    try {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      // La page 3 n'attend pas la page 2 : l'hydratation est concurrente…
      expect(maxInFlight).toBe(2);
      // …mais jamais au-delà du plafond.
      expect(maxInFlight).toBeLessThanOrEqual(HYDRATE_PAGE_CONCURRENCY);
      // Chargement initial + les deux hydratations.
      expect(parseRequests()).toHaveLength(3);
    } finally {
      releasePage2();
    }
    await waitFor(() => expect(result.current.document?.pages[2]?.pageId).toBe("full-3"));

    const requestedPages = parseRequests().map((call) =>
      JSON.parse(String((call[1] as RequestInit).body)).pages
    );
    expect(requestedPages).toEqual([[1], [2], [3]]);
  });

  it("never exceeds the concurrency cap when more pages are pending", async () => {
    vi.useRealTimers();
    const releases: Array<() => void> = [];
    const blocked = [2, 3, 4].map(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        })
    );
    let inFlight = 0;
    let maxInFlight = 0;
    let call = 0;
    global.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (call++ === 0) {
        return okResponse({
          pages: [
            page(1),
            { ...page(2), pageId: "shell-2" },
            { ...page(3), pageId: "shell-3" },
            { ...page(4), pageId: "shell-4" },
            { ...page(5), pageId: "shell-5" },
          ],
          pendingPages: [2, 3, 4, 5],
        });
      }
      const pageNumber = JSON.parse(String(init?.body)).pages[0] as number;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (pageNumber >= 2 && pageNumber <= 4) await blocked[pageNumber - 2];
        return okResponse({ pages: [{ ...page(pageNumber), pageId: `full-${pageNumber}` }] });
      } finally {
        inFlight -= 1;
      }
    }) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useDocument({ storedDocumentId: "s1", visiblePages: new Set([1, 2, 3, 4]) })
    );

    const parseRequests = () =>
      (global.fetch as Mock).mock.calls.filter((call) => call[0] === "/api/pdf/parse-from-s3");

    await waitFor(() => expect(result.current.loading).toBe(false));
    await waitFor(() => expect(maxInFlight).toBe(HYDRATE_PAGE_CONCURRENCY));
    try {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      // Trois pages en vol, la quatrième attend un créneau.
      expect(maxInFlight).toBe(HYDRATE_PAGE_CONCURRENCY);
      // Chargement initial + trois hydratations.
      expect(parseRequests()).toHaveLength(HYDRATE_PAGE_CONCURRENCY + 1);
    } finally {
      releases.forEach((release) => release());
    }
    await waitFor(() => expect(result.current.document?.pages[4]?.pageId).toBe("full-5"));
    expect(maxInFlight).toBeLessThanOrEqual(HYDRATE_PAGE_CONCURRENCY);
  });

  it("allows a manual retry after giving up via retryPageHydration", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        okResponse({ pages: [page(1), { ...page(2), pageId: "shell-2" }], pendingPages: [2] })
      )
      .mockResolvedValue(errorResponse(500)) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useDocument({ storedDocumentId: "s1", visiblePages: new Set([1]) })
    );

    await flushUntil(() => Boolean(result.current.pageHydrationErrors[2]));
    const callsAfterCap = (global.fetch as Mock).mock.calls.length;

    // Le backend reprend : une tentative manuelle doit aboutir et effacer l'erreur.
    (global.fetch as Mock).mockResolvedValue(
      okResponse({ pages: [{ ...page(2), pageId: "full-2" }] })
    );
    await act(async () => {
      result.current.retryPageHydration(2);
    });
    await flushUntil(() => result.current.document?.pages[1]?.pageId === "full-2");

    expect((global.fetch as Mock).mock.calls.length).toBe(callsAfterCap + 1);
    expect(result.current.pageHydrationErrors).toEqual({});
  });
});

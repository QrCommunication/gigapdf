import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { usePageThumbnails } from "../use-page-thumbnails";

const renderer = vi.hoisted(() => ({
  rendered: [] as number[],
  disposed: 0,
}));

vi.mock("@giga-pdf/canvas", () => ({
  PDFRenderer: class {
    async loadDocument() {}
    async renderPageToDataURL(pageNumber: number) {
      renderer.rendered.push(pageNumber);
      return `data:image/png;base64,page-${pageNumber}`;
    }
    dispose() {
      renderer.disposed += 1;
    }
  },
}));

beforeEach(() => {
  renderer.rendered = [];
  renderer.disposed = 0;
});

describe("usePageThumbnails", () => {
  it("renders only explicitly requested pages", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "scan.pdf");
    const { result } = renderHook(() => usePageThumbnails(file, 10, { pageNumbers: [2, 5] }));

    await waitFor(() => expect(renderer.rendered).toEqual([2, 5]));
    expect(result.current.get(2)).toContain("page-2");
    expect(result.current.get(5)).toContain("page-5");
    expect(result.current.has(1)).toBe(false);
  });

  it("bounds the retained thumbnail map", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "scan.pdf");
    const { result } = renderHook(() => usePageThumbnails(file, 100, { maxCached: 10 }));

    await waitFor(() => expect(renderer.rendered).toHaveLength(100));
    expect(result.current.size).toBe(10);
    expect(result.current.has(100)).toBe(true);
    expect(result.current.has(1)).toBe(false);
  });

  it("agrège les vignettes d'un batch en une seule mise à jour d'état", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "scan.pdf");
    const emissions: Array<Map<number, string>> = [];
    function Probe() {
      const thumbs = usePageThumbnails(file, 3, { pageNumbers: [1, 2, 3] });
      emissions.push(thumbs);
      return null;
    }
    render(<Probe />);

    await waitFor(() => expect(renderer.rendered).toEqual([1, 2, 3]));
    const nonEmpty = emissions.filter((m) => m.size > 0);
    // Avant le correctif : 1 setState PAR page → 3 émissions non vides.
    expect(nonEmpty).toHaveLength(1);
    const batch = nonEmpty[0];
    expect(batch).toBeDefined();
    expect([...batch!.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("ne recharge rien pour un nouveau File strictement identique en contenu", async () => {
    const fileA = new File([new Uint8Array([1, 2, 3, 4])], "a.pdf");
    const { result, rerender } = renderHook(
      ({ file }: { file: File }) => usePageThumbnails(file, 2, { pageNumbers: [1, 2] }),
      { initialProps: { file: fileA } },
    );
    await waitFor(() => expect(renderer.rendered).toEqual([1, 2]));
    const stableMap = result.current;
    renderer.rendered = [];

    // Nouveau File (nouvelle identité, comme après un bake) mais octets identiques.
    const sameBytes = new File([new Uint8Array([1, 2, 3, 4])], "a-bake.pdf");
    rerender({ file: sameBytes });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(renderer.rendered).toEqual([]);
    expect(result.current).toBe(stableMap);
    expect(result.current.get(1)).toContain("page-1");
  });

  it("recharge quand le contenu change, même à byteLength et pageCount identiques", async () => {
    const fileA = new File([new Uint8Array([1, 2, 3, 4])], "a.pdf");
    const { result, rerender } = renderHook(
      ({ file }: { file: File }) => usePageThumbnails(file, 2, { pageNumbers: [1, 2] }),
      { initialProps: { file: fileA } },
    );
    await waitFor(() => expect(renderer.rendered).toEqual([1, 2]));
    const previousMap = result.current;
    renderer.rendered = [];

    // Même taille (4 octets), même pageCount, contenu différent.
    const changed = new File([new Uint8Array([9, 8, 7, 6])], "a-bake.pdf");
    rerender({ file: changed });

    await waitFor(() => expect(renderer.rendered).toEqual([1, 2]));
    expect(result.current).not.toBe(previousMap);
    expect(result.current.get(2)).toContain("page-2");
  });

  it("ne re-rend pas les pages déjà en cache quand la cible s'élargit", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "scan.pdf");
    const { result, rerender } = renderHook(
      ({ pages }: { pages: number[] }) => usePageThumbnails(file, 5, { pageNumbers: pages }),
      { initialProps: { pages: [1, 2] } },
    );
    await waitFor(() => expect(renderer.rendered).toEqual([1, 2]));
    renderer.rendered = [];

    rerender({ pages: [2, 3] });

    await waitFor(() => expect(renderer.rendered).toEqual([3]));
    expect(result.current.get(2)).toContain("page-2");
    expect(result.current.get(3)).toContain("page-3");
  });
});

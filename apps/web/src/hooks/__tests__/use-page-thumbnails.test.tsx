import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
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
});

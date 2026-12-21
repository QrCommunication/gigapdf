import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetPdfDownloadProgressForTests,
  beginPdfDownload,
  clearPdfDownloadProgress,
  failPdfDownload,
  finishPdfDownload,
  getPdfDownloadProgress,
  readResponseWithProgress,
  reportPdfDownload,
  subscribePdfDownloadProgress,
} from "../pdf-download-progress";

afterEach(() => {
  __resetPdfDownloadProgressForTests();
});

/** Réponse simulée : un flux de `chunks` octets, `content-length` optionnel. */
function fakeResponse(
  chunks: number[][],
  contentLength: string | null = null,
): Parameters<typeof readResponseWithProgress>[1] {
  let index = 0;
  return {
    headers: { get: (name: string) => (name === "content-length" ? contentLength : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) return { done: true };
          const value = new Uint8Array(chunks[index]!);
          index += 1;
          return { done: false, value };
        },
      }),
    },
    arrayBuffer: async () => {
      const flat = chunks.flat();
      return new Uint8Array(flat).buffer;
    },
  };
}

describe("pdf download progress store", () => {
  it("publishes every state transition to subscribers", () => {
    const seen: Array<number | null> = [];
    const unsubscribe = subscribePdfDownloadProgress("doc-1", (progress) => {
      seen.push(progress ? progress.loaded : null);
    });

    beginPdfDownload("doc-1");
    reportPdfDownload("doc-1", 10, 100);
    finishPdfDownload("doc-1");
    failPdfDownload("doc-1", "boom");
    clearPdfDownloadProgress("doc-1");

    expect(seen).toEqual([0, 10, 10, 10, null]);
    expect(getPdfDownloadProgress("doc-1")).toBeNull();
    unsubscribe();
  });

  it("keeps the last loaded/total on finish and fail", () => {
    beginPdfDownload("doc-2");
    reportPdfDownload("doc-2", 42, 100);
    finishPdfDownload("doc-2");
    expect(getPdfDownloadProgress("doc-2")).toEqual({
      loaded: 42,
      total: 100,
      done: true,
      error: null,
    });
    failPdfDownload("doc-2", "network");
    expect(getPdfDownloadProgress("doc-2")).toEqual({
      loaded: 42,
      total: 100,
      done: false,
      error: "network",
    });
  });

  it("stops notifying after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribePdfDownloadProgress("doc-3", listener);
    beginPdfDownload("doc-3");
    unsubscribe();
    reportPdfDownload("doc-3", 5, 10);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("readResponseWithProgress", () => {
  it("streams chunks and reports the running byte count", async () => {
    const seen: number[] = [];
    const unsubscribe = subscribePdfDownloadProgress("doc-4", (progress) => {
      if (progress) seen.push(progress.loaded);
    });

    const buffer = await readResponseWithProgress(
      "doc-4",
      fakeResponse([[1, 2, 3], [4, 5], [6]], "6"),
    );
    unsubscribe();

    expect(new Uint8Array(buffer)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(seen).toEqual([3, 5, 6]);
    expect(getPdfDownloadProgress("doc-4")?.total).toBe(6);
  });

  it("falls back to arrayBuffer when the body is not streamable", async () => {
    const buffer = await readResponseWithProgress("doc-5", {
      headers: { get: () => null },
      body: null,
      arrayBuffer: async () => new Uint8Array([7, 8]).buffer,
    });
    expect(new Uint8Array(buffer)).toEqual(new Uint8Array([7, 8]));
    expect(getPdfDownloadProgress("doc-5")?.loaded).toBe(2);
    expect(getPdfDownloadProgress("doc-5")?.total).toBeNull();
  });

  it("survives a response without headers (mocked or exotic runtime)", async () => {
    // Régression : plusieurs tests mockent fetch avec { ok, arrayBuffer } —
    // sans `headers`, la lecture ne doit JAMAIS lever.
    const buffer = await readResponseWithProgress("doc-7", {
      arrayBuffer: async () => new Uint8Array([9]).buffer,
    } as unknown as Parameters<typeof readResponseWithProgress>[1]);
    expect(new Uint8Array(buffer)).toEqual(new Uint8Array([9]));
    expect(getPdfDownloadProgress("doc-7")?.total).toBeNull();
  });

  it("ignores an unusable content-length", async () => {
    await readResponseWithProgress("doc-6", fakeResponse([[1]], "not-a-number"));
    expect(getPdfDownloadProgress("doc-6")?.total).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { extractPageGeometry, parseDocument } from "@giga-pdf/pdf-engine";
import { POST } from "../parse-from-s3/route";

vi.mock("server-only", () => ({}));

vi.mock("@giga-pdf/pdf-engine", () => ({
  parseDocument: vi.fn(),
  extractPageGeometry: vi.fn(),
  flattenFormXObjects: vi.fn(),
  PDFParseError: class PDFParseError extends Error {},
  PDFCorruptedError: class PDFCorruptedError extends Error {},
  PDFEncryptedError: class PDFEncryptedError extends Error {},
  PDFInvalidPasswordError: class PDFInvalidPasswordError extends Error {},
}));

vi.mock("@/lib/server-logger", () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/pdf-block-groups", () => ({ attachPageBlockGroups: vi.fn() }));

const shellPage = (n: number) => ({
  pageId: `shell-${n}`,
  pageNumber: n,
  dimensions: { width: 612, height: 792, rotation: 0 },
  elements: [],
});

const fullPage = (n: number) => ({
  pageId: `full-${n}`,
  pageNumber: n,
  dimensions: { width: 612, height: 792, rotation: 0 },
  elements: [{ type: "text", content: `page ${n}` }],
});

function postBody(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/pdf/parse-from-s3", {
    method: "POST",
    headers: { Authorization: "Bearer token" },
    body: JSON.stringify(body),
  });
}

describe("parse-from-s3 backend URL construction", () => {
  beforeEach(() => {
    vi.mocked(parseDocument).mockResolvedValue({ pages: [] } as never);
  });

  it("keeps the document identifier inside its intended URL path segment", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const documentId = "../admin/users?probe=true";

    const response = await POST(
      new NextRequest("http://localhost/api/pdf/parse-from-s3", {
        method: "POST",
        headers: { Authorization: "Bearer token" },
        body: JSON.stringify({ documentId }),
      })
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      `http://localhost:8000/api/v1/documents/${encodeURIComponent(documentId)}/download`,
      expect.any(Object)
    );
  });
});

describe("parse-from-s3 lazy pages", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    );
    vi.mocked(parseDocument).mockImplementation(async (_bytes: unknown, options: unknown) => {
      const opts = options as { pages?: number[] } | undefined;
      if (opts?.pages) {
        return { pages: opts.pages.map(fullPage) } as never;
      }
      return { pages: [shellPage(1), shellPage(2), shellPage(3)] } as never;
    });
    vi.mocked(extractPageGeometry).mockResolvedValue({
      pageCount: 3,
      geometryByPage: new Map(
        [1, 2, 3].map((n) => [
          n,
          {
            width: 612,
            height: 792,
            rotation: 0 as const,
            mediaBox: { x: 0, y: 0, width: 612, height: 792 },
          },
        ])
      ),
    });
  });

  it("returns no pendingPages and parses once when pages is omitted", async () => {
    const response = await POST(postBody({ documentId: "doc-1" }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.pendingPages).toBeUndefined();
    expect(body.pages).toHaveLength(3);
    expect(vi.mocked(parseDocument)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(parseDocument).mock.calls[0]?.[1]).not.toHaveProperty("pages");
  });

  it("parses selected pages fully, shells the rest, and reports pendingPages", async () => {
    const response = await POST(postBody({ documentId: "doc-1", pages: [2] }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.pages).toHaveLength(3);

    const byNumber = Object.fromEntries(
      body.pages.map((p: { pageNumber: number }) => [p.pageNumber, p])
    );
    expect(byNumber[2].elements).toHaveLength(1);
    expect(byNumber[1].elements).toHaveLength(0);
    expect(byNumber[3].elements).toHaveLength(0);
    expect(byNumber[1].pageId).toEqual(expect.any(String));
    expect(byNumber[3].pageId).toEqual(expect.any(String));
    expect(byNumber[1].pageId).not.toBe(byNumber[3].pageId);
    expect(byNumber[1].mediaBox).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(byNumber[1].cropBox).toBeNull();
    expect(byNumber[1].preview).toEqual({ thumbnailUrl: null, fullUrl: null });
    expect(body.pendingPages).toEqual([1, 3]);

    const calls = vi.mocked(parseDocument).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatchObject({ pages: [2], extractText: true });
    expect(vi.mocked(extractPageGeometry)).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["empty array", []],
    ["zero", [0]],
    ["negative", [-1]],
    ["non-integer", [1.5]],
    ["non-number", ["2"]],
  ])("rejects invalid pages (%s) with 400", async (_label, pages) => {
    const response = await POST(postBody({ documentId: "doc-1", pages }));

    expect(response.status).toBe(400);
    expect(vi.mocked(parseDocument)).not.toHaveBeenCalled();
  });
});

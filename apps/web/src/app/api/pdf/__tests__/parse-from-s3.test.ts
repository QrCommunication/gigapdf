import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { parseDocument } from "@giga-pdf/pdf-engine";
import { POST } from "../parse-from-s3/route";

vi.mock("server-only", () => ({}));

vi.mock("@giga-pdf/pdf-engine", () => ({
  parseDocument: vi.fn(),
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

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderPage } from "@giga-pdf/pdf-engine";
import { isInternalServiceRequest, requireSession } from "@/lib/auth-helpers";
import { POST } from "../preview/route";

if (!("arrayBuffer" in File.prototype)) {
  Object.defineProperty(File.prototype, "arrayBuffer", {
    configurable: true,
    writable: true,
    value: function (this: File): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
  });
}

vi.mock("server-only", () => ({}));

vi.mock("@giga-pdf/pdf-engine", () => ({
  renderPage: vi.fn(),
  renderThumbnail: vi.fn(),
  renderAllThumbnails: vi.fn(),
  PDFCorruptedError: class PDFCorruptedError extends Error {},
  PDFPageOutOfRangeError: class PDFPageOutOfRangeError extends Error {},
}));

vi.mock("@/lib/auth-helpers", () => ({
  requireSession: vi.fn(),
  isInternalServiceRequest: vi.fn(),
}));

vi.mock("@/lib/server-logger", () => ({
  serverLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

describe("PDF preview caching", () => {
  beforeEach(() => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: true,
      context: { userId: "user-1", email: "user@example.com", role: "user" },
    });
    vi.mocked(isInternalServiceRequest).mockReturnValue(false);
    vi.mocked(renderPage).mockResolvedValue(Buffer.from("private-image"));
  });

  it("never allows shared caches to store an authenticated document preview", async () => {
    const form = new FormData();
    form.set("file", new File(["%PDF-1.7"], "private.pdf", { type: "application/pdf" }));
    form.set("pageNumber", "1");

    const request = new Request("http://localhost/api/pdf/preview", {
      method: "POST",
      body: "dummy",
      headers: { "Content-Type": "text/plain" },
    });
    Object.defineProperty(request, "formData", { value: () => Promise.resolve(form) });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

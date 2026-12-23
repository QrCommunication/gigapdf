import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/auth-helpers", () => ({
  requireSession: vi.fn().mockResolvedValue({
    ok: true,
    context: { userId: "user-1", email: "user@example.com", role: "user" },
  }),
}));

vi.mock("@/lib/server-logger", () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "../convert/route";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/pdf/convert — font coverage diagnostics", () => {
  it("returns the uncovered code points written by the engine in the PDF metadata", async () => {
    const response = await POST(
      new Request("http://localhost/api/pdf/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "html", html: "<p>中文</p>" }),
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-GigaPDF-Uncovered-Glyphs")).toBe("U+4E2D U+6587");
  });

  it("omits the diagnostic when every character is covered", async () => {
    const response = await POST(
      new Request("http://localhost/api/pdf/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "html", html: "<p>Hello</p>" }),
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-GigaPDF-Uncovered-Glyphs")).toBeNull();
  });
});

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
import { closeDocument, openDocument } from "@giga-pdf/pdf-engine";

async function convertHtml(body: Record<string, unknown>): Promise<Response> {
  return POST(
    new Request("http://localhost/api/pdf/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "html", ...body }),
    })
  );
}

async function firstTextRun(response: Response) {
  expect(response.status).toBe(200);
  const document = await openDocument(Buffer.from(await response.arrayBuffer()));
  try {
    return document._doc.textElements(1)[0]!;
  } finally {
    closeDocument(document);
  }
}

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

  it("changes overflowing text geometry through fitToPage and fitMinScale", async () => {
    const html =
      '<div style="width:2400px;font-size:32px;white-space:nowrap">' +
      "OVERFLOW-MARKER-ABCDEFGHIJKLMNOPQRSTUVWXYZ-EXTRA-CONTENT-END</div>";

    const browser = await firstTextRun(await convertHtml({ html }));
    const fitted = await firstTextRun(await convertHtml({ html, fitToPage: true }));
    const complete = await firstTextRun(
      await convertHtml({ html, fitToPage: true, fitMinScale: 0.5 })
    );

    expect(browser.fontSize).toBeCloseTo(24, 3);
    expect(fitted.fontSize).toBeCloseTo(16.008, 3);
    expect(complete.fontSize).toBeCloseTo(12.192, 3);
    expect(fitted.x + fitted.width).toBeGreaterThan(595.28);
    expect(complete.x + complete.width).toBeLessThan(595.28);
  });
});

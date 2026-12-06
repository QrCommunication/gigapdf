import { beforeEach, describe, expect, it, vi } from "vitest";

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

const engine = vi.hoisted(() => ({
  setImageAlt: vi.fn(),
  toTagged: vi.fn(),
  close: vi.fn(),
  open: vi.fn(),
  loadDefault: vi.fn(),
}));

vi.mock("@qrcommunication/gigapdf-lib", () => ({
  GigaPdfEngine: { loadDefault: engine.loadDefault },
}));
vi.mock("@/lib/auth-helpers", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/server-logger", () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

import { POST } from "../image-alt/route";
import { requireSession } from "@/lib/auth-helpers";

const PDF = new Uint8Array(Array.from("%PDF-1.7\n%%EOF", (c) => c.charCodeAt(0)));
const authOk = {
  ok: true as const,
  context: { userId: "user-1", email: "user@example.com", role: "user" },
};

function request(alt = "Une description"): Request {
  const form = new FormData();
  form.set("file", new File([PDF], "document.pdf", { type: "application/pdf" }));
  form.set("page", "1");
  form.set("imageIndex", "4");
  form.set("alt", alt);
  const req = new Request("http://localhost/api/pdf/image-alt", { method: "POST" });
  Object.defineProperty(req, "formData", { value: () => Promise.resolve(form) });
  return req;
}

describe("POST /api/pdf/image-alt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue(authOk);
    engine.setImageAlt.mockReturnValue(true);
    engine.toTagged.mockReturnValue(PDF);
    engine.open.mockReturnValue({
      setImageAlt: engine.setImageAlt,
      toTagged: engine.toTagged,
      close: engine.close,
    });
    engine.loadDefault.mockResolvedValue({ open: engine.open });
  });

  it("sets the selected image alt and returns a tagged PDF", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(engine.setImageAlt).toHaveBeenCalledWith(1, 4, "Une description");
    expect(engine.toTagged).toHaveBeenCalledWith({ pdfUa: true });
    expect(engine.close).toHaveBeenCalledOnce();
  });

  it("rejects empty alt text before opening the engine", async () => {
    const response = await POST(request("   "));
    expect(response.status).toBe(400);
    expect(engine.open).not.toHaveBeenCalled();
  });

  it("returns 422 and closes the document when the image index is invalid", async () => {
    engine.setImageAlt.mockReturnValue(false);
    const response = await POST(request());
    expect(response.status).toBe(422);
    expect(engine.toTagged).not.toHaveBeenCalled();
    expect(engine.close).toHaveBeenCalledOnce();
  });

  it("requires authentication", async () => {
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      response: Response.json({ error: "Authentication required." }, { status: 401 }),
    });
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(engine.open).not.toHaveBeenCalled();
  });
});

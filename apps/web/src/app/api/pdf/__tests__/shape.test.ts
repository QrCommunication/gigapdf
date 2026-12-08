/**
 * Tests for POST /api/pdf/shape (draw a shape element onto a page).
 *
 * Strategy (mirrors compress.test.ts):
 *   - Mock @giga-pdf/pdf-engine so the WASM engine never loads under jsdom. The
 *     route contract — element forwarded to addShape, status, headers, and the
 *     WASM handle lifecycle (closeDocument on success AND on error) — is
 *     exercised without the real engine.
 *   - Mock @/lib/auth-helpers, @/lib/server-logger and 'server-only' to keep the
 *     route importable; the real validatePdfFile / sanitizeContentDisposition run.
 *   - Drive POST directly with a fake Request whose formData() resolves sync.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── jsdom polyfill: File.prototype.arrayBuffer / Blob.prototype.arrayBuffer ───
for (const proto of [File.prototype, Blob.prototype]) {
  if (!('arrayBuffer' in proto)) {
    Object.defineProperty(proto, 'arrayBuffer', {
      configurable: true,
      writable: true,
      value: function (this: Blob): Promise<ArrayBuffer> {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(this);
        });
      },
    });
  }
}

// ── Mocks (declared before route imports) ─────────────────────────────────────

vi.mock('@giga-pdf/pdf-engine', () => {
  const PDFCorruptedError = class PDFCorruptedError extends Error {
    constructor(message = 'corrupted') {
      super(message);
      this.name = 'PDFCorruptedError';
    }
  };
  const PDFEncryptedError = class PDFEncryptedError extends Error {
    constructor(message = 'encrypted') {
      super(message);
      this.name = 'PDFEncryptedError';
    }
  };
  const PDFPageOutOfRangeError = class PDFPageOutOfRangeError extends Error {
    constructor(message = 'page out of range') {
      super(message);
      this.name = 'PDFPageOutOfRangeError';
    }
  };

  return {
    openDocument: vi.fn(),
    closeDocument: vi.fn(),
    saveDocument: vi.fn(),
    addShape: vi.fn(),
    PDFCorruptedError,
    PDFEncryptedError,
    PDFPageOutOfRangeError,
  };
});

vi.mock('@/lib/auth-helpers', () => ({
  requireSession: vi.fn(),
}));

vi.mock('@/lib/server-logger', () => ({
  serverLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('server-only', () => ({}));

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import { POST as shapePOST } from '../shape/route';
import {
  openDocument,
  closeDocument,
  saveDocument,
  addShape,
} from '@giga-pdf/pdf-engine';
import { requireSession } from '@/lib/auth-helpers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FAKE_PDF = new Uint8Array(
  Array.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n%%EOF', (c) => c.charCodeAt(0) & 0xff),
);

/** Open-document handle stub (the route never touches `_doc` directly). */
const handle = {
  id: 'h1',
  pageCount: 1,
  isDirty: false,
  wasEncrypted: false,
  _doc: {},
} as unknown as Awaited<ReturnType<typeof openDocument>>;

const RECTANGLE = {
  shapeType: 'rectangle',
  bounds: { x: 10, y: 10, width: 100, height: 50 },
  style: {
    fillColor: '#ff0000',
    strokeColor: '#000000',
    strokeWidth: 1,
    strokeDashArray: [],
    fillOpacity: 1,
  },
};

const mockAuthOk = {
  ok: true as const,
  context: { userId: 'user-123', email: 'test@example.com', role: 'user' },
};

const mockAuthFail = {
  ok: false as const,
  response: new Response(
    JSON.stringify({ success: false, error: 'Authentication required.' }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  ),
};

function makeFile(name: string, content: Uint8Array, type = 'application/pdf'): File {
  const plain = new Uint8Array(new ArrayBuffer(content.byteLength));
  plain.set(content);
  return new File([plain], name, { type });
}

function makeRequest(fields: { key: string; value: File | string }[]): Request {
  const fd = new FormData();
  for (const { key, value } of fields) fd.append(key, value);
  const req = new Request('http://localhost/api/pdf/shape', {
    method: 'POST',
    body: 'dummy',
    headers: { 'Content-Type': 'text/plain' },
  });
  Object.defineProperty(req, 'formData', { value: () => Promise.resolve(fd) });
  return req;
}

async function bodyStartsWithPdf(res: Response): Promise<boolean> {
  const buf = new Uint8Array(await res.arrayBuffer());
  return buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
}

const pdfFile = () => makeFile('doc.pdf', FAKE_PDF);

function baseFields(over: Partial<Record<string, string>> = {}) {
  return [
    { key: 'file', value: pdfFile() as File | string },
    { key: 'pageNumber', value: over.pageNumber ?? '1' },
    { key: 'element', value: over.element ?? JSON.stringify(RECTANGLE) },
  ];
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/pdf/shape', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue(mockAuthOk);
    vi.mocked(openDocument).mockResolvedValue(handle);
    vi.mocked(saveDocument).mockResolvedValue(Buffer.from(FAKE_PDF) as never);
  });

  it('returns 401 when the session is invalid', async () => {
    vi.mocked(requireSession).mockResolvedValue(mockAuthFail);
    const res = await shapePOST(makeRequest(baseFields()));
    expect(res.status).toBe(401);
  });

  it('draws the shape and returns the PDF binary', async () => {
    const res = await shapePOST(makeRequest(baseFields()));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(await bodyStartsWithPdf(res)).toBe(true);
    expect(vi.mocked(addShape)).toHaveBeenCalledWith(handle, 1, RECTANGLE);
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle);
  });

  it('rejects an unknown shapeType with 400 and never opens the document', async () => {
    const res = await shapePOST(
      makeRequest(baseFields({ element: JSON.stringify({ shapeType: 'sparkle' }) })),
    );
    expect(res.status).toBe(400);
    expect(vi.mocked(openDocument)).not.toHaveBeenCalled();
  });

  it('maps a page-out-of-range engine error to 400', async () => {
    const { PDFPageOutOfRangeError } = await import('@giga-pdf/pdf-engine');
    vi.mocked(addShape).mockImplementationOnce(() => {
      throw new (PDFPageOutOfRangeError as unknown as new (m: string) => Error)('out of range');
    });
    const res = await shapePOST(makeRequest(baseFields({ pageNumber: '99' })));
    expect(res.status).toBe(400);
  });

  it('maps an encrypted PDF to 422 password_required (nothing opened, nothing closed)', async () => {
    const { PDFEncryptedError } = await import('@giga-pdf/pdf-engine');
    vi.mocked(openDocument).mockRejectedValueOnce(new PDFEncryptedError('encrypted'));
    const res = await shapePOST(makeRequest(baseFields()));
    expect(res.status).toBe(422);
    const json = (await res.json()) as { success: boolean; code: string; error: string };
    expect(json.success).toBe(false);
    expect(json.code).toBe('password_required');
    expect(json.error).toMatch(/password/i);
    expect(json.error).not.toMatch(/PDFEncryptedError/);
    expect(vi.mocked(closeDocument)).not.toHaveBeenCalled();
  });

  // ── WASM handle lifecycle ─────────────────────────────────────────────────

  describe('WASM handle lifecycle', () => {
    it('closes the document after a successful draw', async () => {
      const res = await shapePOST(makeRequest(baseFields()));
      expect(res.status).toBe(200);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });

    it('closes the document even when addShape throws', async () => {
      vi.mocked(addShape).mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const res = await shapePOST(makeRequest(baseFields()));
      expect(res.status).toBe(500);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });

    it('closes the document even when saving fails', async () => {
      vi.mocked(saveDocument).mockRejectedValue(new Error('boom'));
      const res = await shapePOST(makeRequest(baseFields()));
      expect(res.status).toBe(500);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });
  });
});

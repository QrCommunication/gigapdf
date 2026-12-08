/**
 * Tests for POST /api/pdf/flatten (flatten form fields and/or annotations).
 *
 * Strategy (mirrors compress.test.ts):
 *   - Mock @giga-pdf/pdf-engine so the WASM engine never loads under jsdom. The
 *     route contract — which flatten pass runs for which `target`, status,
 *     headers, and the WASM handle lifecycle (closeDocument on success AND on
 *     error) — is exercised without the real engine.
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
  const PDFPageOutOfRangeError = class PDFPageOutOfRangeError extends Error {
    constructor(message = 'page out of range') {
      super(message);
      this.name = 'PDFPageOutOfRangeError';
    }
  };
  const PDFEncryptedError = class PDFEncryptedError extends Error {
    constructor(message = 'encrypted') {
      super(message);
      this.name = 'PDFEncryptedError';
    }
  };

  return {
    openDocument: vi.fn(),
    closeDocument: vi.fn(),
    saveDocument: vi.fn(),
    flattenForms: vi.fn(),
    flattenAnnotations: vi.fn(),
    PDFCorruptedError,
    PDFPageOutOfRangeError,
    PDFEncryptedError,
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

import { POST as flattenPOST } from '../flatten/route';
import {
  openDocument,
  closeDocument,
  saveDocument,
  flattenForms,
  flattenAnnotations,
  PDFCorruptedError,
} from '@giga-pdf/pdf-engine';
import { requireSession } from '@/lib/auth-helpers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FAKE_PDF = new Uint8Array(
  Array.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n%%EOF', (c) => c.charCodeAt(0) & 0xff),
);

/** Open-document handle stub (the route never touches `_doc` directly). */
const handle = {
  id: 'h1',
  pageCount: 2,
  isDirty: false,
  wasEncrypted: false,
  _doc: {},
} as unknown as Awaited<ReturnType<typeof openDocument>>;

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
  const req = new Request('http://localhost/api/pdf/flatten', {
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

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/pdf/flatten', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue(mockAuthOk);
    vi.mocked(openDocument).mockResolvedValue(handle);
    vi.mocked(saveDocument).mockResolvedValue(Buffer.from(FAKE_PDF) as never);
  });

  it('returns 401 when the session is invalid', async () => {
    vi.mocked(requireSession).mockResolvedValue(mockAuthFail);
    const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(401);
  });

  it('rejects an invalid target with 400 and never opens the document', async () => {
    const res = await flattenPOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'target', value: 'everything' },
      ]),
    );
    expect(res.status).toBe(400);
    expect(vi.mocked(openDocument)).not.toHaveBeenCalled();
  });

  it('default target flattens forms AND annotations, returns the PDF', async () => {
    const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(await bodyStartsWithPdf(res)).toBe(true);
    expect(vi.mocked(flattenForms)).toHaveBeenCalledWith(handle, null);
    expect(vi.mocked(flattenAnnotations)).toHaveBeenCalledWith(handle, null);
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle);
  });

  it('target=forms flattens only the forms', async () => {
    const res = await flattenPOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'target', value: 'forms' },
      ]),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(flattenForms)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(flattenAnnotations)).not.toHaveBeenCalled();
  });

  it('target=annotations flattens only the annotations, page-scoped', async () => {
    const res = await flattenPOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'target', value: 'annotations' },
        { key: 'pageNumber', value: '2' },
      ]),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(flattenAnnotations)).toHaveBeenCalledWith(handle, 2);
    expect(vi.mocked(flattenForms)).not.toHaveBeenCalled();
  });

  it('maps a corrupted PDF to 422', async () => {
    vi.mocked(openDocument).mockRejectedValueOnce(
      new (PDFCorruptedError as unknown as new () => Error)(),
    );
    const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(422);
  });

  it('maps an encrypted PDF to 422 password_required (nothing opened, nothing closed)', async () => {
    const { PDFEncryptedError } = await import('@giga-pdf/pdf-engine');
    vi.mocked(openDocument).mockRejectedValueOnce(new PDFEncryptedError('encrypted'));
    const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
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
    it('closes the document after a successful flatten', async () => {
      const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
      expect(res.status).toBe(200);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });

    it('closes the document even when a flatten pass throws', async () => {
      vi.mocked(flattenForms).mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
      expect(res.status).toBe(500);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });

    it('closes the document even when saving fails', async () => {
      vi.mocked(saveDocument).mockRejectedValue(new Error('boom'));
      const res = await flattenPOST(makeRequest([{ key: 'file', value: pdfFile() }]));
      expect(res.status).toBe(500);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });
  });
});

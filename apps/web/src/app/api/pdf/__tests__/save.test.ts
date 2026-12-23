/**
 * Tests for POST /api/pdf/save (re-save with the object-stream toggle).
 *
 * Strategy (mirrors compress.test.ts):
 *   - Mock @giga-pdf/pdf-engine so the WASM engine never loads under jsdom. The
 *     route contract — save options forwarded, status, headers, and the WASM
 *     handle lifecycle (closeDocument on success AND on error) — is exercised
 *     without the real engine.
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
  const PDFEncryptedError = class PDFEncryptedError extends Error {
    constructor(message = 'encrypted') {
      super(message);
      this.name = 'PDFEncryptedError';
    }
  };
  const PDFCorruptedError = class PDFCorruptedError extends Error {
    constructor(message = 'corrupted') {
      super(message);
      this.name = 'PDFCorruptedError';
    }
  };

  return {
    openDocument: vi.fn(),
    closeDocument: vi.fn(),
    saveDocument: vi.fn(),
    PDFEncryptedError,
    PDFCorruptedError,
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

import { POST as savePOST } from '../save/route';
import {
  openDocument,
  closeDocument,
  saveDocument,
  PDFEncryptedError,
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
  const req = new Request('http://localhost/api/pdf/save', {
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

describe('POST /api/pdf/save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue(mockAuthOk);
    vi.mocked(openDocument).mockResolvedValue(handle);
    vi.mocked(saveDocument).mockResolvedValue(Buffer.from(FAKE_PDF) as never);
  });

  it('returns 401 when the session is invalid', async () => {
    vi.mocked(requireSession).mockResolvedValue(mockAuthFail);
    const res = await savePOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(401);
  });

  it('saves with default options and returns the PDF binary', async () => {
    const res = await savePOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(await bodyStartsWithPdf(res)).toBe(true);
    // No `useObjectStreams` forwarded: the engine default (Flate + classic xref)
    // is what this route has always returned when the field is absent.
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle, {});
  });

  it('forwards an explicit useObjectStreams=true', async () => {
    const res = await savePOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'useObjectStreams', value: 'true' },
      ]),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle, {
      useObjectStreams: true,
    });
  });

  it('forwards an explicit useObjectStreams=false', async () => {
    const res = await savePOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'useObjectStreams', value: 'false' },
      ]),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle, {
      useObjectStreams: false,
    });
  });

  it('ignores the legacy garbage field instead of forwarding it', async () => {
    const res = await savePOST(
      makeRequest([
        { key: 'file', value: pdfFile() },
        { key: 'garbage', value: '4' },
      ]),
    );
    // Still a 200 with the PDF: the field never did anything, and the route
    // does not reject callers that still send it.
    expect(res.status).toBe(200);
    expect(await bodyStartsWithPdf(res)).toBe(true);
    expect(vi.mocked(saveDocument)).toHaveBeenCalledWith(handle, {});
  });

  it('maps an encrypted PDF to 422 (nothing was opened, nothing to close)', async () => {
    vi.mocked(openDocument).mockRejectedValueOnce(
      new (PDFEncryptedError as unknown as new () => Error)(),
    );
    const res = await savePOST(makeRequest([{ key: 'file', value: pdfFile() }]));
    expect(res.status).toBe(422);
    expect(vi.mocked(closeDocument)).not.toHaveBeenCalled();
  });

  // ── WASM handle lifecycle ─────────────────────────────────────────────────

  describe('WASM handle lifecycle', () => {
    it('closes the document after a successful save', async () => {
      const res = await savePOST(makeRequest([{ key: 'file', value: pdfFile() }]));
      expect(res.status).toBe(200);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });

    it('closes the document even when saving fails', async () => {
      vi.mocked(saveDocument).mockRejectedValue(new Error('boom'));
      const res = await savePOST(makeRequest([{ key: 'file', value: pdfFile() }]));
      expect(res.status).toBe(500);
      expect(vi.mocked(closeDocument)).toHaveBeenCalledWith(handle);
    });
  });
});

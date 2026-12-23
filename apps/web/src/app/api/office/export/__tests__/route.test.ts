/**
 * Tests for POST /api/office/export
 *
 * Strategy:
 *   - global.fetch is mocked to simulate the Python backend (document download)
 *   - @giga-pdf/pdf-engine is mocked to simulate the conversion engine
 *   - @/lib/auth-helpers is mocked to control authentication
 *   - server-only imports are hoisted before vi.mock() calls
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// ─── Mocks ────────────────────────────────────────────────────────────────────

// Stub 'server-only' so it doesn't throw in a jsdom / Node test environment
vi.mock('server-only', () => ({}));

// Auth helpers — default to authenticated; individual tests override as needed
vi.mock('@/lib/auth-helpers', () => ({
  requireSession: vi.fn().mockResolvedValue({
    ok: true,
    context: { userId: 'user-123', email: 'test@example.com', role: 'user' },
  }),
}));

// Server logger — silence output in tests
vi.mock('@/lib/server-logger', () => ({
  serverLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Content-Disposition helper — use real implementation (pure function, no I/O)
vi.mock('@/lib/content-disposition', async () => {
  const real = await vi.importActual<typeof import('@/lib/content-disposition')>(
    '@/lib/content-disposition',
  );
  return real;
});

// pdf-engine barrel — all pdf-engine exports used by the route
const mockConvertPdfToOffice = vi.fn();
const mockConvertPdfToOfficeWithLayout = vi.fn();
const mockConvertPdfToXlsx = vi.fn();
// Pre-conversion flatten step (openDocument → flatten* → saveDocument → close).
const mockOpenDocument = vi.fn();
const mockCloseDocument = vi.fn();
const mockSaveDocument = vi.fn();
const mockFlattenForms = vi.fn();
const mockFlattenAnnotations = vi.fn();

class OfficeConversionErrorMock extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'OfficeConversionError';
  }
}

// The route imports `PDFEngineError` (base engine error) and tests it via
// `err instanceof PDFEngineError` in the catch block. The mock must export it
// or `instanceof undefined` throws a TypeError before the 500 branch is reached.
class PDFEngineErrorMock extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'PDFEngineError';
  }
}

class PDFEncryptedErrorMock extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'PDFEncryptedError';
  }
}

vi.mock('@giga-pdf/pdf-engine', () => ({
  convertPdfToOffice: mockConvertPdfToOffice,
  convertPdfToOfficeWithLayout: mockConvertPdfToOfficeWithLayout,
  convertPdfToXlsx: mockConvertPdfToXlsx,
  openDocument: mockOpenDocument,
  closeDocument: mockCloseDocument,
  saveDocument: mockSaveDocument,
  flattenForms: mockFlattenForms,
  flattenAnnotations: mockFlattenAnnotations,
  // Text/ebook targets — only needed to prove the layout is ignored for them.
  exportPdfToMarkdown: vi.fn().mockResolvedValue('# md'),
  exportPdfToCsv: vi.fn().mockResolvedValue('a,b'),
  exportPdfToEpub: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  exportPdfToHtml: vi.fn().mockResolvedValue('<p>x</p>'),
  exportPdfToRtf: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  exportPdfToText: vi.fn().mockResolvedValue('text'),
  exportPdfToOds: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  OfficeConversionError: OfficeConversionErrorMock,
  PDFEngineError: PDFEngineErrorMock,
  PDFEncryptedError: PDFEncryptedErrorMock,
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Build a minimal Uint8Array mimicking an Office ZIP blob. */
function fakeOfficeBytes(): Uint8Array {
  // Office files start with PK\x03\x04 (ZIP magic)
  return new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
}

/** Build a minimal Uint8Array mimicking a PDF blob. */
function fakePdfBytes(): Uint8Array {
  return new TextEncoder().encode('%PDF-1.4 fake content');
}

/** Open-document handle stub returned by the mocked openDocument. */
const flattenHandle = { id: 'h1', pageCount: 1, _doc: {} };

function buildRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/office/export', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-jwt-token',
    },
    body: JSON.stringify(body),
  });
}

/** Mock global.fetch to return a successful Python response with PDF bytes. */
function mockPythonSuccess(pdfBytes: Uint8Array = fakePdfBytes()): void {
  global.fetch = vi.fn().mockResolvedValue(
    new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
    }),
  );
}

/** Mock global.fetch to return a 404 from Python. */
function mockPython404(): void {
  global.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
}

/** Mock global.fetch to simulate an AbortError (timeout). */
function mockPythonTimeout(): void {
  global.fetch = vi.fn().mockImplementation(() => {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return Promise.reject(err);
  });
}

// ─── Import route AFTER mocks are registered ─────────────────────────────────

// Dynamic import is required because vi.mock() is hoisted before static imports,
// but the route module itself reads the mocked modules at import time for some
// dependencies. We use a lazy import inside beforeEach to get a fresh handle.
let POST: (request: NextRequest) => Promise<Response>;

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('POST /api/office/export', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // Reset auth to authenticated by default before every test
    const { requireSession } = await import('@/lib/auth-helpers');
    vi.mocked(requireSession).mockResolvedValue({
      ok: true,
      context: { userId: 'user-123', email: 'test@example.com', role: 'user' },
    });
    // Default flatten step: opens, flattens and saves successfully.
    mockOpenDocument.mockResolvedValue(flattenHandle);
    // Default layout-aware conversion: the fixed export is available.
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });
    mockSaveDocument.mockResolvedValue(Buffer.from(fakePdfBytes()));
    // Re-import route to pick up fresh mocks
    const mod = await import('../route');
    POST = mod.POST;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Layout ────────────────────────────────────────────────────────────────

  it('asks for the fixed layout by default', async () => {
    mockPythonSuccess();
    const res = await POST(buildRequest({ documentId: 'doc-1', format: 'docx' }));

    expect(res.status).toBe(200);
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'docx',
      'fixed',
    );
    expect(res.headers.get('X-Office-Layout')).toBe('fixed');
  });

  it('passes an explicit flowing layout through', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'flow',
    });
    const res = await POST(buildRequest({ documentId: 'doc-1', format: 'docx', layout: 'flow' }));

    expect(res.status).toBe(200);
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'docx',
      'flow',
    );
    expect(res.headers.get('X-Office-Layout')).toBe('flow');
  });

  it('reports the layout the engine really applied (fixed asked, flowing served)', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'flow',
    });
    const res = await POST(buildRequest({ documentId: 'doc-1', format: 'pptx' }));

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Office-Layout')).toBe('flow');
  });

  it('rejects an unknown layout with 400', async () => {
    mockPythonSuccess();
    const res = await POST(buildRequest({ documentId: 'doc-1', format: 'docx', layout: 'magic' }));

    expect(res.status).toBe(400);
    expect(mockConvertPdfToOfficeWithLayout).not.toHaveBeenCalled();
  });

  it('ignores the layout for a non-Office target', async () => {
    mockPythonSuccess();
    const res = await POST(buildRequest({ documentId: 'doc-1', format: 'markdown', layout: 'flow' }));

    expect(res.status).toBe(200);
    expect(mockConvertPdfToOfficeWithLayout).not.toHaveBeenCalled();
    expect(res.headers.get('X-Office-Layout')).toBe('flow');
  });

  // ── Authentication ─────────────────────────────────────────────────────────

  it('returns 401 when session is missing', async () => {
    const { requireSession } = await import('@/lib/auth-helpers');
    vi.mocked(requireSession).mockResolvedValue({
      ok: false,
      response: new Response(
        JSON.stringify({ success: false, error: 'Authentication required.' }),
        { status: 401 },
      ),
    });

    const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(401);
  });

  // ── Body validation ────────────────────────────────────────────────────────

  it('returns 400 when body is missing documentId', async () => {
    mockPythonSuccess();
    const req = buildRequest({ format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('Invalid request body');
  });

  it('returns 400 when format is invalid', async () => {
    mockPythonSuccess();
    const req = buildRequest({ documentId: 'doc-1', format: 'pdf' });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
  });

  it('returns 400 when body is not valid JSON', async () => {
    const req = new NextRequest('http://localhost/api/office/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid json',
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('valid JSON');
  });

  // ── Python backend errors ──────────────────────────────────────────────────

  it('returns 404 when Python backend responds 404', async () => {
    mockPython404();

    const req = buildRequest({ documentId: 'missing-doc', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('missing-doc');
  });

  it('returns 504 when Python backend times out', async () => {
    mockPythonTimeout();

    const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(504);
    const json = await res.json();
    expect(json.error).toContain('timed out');
  });

  // ── Successful conversions ─────────────────────────────────────────────────

  it('returns 200 with docx Content-Type for format=docx', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

    const req = buildRequest({ documentId: 'abcdef12-rest', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(res.headers.get('Content-Disposition')).toContain('attachment');
    expect(res.headers.get('Content-Disposition')).toContain('.docx');
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'docx',
      'fixed',
    );
  });

  it('returns 200 with pptx Content-Type for format=pptx', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

    const req = buildRequest({ documentId: 'abcdef12-rest', format: 'pptx' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    expect(res.headers.get('Content-Disposition')).toContain('.pptx');
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'pptx',
      'fixed',
    );
  });

  it('returns 200 with xlsx Content-Type for format=xlsx', async () => {
    mockPythonSuccess();
    mockConvertPdfToXlsx.mockResolvedValue(fakeOfficeBytes());

    const req = buildRequest({ documentId: 'abcdef12-rest', format: 'xlsx' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(res.headers.get('Content-Disposition')).toContain('.xlsx');
    expect(mockConvertPdfToXlsx).toHaveBeenCalledWith(expect.any(Uint8Array));
  });

  it('returns 200 with odt Content-Type for format=odt', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

    const req = buildRequest({ documentId: 'abcdef12-rest', format: 'odt' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.oasis.opendocument.text');
    expect(res.headers.get('Content-Disposition')).toContain('.odt');
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'odt',
      'fixed',
    );
  });

  it('returns 200 with odp Content-Type for format=odp', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

    const req = buildRequest({ documentId: 'abcdef12-rest', format: 'odp' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe(
      'application/vnd.oasis.opendocument.presentation',
    );
    expect(res.headers.get('Content-Disposition')).toContain('.odp');
    expect(mockConvertPdfToOfficeWithLayout).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'odp',
      'fixed',
    );
  });

  it('uses first 8 chars of documentId in the filename', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

    const req = buildRequest({ documentId: '1234567890abcdef', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const disposition = res.headers.get('Content-Disposition') ?? '';
    expect(disposition).toContain('12345678'); // first 8 chars
    expect(disposition).not.toContain('1234567890'); // not all 16 chars
  });

  // ── Conversion errors ──────────────────────────────────────────────────────

  it('returns 422 when OfficeConversionError is thrown', async () => {
    mockPythonSuccess();
    mockConvertPdfToOfficeWithLayout.mockRejectedValue(
      new OfficeConversionErrorMock('conversion failed'),
    );

    const req = buildRequest({ documentId: 'doc-1', format: 'pptx' });
    const res = await POST(req);

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error).toContain('PPTX');
  });

  it('returns 500 on unexpected convertPdfToXlsx error', async () => {
    mockPythonSuccess();
    mockConvertPdfToXlsx.mockRejectedValue(new Error('Out of memory during xlsx generation'));

    const req = buildRequest({ documentId: 'doc-1', format: 'xlsx' });
    const res = await POST(req);

    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.error).toContain('unexpected error');
  });

  it('returns 422 password_required when the PDF is encrypted (flatten openDocument throws)', async () => {
    mockPythonSuccess();
    mockOpenDocument.mockRejectedValueOnce(new PDFEncryptedErrorMock('encrypted'));

    const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
    const res = await POST(req);

    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.code).toBe('password_required');
    expect(json.error).toMatch(/password/i);
    expect(json.error).not.toMatch(/PDFEncryptedError/);
    // Nothing was opened, so nothing must be closed — and no degraded export
    // is attempted on the raw encrypted bytes.
    expect(mockCloseDocument).not.toHaveBeenCalled();
    expect(mockConvertPdfToOfficeWithLayout).not.toHaveBeenCalled();
  });

  // ── WASM handle lifecycle (pre-conversion flatten step) ────────────────────

  describe('WASM handle lifecycle', () => {
    it('closes the flattened document after a successful export', async () => {
      mockPythonSuccess();
      mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

      const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
      const res = await POST(req);

      expect(res.status).toBe(200);
      expect(mockFlattenForms).toHaveBeenCalledWith(flattenHandle);
      expect(mockFlattenAnnotations).toHaveBeenCalledWith(flattenHandle);
      expect(mockSaveDocument).toHaveBeenCalledWith(flattenHandle);
      expect(mockCloseDocument).toHaveBeenCalledWith(flattenHandle);
    });

    it('closes the flattened document even when the flatten pass throws', async () => {
      // The flatten step is non-fatal (degraded export on the raw bytes), but
      // the WASM handle must still be freed.
      mockPythonSuccess();
      mockFlattenForms.mockImplementation(() => {
        throw new Error('boom');
      });
      mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

      const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
      const res = await POST(req);

      expect(res.status).toBe(200); // degraded export still succeeds
      expect(mockCloseDocument).toHaveBeenCalledWith(flattenHandle);
    });

    it('closes the flattened document even when saving it fails', async () => {
      mockPythonSuccess();
      mockSaveDocument.mockRejectedValue(new Error('boom'));
      mockConvertPdfToOfficeWithLayout.mockResolvedValue({
      bytes: fakeOfficeBytes(),
      layout: 'fixed',
    });

      const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
      const res = await POST(req);

      expect(res.status).toBe(200); // degraded export still succeeds
      expect(mockCloseDocument).toHaveBeenCalledWith(flattenHandle);
    });

    it('closes the flattened document even when the conversion then fails', async () => {
      mockPythonSuccess();
      mockConvertPdfToOfficeWithLayout.mockRejectedValue(
        new OfficeConversionErrorMock('conversion failed'),
      );

      const req = buildRequest({ documentId: 'doc-1', format: 'docx' });
      const res = await POST(req);

      expect(res.status).toBe(422);
      expect(mockCloseDocument).toHaveBeenCalledWith(flattenHandle);
    });

    it('never opens (nor closes) a document when the backend 404s', async () => {
      mockPython404();

      const req = buildRequest({ documentId: 'missing-doc', format: 'docx' });
      const res = await POST(req);

      expect(res.status).toBe(404);
      expect(mockOpenDocument).not.toHaveBeenCalled();
      expect(mockCloseDocument).not.toHaveBeenCalled();
    });
  });
});

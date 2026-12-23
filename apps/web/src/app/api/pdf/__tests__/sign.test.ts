/**
 * Tests for POST /api/pdf/sign — focused on the re-signature guard.
 *
 * Signing a document that already carries a signature re-serialises it, which
 * moves every byte the first signature's /ByteRange pointed at. The engine
 * cannot preserve the earlier signature, so the route must refuse instead of
 * returning a file whose first signature is silently broken.
 *
 * Strategy mirrors compress.test.ts: mock @giga-pdf/pdf-engine so the WASM
 * engine never loads under jsdom, mock auth/logger/'server-only' to keep the
 * route importable, and drive POST with a fake Request.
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
  class PdfSignInvalidCertificateError extends Error {
    constructor(message = 'bad cert') {
      super(message);
      this.name = 'PdfSignInvalidCertificateError';
    }
  }
  class PdfSignTimestampError extends Error {
    constructor(message = 'tsa') {
      super(message);
      this.name = 'PdfSignTimestampError';
    }
  }
  class PdfSignLtvError extends Error {
    constructor(message = 'ltv') {
      super(message);
      this.name = 'PdfSignLtvError';
    }
  }
  class PDFCorruptedError extends Error {
    constructor(message = 'corrupted') {
      super(message);
      this.name = 'PDFCorruptedError';
    }
  }

  return {
    signPdf: vi.fn(),
    signPdfTimestamped: vi.fn(),
    signPdfLtv: vi.fn(),
    certifyPdf: vi.fn(),
    verifyPdfSignatures: vi.fn(),
    PdfSignInvalidCertificateError,
    PdfSignTimestampError,
    PdfSignLtvError,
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

import { POST as signPOST } from '../sign/route';
import {
  signPdf,
  signPdfTimestamped,
  signPdfLtv,
  verifyPdfSignatures,
  certifyPdf,
} from '@giga-pdf/pdf-engine';
import { requireSession } from '@/lib/auth-helpers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FAKE_PDF = new Uint8Array(
  Array.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n%%EOF', (c) => c.charCodeAt(0) & 0xff),
);
const SIGNED_PDF = new Uint8Array([
  ...FAKE_PDF,
  ...Array.from('\n% signed', (c) => c.charCodeAt(0) & 0xff),
]);
const FAKE_P12 = new Uint8Array([0x30, 0x82, 0x01, 0x02]);

const mockAuthOk = {
  ok: true as const,
  context: { userId: 'user-123', email: 'test@example.com', role: 'user' },
};

function makeFile(name: string, content: Uint8Array, type = 'application/pdf'): File {
  const plain = new Uint8Array(new ArrayBuffer(content.byteLength));
  plain.set(content);
  return new File([plain], name, { type });
}

function makeRequest(fields: { key: string; value: File | string }[]): Request {
  const fd = new FormData();
  for (const { key, value } of fields) fd.append(key, value);
  const req = new Request('http://localhost/api/pdf/sign', {
    method: 'POST',
    body: 'dummy',
    headers: { 'Content-Type': 'text/plain' },
  });
  Object.defineProperty(req, 'formData', { value: () => Promise.resolve(fd) });
  return req;
}

const signFields = () => [
  { key: 'file', value: makeFile('doc.pdf', FAKE_PDF) },
  { key: 'p12', value: makeFile('id.p12', FAKE_P12, 'application/x-pkcs12') },
];

/** One existing signature on the uploaded document. */
const existingSignature = {
  signatures: [
    {
      fieldName: 'Signature1',
      signerName: 'Alice',
      reason: 'approval',
      location: '',
      contactInfo: '',
      date: 'D:20260614120000Z',
      subFilter: 'adbe.pkcs7.detached',
      byteRange: [0, 100, 200, 300],
    },
  ],
  reports: [
    {
      fieldName: 'Signature1',
      byteRangeOk: true,
      digestOk: true,
      signatureOk: true,
      coversWholeDocument: true,
      signerCommonName: 'Alice',
      certCount: 1,
      algorithm: 'RSA+SHA-256',
    },
  ],
};

const noSignature = { signatures: [], reports: [] };

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/pdf/sign — re-signature guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue(mockAuthOk);
    vi.mocked(verifyPdfSignatures).mockResolvedValue(noSignature as never);
    vi.mocked(signPdf).mockResolvedValue({ bytes: SIGNED_PDF } as never);
    vi.mocked(signPdfTimestamped).mockResolvedValue({ bytes: SIGNED_PDF } as never);
    vi.mocked(signPdfLtv).mockResolvedValue({ bytes: SIGNED_PDF } as never);
    vi.mocked(certifyPdf).mockResolvedValue({ bytes: SIGNED_PDF } as never);
  });

  it('signs a document that carries no signature', async () => {
    const res = await signPOST(makeRequest(signFields()));

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(vi.mocked(signPdf)).toHaveBeenCalledTimes(1);
  });

  it('refuses to sign over an existing signature', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(makeRequest(signFields()));

    expect(res.status).toBe(409);
    const body = (await res.json()) as { success: boolean; code: string; error: string };
    expect(body.success).toBe(false);
    expect(body.code).toBe('ALREADY_SIGNED');
    expect(body.error).toMatch(/signature/i);
    // Nothing must be signed: the engine call would re-serialise the document
    // and silently break the signature already on it.
    expect(vi.mocked(signPdf)).not.toHaveBeenCalled();
  });

  it('refuses the timestamped variant too', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(
      makeRequest([...signFields(), { key: 'timestamp', value: 'true' }]),
    );

    expect(res.status).toBe(409);
    expect(vi.mocked(signPdfTimestamped)).not.toHaveBeenCalled();
  });

  it('refuses the LTV variant too', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(makeRequest([...signFields(), { key: 'ltv', value: 'true' }]));

    expect(res.status).toBe(409);
    expect(vi.mocked(signPdfLtv)).not.toHaveBeenCalled();
  });

  it('refuses certify over an existing signature', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(
      makeRequest([
        { key: 'file', value: makeFile('doc.pdf', FAKE_PDF) },
        { key: 'action', value: 'certify' },
        { key: 'docmdpLevel', value: '2' },
      ]),
    );

    expect(res.status).toBe(409);
    expect(vi.mocked(certifyPdf)).not.toHaveBeenCalled();
  });

  it('names the existing signer in the refusal', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(makeRequest(signFields()));
    const body = (await res.json()) as { error: string };

    expect(body.error).toContain('Alice');
  });

  it('does not block action=verify on an already-signed document', async () => {
    vi.mocked(verifyPdfSignatures).mockResolvedValue(existingSignature as never);

    const res = await signPOST(
      makeRequest([
        { key: 'file', value: makeFile('doc.pdf', FAKE_PDF) },
        { key: 'action', value: 'verify' },
      ]),
    );

    expect(res.status).toBe(200);
    expect(vi.mocked(signPdf)).not.toHaveBeenCalled();
  });

  it('falls back to signing when the signature probe fails', async () => {
    // A document the engine cannot re-parse for the probe must not become
    // un-signable; the signing call reports the real error.
    vi.mocked(verifyPdfSignatures).mockRejectedValue(new Error('probe failed'));

    const res = await signPOST(makeRequest(signFields()));

    expect(res.status).toBe(200);
    expect(vi.mocked(signPdf)).toHaveBeenCalledTimes(1);
  });
});

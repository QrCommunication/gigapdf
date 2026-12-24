/**
 * POST /api/pdf/sign — signing over an existing signature.
 *
 * Unlike sign.test.ts, this file does NOT mock @giga-pdf/pdf-engine: the point
 * is to prove, against the real WASM engine, that signing an already-signed
 * document returns a file where BOTH signatures verify. The engine appends the
 * second signature as an incremental update (ISO 32000-1 §7.5.6), so the bytes
 * the first signature's /ByteRange covers do not move.
 *
 * The B-T case additionally exercises two real RFC 3161 timestamp round trips
 * through the route, then verifies both revisions offline.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ── jsdom polyfill: File.prototype.arrayBuffer / Blob.prototype.arrayBuffer ───
for (const proto of [File.prototype, Blob.prototype]) {
  if (!('arrayBuffer' in proto)) {
    Object.defineProperty(proto, 'arrayBuffer', {
      configurable: true,
      writable: true,
      value: function (this: Blob): Promise<ArrayBuffer> {
        return new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res(reader.result as ArrayBuffer);
          reader.onerror = () => rej(reader.error);
          reader.readAsArrayBuffer(this);
        });
      },
    });
  }
}

// ── Mocks: auth / logger / server-only only — the ENGINE IS REAL ──────────────

vi.mock('@/lib/auth-helpers', () => ({
  requireSession: vi.fn(),
}));

vi.mock('@/lib/server-logger', () => ({
  serverLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('server-only', () => ({}));

import { POST as signPOST } from '../sign/route';
import { verifyPdfSignatures } from '@giga-pdf/pdf-engine';
import { requireSession } from '@/lib/auth-helpers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FIXTURES = resolve(process.cwd(), '../../packages/pdf-engine/__tests__/fixtures');
const PASSPHRASE = 'gigapdf';

let p12: Uint8Array;
let basePdf: Uint8Array;

beforeAll(() => {
  p12 = new Uint8Array(readFileSync(resolve(FIXTURES, 'signer.p12')));
  basePdf = new Uint8Array(readFileSync(resolve(FIXTURES, 'simple.pdf')));
  vi.mocked(requireSession).mockResolvedValue({
    ok: true as const,
    context: { userId: 'user-123', email: 'test@example.com', role: 'user' },
  } as never);
});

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

/** Sign `pdf` through the route and return the resulting bytes. */
async function signThroughRoute(
  pdf: Uint8Array,
  reason: string,
  timestamp = false,
): Promise<Uint8Array> {
  const res = await signPOST(
    makeRequest([
      { key: 'file', value: makeFile('doc.pdf', pdf) },
      { key: 'p12', value: makeFile('id.p12', p12, 'application/x-pkcs12') },
      { key: 'passphrase', value: PASSPHRASE },
      { key: 'reason', value: reason },
      { key: 'signerName', value: 'Route Tester' },
      ...(timestamp ? [{ key: 'timestamp', value: 'true' }] : []),
    ]),
  );
  expect(res.status).toBe(200);
  expect(res.headers.get('Content-Type')).toBe('application/pdf');
  return new Uint8Array(await res.arrayBuffer());
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('POST /api/pdf/sign — signing over an existing signature', () => {
  it('signs an already-signed document and keeps both signatures valid', async () => {
    const once = await signThroughRoute(basePdf, 'first');
    const { reports: first } = await verifyPdfSignatures(once);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      byteRangeOk: true,
      digestOk: true,
      signatureOk: true,
      coversWholeDocument: true,
    });

    const twice = await signThroughRoute(once, 'second');

    // The route must not refuse any more. The first signature covers its original
    // revision, while the incrementally appended second one covers the whole file.
    const { signatures, reports } = await verifyPdfSignatures(twice);
    expect(signatures).toHaveLength(2);
    expect(reports).toHaveLength(2);
    for (const r of reports) {
      expect(
        r.byteRangeOk && r.digestOk && r.signatureOk,
        `every signature must verify — ${JSON.stringify(r)}`,
      ).toBe(true);
    }
    expect(reports.map((r) => r.coversWholeDocument)).toEqual([false, true]);
  });

  it('leaves the first signature byte range untouched', async () => {
    const once = await signThroughRoute(basePdf, 'first');
    const rangeBefore = (await verifyPdfSignatures(once)).signatures[0]!.byteRange;

    const twice = await signThroughRoute(once, 'second');
    const rangeAfter = (await verifyPdfSignatures(twice)).signatures[0]!.byteRange;

    expect(rangeAfter).toEqual(rangeBefore);
  });

  it('appends rather than re-serialising', async () => {
    const once = await signThroughRoute(basePdf, 'first');
    const twice = await signThroughRoute(once, 'second');

    expect(twice.byteLength).toBeGreaterThan(once.byteLength);
    expect(Array.from(twice.subarray(0, once.byteLength))).toEqual(Array.from(once));
  });

  it('gives the two signature fields distinct names', async () => {
    const once = await signThroughRoute(basePdf, 'first');
    const twice = await signThroughRoute(once, 'second');

    const names = (await verifyPdfSignatures(twice)).signatures.map((s) => s.fieldName);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  it('keeps both PAdES-B-T signatures valid after timestamped re-signing', async () => {
    const once = await signThroughRoute(basePdf, 'first B-T', true);
    const twice = await signThroughRoute(once, 'second B-T', true);

    expect(Array.from(twice.subarray(0, once.byteLength))).toEqual(Array.from(once));

    const { signatures, reports } = await verifyPdfSignatures(twice);
    expect(signatures).toHaveLength(2);
    expect(new Set(signatures.map((s) => s.fieldName)).size).toBe(2);
    expect(reports).toHaveLength(2);
    for (const report of reports) {
      expect(report).toMatchObject({
        byteRangeOk: true,
        digestOk: true,
        signatureOk: true,
      });
    }
    expect(reports.map((report) => report.coversWholeDocument)).toEqual([false, true]);
  }, 60_000);
});

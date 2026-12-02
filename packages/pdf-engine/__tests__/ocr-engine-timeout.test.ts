import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOcrWords } from '../src/ocr-engine';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OCR service client timeouts', () => {
  it('bounds recognition requests with an abort signal', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await getOcrWords(new Uint8Array([1, 2, 3]));

    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });
});

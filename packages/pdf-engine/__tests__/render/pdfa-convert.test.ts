import { describe, expect, it, vi } from 'vitest';
import { getEngine } from '../../src/wasm';
import { convertToPdfA } from '../../src/render/pdfa-convert';

vi.mock('../../src/wasm', () => ({ getEngine: vi.fn() }));
vi.mock('../../src/utils/logger', () => ({
  engineLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('convertToPdfA', () => {
  it('forwards the selected level, including tagged PDF/A-2a, to the SDK', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const doc = {
      toPdfA: vi.fn().mockReturnValue(bytes),
      close: vi.fn(),
    };
    vi.mocked(getEngine).mockResolvedValue({ open: vi.fn().mockReturnValue(doc) } as never);

    const result = await convertToPdfA(new Uint8Array([1]), 'pdfa-2a');

    expect(doc.toPdfA).toHaveBeenCalledWith('pdfa-2a');
    expect(result.variant).toBe('pdfa-2a');
    expect(result.bytes).toBe(bytes);
    expect(doc.close).toHaveBeenCalledOnce();
  });
});

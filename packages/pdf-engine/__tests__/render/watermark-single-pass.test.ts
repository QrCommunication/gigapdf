/**
 * `addWatermark()` / `addImageWatermark()` must serialise the stamped document
 * exactly once, and must not swallow a serializer failure.
 *
 * Both flows used to call `doc.save()` and hand the bytes to `optimizeAndSave()`,
 * which re-opened them and called `saveCompressed()`: two serializations and one
 * extra parse for the same output. `optimizeAndSave()` also caught every engine
 * error and returned the input bytes, so a failed compression was invisible to
 * the caller — the result was silently the plain, uncompressed `save()` output.
 *
 * The engine is stubbed here so the call sequence is observable; the byte-level
 * equivalence of the two pipelines is proven in `watermark-save-equivalence.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const stub = vi.hoisted(() => {
  const state = {
    opens: 0,
    saves: 0,
    saveCompressed: 0,
    closes: 0,
    failSaveCompressed: false,
  };
  const doc = {
    pageCount: () => 1,
    pageInfo: () => ({ width: 612, height: 792, rotation: 0 }),
    addWatermark: () => true,
    addImageWatermark: () => true,
    save: () => {
      state.saves += 1;
      return new Uint8Array([1, 2, 3]);
    },
    saveCompressed: () => {
      state.saveCompressed += 1;
      if (state.failSaveCompressed) throw new Error('boom: saveCompressed failed');
      return new Uint8Array([4, 5, 6]);
    },
    close: () => {
      state.closes += 1;
    },
  };
  const engine = {
    open: () => {
      state.opens += 1;
      return doc;
    },
    helveticaWidth: () => 120,
  };
  return { state, engine };
});

vi.mock('../../src/wasm', () => ({ getEngine: async () => stub.engine }));

import { addWatermark } from '../../src/render/watermark';
import { addImageWatermark } from '../../src/render/image-watermark';

// The stub never parses these; they only have to be non-empty.
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

beforeEach(() => {
  Object.assign(stub.state, {
    opens: 0,
    saves: 0,
    saveCompressed: 0,
    closes: 0,
    failSaveCompressed: false,
  });
});

describe('addWatermark — single serialization pass', () => {
  it('serialises the stamped document once, with saveCompressed()', async () => {
    const result = await addWatermark(PDF, { text: 'CONFIDENTIEL' });

    expect(stub.state.opens).toBe(1);
    expect(stub.state.saves).toBe(0);
    expect(stub.state.saveCompressed).toBe(1);
    expect(stub.state.closes).toBe(1);
    expect(result.bytes).toEqual(new Uint8Array([4, 5, 6]));
    expect(result.outputBytes).toBe(3);
  });

  it('propagates a serializer failure instead of returning uncompressed bytes', async () => {
    stub.state.failSaveCompressed = true;

    await expect(addWatermark(PDF, { text: 'CONFIDENTIEL' })).rejects.toThrow(/boom/);
    // The document is still released on the failure path.
    expect(stub.state.closes).toBe(1);
  });
});

describe('addImageWatermark — single serialization pass', () => {
  it('serialises the stamped document once, with saveCompressed()', async () => {
    const result = await addImageWatermark(PDF, PNG);

    expect(stub.state.opens).toBe(1);
    expect(stub.state.saves).toBe(0);
    expect(stub.state.saveCompressed).toBe(1);
    expect(stub.state.closes).toBe(1);
    expect(result.bytes).toEqual(new Uint8Array([4, 5, 6]));
    expect(result.outputBytes).toBe(3);
  });

  it('propagates a serializer failure instead of returning uncompressed bytes', async () => {
    stub.state.failSaveCompressed = true;

    await expect(addImageWatermark(PDF, PNG)).rejects.toThrow(/boom/);
    expect(stub.state.closes).toBe(1);
  });
});

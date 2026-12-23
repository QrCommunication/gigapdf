/**
 * The watermark flows used to serialise twice: `doc.save()` (plain), then
 * `optimizeAndSave()` re-opened those bytes and called `saveCompressed()`.
 *
 * This suite proves on real engine bytes that the single-pass replacement is
 * output-preserving: `saveCompressed()` on a stamped document is byte-identical
 * to `save()` → re-open → `saveCompressed()`. It is the justification for
 * dropping the round-trip in `addWatermark()` / `addImageWatermark()`.
 */

import { describe, it, expect } from 'vitest';
import { getEngine } from '../../src/wasm';
import { loadFixture, SIMPLE_PDF } from '../helpers';

/** The old pipeline: plain save, re-open, compressed save. */
function legacyRoundTrip(giga: Awaited<ReturnType<typeof getEngine>>, plain: Uint8Array): Buffer {
  const reopened = giga.open(plain);
  try {
    return Buffer.from(reopened.saveCompressed());
  } finally {
    reopened.close();
  }
}

describe('watermark serialization — single pass equals the old round-trip', () => {
  it('text watermark', async () => {
    const giga = await getEngine();
    const doc = giga.open(loadFixture(SIMPLE_PDF));

    let direct: Buffer;
    let legacy: Buffer;
    try {
      expect(doc.addWatermark(1, 120, 200, 48, 'CONFIDENTIEL', 0x808080, 0.25, 45)).toBe(true);
      direct = Buffer.from(doc.saveCompressed());
      legacy = legacyRoundTrip(giga, doc.save());
    } finally {
      doc.close();
    }

    expect(direct.equals(legacy)).toBe(true);
  });

  it('image watermark', async () => {
    const giga = await getEngine();
    const png = giga.rgbaToPng(
      new Uint8Array([
        255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 0, 0, 0, 255,
      ]),
      2,
      2,
    );
    const doc = giga.open(loadFixture(SIMPLE_PDF));

    let direct: Buffer;
    let legacy: Buffer;
    try {
      expect(doc.addImageWatermark(png, { anchor: 'center', opacity: 0.25 })).toBe(true);
      direct = Buffer.from(doc.saveCompressed());
      legacy = legacyRoundTrip(giga, doc.save());
    } finally {
      doc.close();
    }

    expect(direct.equals(legacy)).toBe(true);
  });
});

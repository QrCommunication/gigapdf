/**
 * `convertPdfToOfficeWithLayout` — the explicit layout choice.
 *
 * A PDF is a fixed-layout document, so the fixed export must keep the page
 * geometry. If the engine cannot provide that exporter, the call refuses the
 * request rather than silently returning a flowing document.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  convertPdfToOfficeWithLayout,
  OfficeConversionError,
} from '../../src/convert/office-headless';
import { getEngine } from '../../src/wasm';

const FIXTURES = join(__dirname, '..', 'fixtures');

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

/** ZIP magic — every OOXML/ODF package starts with it. */
function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

describe('convertPdfToOfficeWithLayout', () => {
  it('applies the fixed layout when the engine provides it, and says which it applied', async () => {
    const giga = await getEngine();
    const probe = giga.open(fixture('simple-text.pdf')) as unknown as {
      toDocxFixed?: () => Uint8Array;
      close: () => void;
    };
    const engineHasFixed = typeof probe.toDocxFixed === 'function';
    probe.close();

    if (!engineHasFixed) {
      // An engine without the fixed exporter must refuse, never serve a flowing
      // document when an exact layout was asked for.
      await expect(
        convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), 'docx', 'fixed'),
      ).rejects.toBeInstanceOf(OfficeConversionError);
      return;
    }

    const result = await convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), 'docx', 'fixed');
    expect(isZip(result.bytes)).toBe(true);
    expect(result.layout).toBe('fixed');
  });

  it('refuses an exact layout the engine cannot produce, instead of downgrading', async () => {
    const giga = await getEngine();
    const probe = giga.open(fixture('simple-text.pdf')) as unknown as {
      toOdpFixed?: () => Uint8Array;
      close: () => void;
    };
    const hasOdpFixed = typeof probe.toOdpFixed === 'function';
    probe.close();
    if (hasOdpFixed) return;

    await expect(
      convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), 'odp', 'fixed'),
    ).rejects.toBeInstanceOf(OfficeConversionError);
  });

  it('always applies the flowing layout when it is asked for', async () => {
    const result = await convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), 'docx', 'flow');

    expect(isZip(result.bytes)).toBe(true);
    expect(result.layout).toBe('flow');
  });

  it('refuses xlsx, which is not a document export', async () => {
    await expect(
      convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), 'xlsx', 'fixed'),
    ).rejects.toBeInstanceOf(OfficeConversionError);
  });

  it('reports a parse failure as a conversion error, not a crash', async () => {
    await expect(
      convertPdfToOfficeWithLayout(new Uint8Array([1, 2, 3, 4]), 'docx', 'fixed'),
    ).rejects.toBeInstanceOf(OfficeConversionError);
  });

  it.each(['docx', 'pptx', 'odt', 'odp'] as const)(
    'produces a real fixed-layout %s package with the installed SDK',
    async (target) => {
      const result = await convertPdfToOfficeWithLayout(
        fixture('simple-text.pdf'),
        target,
        'fixed',
      );
      expect(isZip(result.bytes), target).toBe(true);
      expect(result.bytes.length, target).toBeGreaterThan(0);
      expect(result.layout).toBe('fixed');
    },
  );

  it('produces a package for every document target', async () => {
    for (const target of ['docx', 'pptx', 'odt', 'odp'] as const) {
      const result = await convertPdfToOfficeWithLayout(fixture('simple-text.pdf'), target, 'flow');
      expect(isZip(result.bytes), target).toBe(true);
      expect(result.bytes.length, target).toBeGreaterThan(0);
    }
  });
});

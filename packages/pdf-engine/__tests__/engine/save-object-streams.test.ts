/**
 * `saveDocument()` — the `useObjectStreams` option must do what its name says.
 *
 * Contract exercised here:
 *   - `useObjectStreams: true`  → the output really packs non-stream objects
 *     into `/ObjStm` object streams, with a `/XRef` cross-reference stream
 *     (ISO 32000-1 §7.5.7 / §7.5.8).
 *   - `useObjectStreams: false` → plain `save()`.
 *   - option omitted            → `saveCompressed()` (Flate + classic xref),
 *     i.e. exactly what every caller that does not pass the option gets today.
 *
 * The equivalence suite proves the object-stream output is content-identical to
 * the default output: same page geometry, same text, same annotations, same
 * AcroForm fields, same rendered pixels.
 */

import { describe, it, expect } from 'vitest';
import {
  openDocument,
  saveDocument,
  closeDocument,
  setMetadata,
} from '../../src/engine/document-handle';
import { loadFixture } from '../helpers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fixtureBuffer(name: string): Buffer {
  return Buffer.from(loadFixture(name));
}

/** True when the file really packs objects into `/ObjStm` object streams. */
function hasObjectStreams(buf: Buffer): boolean {
  return buf.toString('latin1').includes('/ObjStm');
}

/** True when the cross-reference is a `/XRef` stream instead of a classic table. */
function hasXrefStream(buf: Buffer): boolean {
  return buf.toString('latin1').includes('/XRef');
}

// ---------------------------------------------------------------------------
// Fixtures covering text, annotations, AcroForm fields, images and fonts
// ---------------------------------------------------------------------------

const EQUIVALENCE_FIXTURES = [
  'simple.pdf',
  'multi-page.pdf',
  'with-forms.pdf',
  'with-annotations.pdf',
  'with-images.pdf',
  'embedded-fonts.pdf',
];

// ---------------------------------------------------------------------------
// The option tells the truth
// ---------------------------------------------------------------------------

describe('saveDocument — useObjectStreams', () => {
  it('writes real object streams when useObjectStreams is true', async () => {
    const handle = await openDocument(fixtureBuffer('simple.pdf'));

    const out = await saveDocument(handle, { useObjectStreams: true });
    closeDocument(handle);

    expect(hasObjectStreams(out)).toBe(true);
    expect(hasXrefStream(out)).toBe(true);
  });

  it('still produces a readable PDF when useObjectStreams is true', async () => {
    const handle = await openDocument(fixtureBuffer('multi-page.pdf'));
    const out = await saveDocument(handle, { useObjectStreams: true });
    closeDocument(handle);

    const reopened = await openDocument(out);
    try {
      expect(reopened.pageCount).toBe(5);
    } finally {
      closeDocument(reopened);
    }
  });

  it('clears the dirty flag when useObjectStreams is true', async () => {
    const handle = await openDocument(fixtureBuffer('simple.pdf'));
    setMetadata(handle, { title: 'Unsaved Change' });
    expect(handle.isDirty).toBe(true);

    await saveDocument(handle, { useObjectStreams: true });

    expect(handle.isDirty).toBe(false);
    closeDocument(handle);
  });
});

// ---------------------------------------------------------------------------
// Callers that do not pass the option are untouched
// ---------------------------------------------------------------------------

describe('saveDocument — unchanged paths', () => {
  it('default (option omitted) stays byte-identical to saveCompressed()', async () => {
    const viaOption = await openDocument(fixtureBuffer('simple.pdf'));
    const saved = await saveDocument(viaOption);
    closeDocument(viaOption);

    const direct = await openDocument(fixtureBuffer('simple.pdf'));
    const expected = Buffer.from(direct._doc.saveCompressed());
    closeDocument(direct);

    expect(hasObjectStreams(saved)).toBe(false);
    expect(saved.equals(expected)).toBe(true);
  });

  it('useObjectStreams: false stays byte-identical to save()', async () => {
    const viaOption = await openDocument(fixtureBuffer('simple.pdf'));
    const saved = await saveDocument(viaOption, { useObjectStreams: false });
    closeDocument(viaOption);

    const direct = await openDocument(fixtureBuffer('simple.pdf'));
    const expected = Buffer.from(direct._doc.save());
    closeDocument(direct);

    expect(hasObjectStreams(saved)).toBe(false);
    expect(saved.equals(expected)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Object streams preserve everything the default output preserves
// ---------------------------------------------------------------------------

describe('saveDocument — object streams are content-equivalent to the default', () => {
  for (const name of EQUIVALENCE_FIXTURES) {
    it(`${name}: same pages, text, annotations, form fields and rendered pixels`, async () => {
      const input = fixtureBuffer(name);

      const baselineHandle = await openDocument(input);
      const baseline = await saveDocument(baselineHandle);
      closeDocument(baselineHandle);

      const compactHandle = await openDocument(input);
      const compact = await saveDocument(compactHandle, { useObjectStreams: true });
      closeDocument(compactHandle);

      expect(hasObjectStreams(compact)).toBe(true);
      expect(hasObjectStreams(baseline)).toBe(false);

      const a = await openDocument(baseline);
      const b = await openDocument(compact);
      try {
        expect(b.pageCount).toBe(a.pageCount);
        expect(b._doc.toText()).toBe(a._doc.toText());
        expect(b._doc.fields()).toEqual(a._doc.fields());

        for (let page = 1; page <= a.pageCount; page++) {
          expect(b._doc.pageInfo(page)).toEqual(a._doc.pageInfo(page));
          expect(b._doc.annotations(page)).toEqual(a._doc.annotations(page));

          const renderedA = Buffer.from(a._doc.renderPage(page, 1));
          const renderedB = Buffer.from(b._doc.renderPage(page, 1));
          expect(renderedB.equals(renderedA)).toBe(true);
        }
      } finally {
        closeDocument(a);
        closeDocument(b);
      }
    });
  }
});

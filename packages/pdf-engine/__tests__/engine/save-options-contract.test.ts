/**
 * `saveDocument()` accepts exactly the options it implements.
 *
 * `garbage` and `updateMetadata` used to be declared on `SaveDocumentOptions`
 * and never read: a caller asking for `garbage: 4` got the very same bytes as
 * one asking for nothing, and could reasonably believe the file had been
 * compacted. The engine exposes no garbage-collection pass at all, so both
 * options are gone — and an option `saveDocument()` does not implement is now a
 * loud `TypeError` instead of a silent no-op.
 */

import { describe, it, expect } from 'vitest';
import {
  openDocument,
  saveDocument,
  closeDocument,
  setMetadata,
} from '../../src/engine/document-handle';
import { loadFixture, SIMPLE_PDF } from '../helpers';

function fixtureBuffer(name: string): Buffer {
  return Buffer.from(loadFixture(name));
}

describe('saveDocument — unsupported options', () => {
  it('rejects the removed garbage option instead of silently ignoring it', async () => {
    const handle = await openDocument(fixtureBuffer(SIMPLE_PDF));

    try {
      await expect(saveDocument(handle, { garbage: 4 } as never)).rejects.toThrow(/garbage/);
    } finally {
      closeDocument(handle);
    }
  });

  it('rejects the removed updateMetadata option', async () => {
    const handle = await openDocument(fixtureBuffer(SIMPLE_PDF));

    try {
      await expect(saveDocument(handle, { updateMetadata: true } as never)).rejects.toThrow(
        /updateMetadata/,
      );
    } finally {
      closeDocument(handle);
    }
  });

  it('rejects any option it does not implement', async () => {
    const handle = await openDocument(fixtureBuffer(SIMPLE_PDF));

    try {
      await expect(saveDocument(handle, { linearize: true } as never)).rejects.toThrow(
        /linearize/,
      );
    } finally {
      closeDocument(handle);
    }
  });

  it('leaves the document untouched when it rejects', async () => {
    const handle = await openDocument(fixtureBuffer(SIMPLE_PDF));
    setMetadata(handle, { title: 'Unsaved Change' });

    try {
      await expect(saveDocument(handle, { garbage: 1 } as never)).rejects.toThrow(/garbage/);
      // The rejected call must not have serialised anything: the pending edit
      // is still pending.
      expect(handle.isDirty).toBe(true);
    } finally {
      closeDocument(handle);
    }
  });

  it('still accepts the options it implements', async () => {
    const handle = await openDocument(fixtureBuffer(SIMPLE_PDF));

    try {
      await expect(saveDocument(handle)).resolves.toBeInstanceOf(Buffer);
      await expect(saveDocument(handle, {})).resolves.toBeInstanceOf(Buffer);
      await expect(saveDocument(handle, { useObjectStreams: false })).resolves.toBeInstanceOf(
        Buffer,
      );
      await expect(saveDocument(handle, { useObjectStreams: true })).resolves.toBeInstanceOf(
        Buffer,
      );
    } finally {
      closeDocument(handle);
    }
  });
});

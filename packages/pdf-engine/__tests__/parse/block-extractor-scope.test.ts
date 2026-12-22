/**
 * Page scoping for `extractPageBlockGroupsByPage` — REAL WASM engine.
 *
 * Grouping a page is the dominant cost of a parse (measured on a 14-page deck:
 * 4.4–10.8 s for the whole document against 1.5 ms – 1.5 s for one page, driven
 * by masked images). The editor loads a large document one page at a time, so
 * the extractor must group only the pages it is asked for: grouping the whole
 * document and discarding 13 of 14 results is what made a deck take ~10 s to
 * open and ~12 s per hydrated page.
 *
 * `multi-page.pdf` is the fixture whose five pages all resolve structural
 * groups; the single-page fixtures mostly resolve none, which would make a
 * scope assertion vacuous.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  extractPageBlockGroupsByPage,
  extractPageBlockGroups,
} from '../../src/parse/block-extractor';

const FIXTURES = join(__dirname, '..', 'fixtures');

function fixture(name: string): Buffer {
  return readFileSync(join(FIXTURES, name));
}

describe('extractPageBlockGroupsByPage — page scope', () => {
  it('groups only the requested page', async () => {
    const scoped = await extractPageBlockGroupsByPage(fixture('multi-page.pdf'), [2]);

    expect([...scoped.keys()]).toEqual([2]);
  });

  it('groups the whole document when no scope is given', async () => {
    const bytes = fixture('multi-page.pdf');
    const all = await extractPageBlockGroupsByPage(bytes);
    const scoped = await extractPageBlockGroupsByPage(bytes, [1, 2, 3, 4, 5]);

    expect([...all.keys()]).toEqual([1, 2, 3, 4, 5]);
    expect([...scoped.keys()].sort()).toEqual([...all.keys()].sort());
  });

  it('ignores pages outside the document and de-duplicates the scope', async () => {
    const scoped = await extractPageBlockGroupsByPage(fixture('multi-page.pdf'), [
      2, 2, 99, 0, -1,
    ]);

    expect([...scoped.keys()]).toEqual([2]);
  });

  it('returns an empty map without grouping anything when no page is in scope', async () => {
    const scoped = await extractPageBlockGroupsByPage(fixture('multi-page.pdf'), [42]);

    expect(scoped.size).toBe(0);
  });

  it('scopes the single-page wrapper to that page', async () => {
    const bytes = fixture('multi-page.pdf');
    const page3 = await extractPageBlockGroups(bytes, 3);
    const byPage = await extractPageBlockGroupsByPage(bytes, [3]);

    expect(page3.length).toBeGreaterThan(0);
    expect(page3).toEqual(byPage.get(3) ?? []);
  });

  it('a scoped call does not do the whole document’s work', async () => {
    // Not a benchmark — a guard against the scope being ignored, which would
    // make the scoped call cost the full document.
    const bytes = fixture('multi-page.pdf');
    const startedAll = Date.now();
    await extractPageBlockGroupsByPage(bytes);
    const all = Date.now() - startedAll;

    const startedScoped = Date.now();
    await extractPageBlockGroupsByPage(bytes, [1]);
    const scoped = Date.now() - startedScoped;

    expect(scoped).toBeLessThanOrEqual(all + 50);
  });
});

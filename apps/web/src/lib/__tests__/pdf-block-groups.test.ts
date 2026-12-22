/**
 * `attachPageBlockGroups` must group ONLY the pages the caller is about to
 * return.
 *
 * The editor loads a large document one page at a time (`pages: [1]`, then one
 * request per hydrated page). Grouping is the dominant cost of a parse — on a
 * 14-page deck it measured 4.4–10.8 s for the whole document, of which 13 of the
 * 14 results were discarded — so scoping the work to the returned pages is what
 * turns a ~10 s open into a ~1 s open.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { extractPageBlockGroupsByPage } = vi.hoisted(() => ({
  extractPageBlockGroupsByPage: vi.fn(),
}));

vi.mock('server-only', () => ({}));

vi.mock('@giga-pdf/pdf-engine', () => ({
  extractPageBlockGroupsByPage,
}));

vi.mock('@/lib/server-logger', () => ({
  serverLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { attachPageBlockGroups } from '@/lib/pdf-block-groups';
import type { PageBlockGroup } from '@giga-pdf/pdf-engine';

const GROUP = { kind: 'paragraph', sourceIndices: [1, 2] } as never;

/** Same structural shape the helper takes (it mutates `blockGroups` in place). */
type TestPage = { pageNumber: number; blockGroups?: PageBlockGroup[] };

function pages(...pageNumbers: number[]): TestPage[] {
  return pageNumbers.map((pageNumber) => ({ pageNumber }));
}

describe('attachPageBlockGroups', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    extractPageBlockGroupsByPage.mockResolvedValue(new Map([[1, [GROUP]]]));
  });

  it('asks the engine for exactly the pages being returned', async () => {
    const parsed = pages(1, 2);

    await attachPageBlockGroups(parsed, new Uint8Array([1, 2, 3]), '[test]');

    expect(extractPageBlockGroupsByPage).toHaveBeenCalledTimes(1);
    expect(extractPageBlockGroupsByPage).toHaveBeenCalledWith(expect.anything(), [1, 2]);
  });

  it('scopes a single-page (lazy) response to that one page', async () => {
    const parsed = pages(4);

    await attachPageBlockGroups(parsed, new Uint8Array([1, 2, 3]), '[test]');

    expect(extractPageBlockGroupsByPage).toHaveBeenCalledWith(expect.anything(), [4]);
  });

  it('still attaches the groups the engine resolved', async () => {
    const parsed = pages(1, 2);

    await attachPageBlockGroups(parsed, new Uint8Array([1]), '[test]');

    expect(parsed[0]?.blockGroups).toEqual([GROUP]);
    expect(parsed[1]?.blockGroups).toBeUndefined();
  });

  it('does not call the engine when there is no page to attach to', async () => {
    await attachPageBlockGroups([], new Uint8Array([1]), '[test]');

    expect(extractPageBlockGroupsByPage).not.toHaveBeenCalled();
  });

  it('stays best-effort: an engine failure leaves the pages untouched', async () => {
    extractPageBlockGroupsByPage.mockRejectedValue(new Error('engine boom'));
    const parsed = pages(1);

    await expect(
      attachPageBlockGroups(parsed, new Uint8Array([1]), '[test]'),
    ).resolves.toBeUndefined();
    expect(parsed[0]?.blockGroups).toBeUndefined();
  });
});

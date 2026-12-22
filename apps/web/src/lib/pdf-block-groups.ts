/**
 * Best-effort structural block grouping for parsed PDF pages.
 *
 * Attaches the native engine's `pageBlocks` grouping (paragraphs / headings /
 * tables / lists expressed as engine `source_index`es that map 1:1 onto the
 * parsed `TextElement.index`) onto each parsed page, so the editor coalesces
 * text runs from the lib — the source of structure — instead of falling back
 * to its much weaker positional heuristic.
 *
 * Shared by POST /api/pdf/parse-from-s3 (initial editor load) and
 * POST /api/pdf/parse (re-parse after every page operation: rotate,
 * apply-elements, watermark, forms, …). Both routes MUST attach the same
 * grouping — otherwise the first page operation of a session silently drops
 * the paragraph grouping for the rest of the session.
 *
 * Best-effort by contract: any failure leaves the pages WITHOUT `blockGroups`
 * (the editor degrades to its heuristic grouping) and never surfaces as an
 * HTTP error.
 */

import 'server-only';

import { extractPageBlockGroupsByPage } from '@giga-pdf/pdf-engine';
import type { PageBlockGroup } from '@giga-pdf/pdf-engine';
import { serverLogger } from '@/lib/server-logger';

/** Minimal structural shape of a parsed page (matches `PageObject`). */
interface BlockGroupPage {
  pageNumber: number;
  blockGroups?: PageBlockGroup[];
}

/**
 * Mutates `pages` in place, setting `page.blockGroups` for every page the
 * engine resolved at least one structural group for. Pages without groups are
 * left untouched (no empty arrays), keeping the response shape identical to
 * the pre-blockGroups behaviour for group-less pages.
 *
 * Only the pages being returned are grouped. The editor loads a large document
 * one page at a time (`pages: [1]`, then one request per hydrated page), and
 * grouping is the dominant cost of a parse — grouping the whole document and
 * keeping one page's worth of result made a 14-page deck take ~10 s to open and
 * ~12 s per hydrated page, 13 of the 14 results being discarded. Callers that
 * return every page are unaffected: their scope is the whole document.
 */
export async function attachPageBlockGroups(
  pages: BlockGroupPage[],
  pdfBytes: Buffer | ArrayBuffer | Uint8Array,
  logPrefix: string,
  logContext: Record<string, unknown> = {},
): Promise<void> {
  if (pages.length === 0) return;
  try {
    const onlyPages = pages.map((page) => page.pageNumber);
    const blockGroupsByPage = await extractPageBlockGroupsByPage(pdfBytes, onlyPages);
    if (blockGroupsByPage.size === 0) return;
    for (const page of pages) {
      const groups = blockGroupsByPage.get(page.pageNumber);
      if (groups && groups.length > 0) page.blockGroups = groups;
    }
  } catch (err) {
    serverLogger.warn(`${logPrefix} pageBlocks grouping failed — heuristic fallback`, {
      ...logContext,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Offline replay of the orientation-fallback rule against the RECORDED corpus.
 *
 * `ocr-orientation-corpus.test.ts` re-measures the corpus for real (opt-in: it
 * needs the OCR service and a directory of PDFs). This suite replays the same
 * rows OFFLINE, from the numbers recorded in `ocr-orientation-baseline.ts`, so a
 * regression of the rule — a threshold moved, a criterion dropped — is visible
 * in CI without any service.
 *
 * What is asserted:
 *   - a page whose correct frame reads never triggers a second pass;
 *   - every MATERIALLY misread frame (score below half the correct frame's) does;
 *   - no misread frame ever outscores the correct frame, so the fallback (which
 *     keeps the higher score) can never lose a page that read well;
 *   - the volume threshold sits between the measured bands, and the confidence
 *     threshold never costs a readable page a pass (see the trade-off note).
 */
import { describe, it, expect } from 'vitest';
import {
  ORIENTATION_FALLBACK_CHARS_PER_WORD,
  ORIENTATION_FALLBACK_CONFIDENCE,
  recognitionHasNoConfidence,
  recognitionIsWeak,
  recognitionScore,
} from '../../src/parse/ocr-searchable';
import type { NativeOcrWord } from '../../src/ocr-engine';
import { GENERATED_BASELINE, REAL_BASELINE, type BaselineRow } from './ocr-orientation-baseline';

const ROWS: readonly BaselineRow[] = [...REAL_BASELINE, ...GENERATED_BASELINE];
const UPRIGHT = ROWS.filter((row) => row.rotation === 0);
const MISREAD = ROWS.filter((row) => row.rotation !== 0);

/** Rebuild a word list that reproduces a recorded row's aggregates exactly. */
function wordsFromRow(row: BaselineRow): NativeOcrWord[] {
  if (row.words === 0) return [];
  const perWord = Math.floor(row.characters / row.words);
  const remainder = row.characters - perWord * row.words;
  return Array.from({ length: row.words }, (_, index) => ({
    text: 'x'.repeat(perWord + (index < remainder ? 1 : 0)),
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    confidence: row.meanConfidence,
    model: 'baseline',
  }));
}

/** The correct-frame row of a page. */
function uprightOf(page: string): BaselineRow | undefined {
  return UPRIGHT.find((row) => row.page === page);
}

describe('orientation fallback — recorded baseline (offline)', () => {
  it('replays every recorded row faithfully', () => {
    for (const row of ROWS) {
      const words = wordsFromRow(row);
      expect(words.length, row.page).toBe(row.words);
      expect(
        words.reduce((total, word) => total + word.text.trim().length, 0),
        row.page,
      ).toBe(row.characters);
      expect(
        words.length ? words.reduce((total, word) => total + word.confidence, 0) / words.length : 0,
        row.page,
      ).toBeCloseTo(row.meanConfidence, 10);
    }
  });

  it('never triggers a second pass on a page whose correct frame reads', () => {
    const triggered = UPRIGHT.filter(
      (row) => row.words > 0 && row.characters > 0 && recognitionIsWeak(wordsFromRow(row)),
    );
    expect(triggered.map((row) => `${row.page}@${row.rotation}`)).toEqual([]);
  });

  it('catches every MATERIALLY misread frame', () => {
    // A misread frame whose score is below half the correct frame's must trigger
    // the second pass. The frames the rule lets through are the ones that read
    // almost as well as the correct frame — see the trade-off note below.
    const missed: string[] = [];
    for (const row of MISREAD) {
      const correct = uprightOf(row.page);
      if (!correct) continue;
      const material = recognitionScore(wordsFromRow(row)) * 2 < recognitionScore(wordsFromRow(correct));
      if (material && !recognitionIsWeak(wordsFromRow(row))) missed.push(`${row.page}@${row.rotation}`);
    }
    expect(missed).toEqual([]);
  });

  it('never lets a misread frame outscore the correct frame', () => {
    const better: string[] = [];
    for (const row of MISREAD) {
      const correct = uprightOf(row.page);
      if (!correct) continue;
      if (recognitionScore(wordsFromRow(row)) > recognitionScore(wordsFromRow(correct))) {
        better.push(`${row.page}@${row.rotation}`);
      }
    }
    expect(better).toEqual([]);
  });

  it('keeps the volume threshold between the measured bands', () => {
    const readableTokens = Math.min(
      ...UPRIGHT.filter((row) => row.words > 0).map((row) => row.characters / row.words),
    );
    const misreadTokens = Math.max(
      ...MISREAD.filter((row) => row.rotation !== 180 && row.words > 0).map(
        (row) => row.characters / row.words,
      ),
    );
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeGreaterThan(misreadTokens);
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeLessThanOrEqual(readableTokens);
  });

  it('never lets the confidence threshold cost a readable page a second pass', () => {
    // The confidence bands OVERLAP on the expanded corpus: a frame read upside-down
    // can score 0.913 while a readable frame scores 0.884, so no threshold
    // separates them. The threshold is placed on the side that never costs a
    // readable page a pass; the frames it lets through are the near-complete
    // upside-down readings (see the "materially misread" test).
    const readableConfidence = Math.min(
      ...UPRIGHT.filter((row) => row.words > 0).map((row) => row.meanConfidence),
    );
    const misreadConfidence = Math.max(...MISREAD.map((row) => row.meanConfidence));
    expect(ORIENTATION_FALLBACK_CONFIDENCE).toBeLessThanOrEqual(readableConfidence);
    // The overlap is real and must stay visible: a misread frame can outrank the
    // weakest readable one on confidence alone.
    expect(misreadConfidence).toBeGreaterThan(readableConfidence);
  });

  it('records no row without confidence, so the rotated/no-confidence branch stays out of the corpus', () => {
    for (const row of ROWS) {
      expect(recognitionHasNoConfidence(wordsFromRow(row)), `${row.page}@${row.rotation}`).toBe(false);
    }
  });
});

/**
 * The orientation-fallback rule (pure).
 *
 * `recognitionIsWeak` decides whether a first recognition pass is suspect enough
 * to recognise the page's other frame too. Its two thresholds come from a
 * measured 21-page corpus (see `ocr-orientation-baseline.ts`): a readable frame
 * scores 0.884 – 0.996 mean confidence and 4.9 – 70.8 characters per word; a
 * misread one 0.519 – 0.907 and 1.0 – 1.8.
 */
import { describe, it, expect } from 'vitest';
import {
  ORIENTATION_FALLBACK_CHARS_PER_WORD,
  ORIENTATION_FALLBACK_CONFIDENCE,
  recognitionIsWeak,
  recognitionScore,
} from '../../src/parse/ocr-searchable';
import type { NativeOcrWord } from '../../src/ocr-engine';

function word(text: string, confidence: number): NativeOcrWord {
  return { text, x: 0, y: 0, w: 10, h: 10, confidence, model: 'fake' };
}

/** A readable frame: confident, long tokens. */
const readable = [word('COPIE', 0.96), word("D'ACTE", 0.95), word('DE', 0.96), word('NAISSANCE', 0.97)];

describe('recognitionIsWeak', () => {
  it('treats an empty result as weak', () => {
    expect(recognitionIsWeak([])).toBe(true);
  });

  it('treats a result with no characters as weak', () => {
    expect(recognitionIsWeak([word('   ', 0.95), word('  ', 0.9)])).toBe(true);
  });

  it('accepts a confident, wordy result (no second pass on a normal page)', () => {
    expect(recognitionIsWeak(readable)).toBe(false);
  });

  it('treats a low-confidence result as weak', () => {
    const words = readable.map((w) => ({ ...w, confidence: ORIENTATION_FALLBACK_CONFIDENCE - 0.05 }));
    expect(recognitionIsWeak(words)).toBe(true);
  });

  it('treats a NO-confidence noise result as weak (volume criterion)', () => {
    // The service may report no confidence at all: 20 one-character tokens then
    // still tell a misread frame (measured: 1.0 – 1.8 characters per word).
    const noise = Array.from({ length: 20 }, () => word('!', 0));
    expect(recognitionIsWeak(noise)).toBe(true);
  });

  it('accepts a NO-confidence readable result (no unnecessary second pass)', () => {
    const words = readable.map((w) => ({ ...w, confidence: 0 }));
    expect(recognitionIsWeak(words)).toBe(false);
  });

  it('treats a CONFIDENT noise result as weak (volume criterion)', () => {
    // A frame read sideways can still come back confident (measured: 0.873 on a
    // pitch-deck page with 3 characters in total).
    const noise = Array.from({ length: 20 }, () => word('!', 0.95));
    expect(recognitionIsWeak(noise)).toBe(true);
  });

  it('keeps the volume threshold between its measured bands', () => {
    // 21-page corpus: readable frames return ≥ 4.9 characters per word, frames
    // read at 90°/270° return ≤ 1.8 — the bands do not overlap.
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeGreaterThan(1.8);
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeLessThanOrEqual(4.9);
  });

  it('never lets the confidence threshold cost a readable page a pass', () => {
    // The confidence bands DO overlap on that corpus (a readable frame scores as
    // low as 0.884, an upside-down one as high as 0.907), so the threshold is
    // chosen on the curve: below the weakest readable frame.
    expect(ORIENTATION_FALLBACK_CONFIDENCE).toBeLessThanOrEqual(0.884);
  });
});

describe('recognitionScore', () => {
  it('weights the characters by the mean confidence', () => {
    const words = [word('ABCDEF', 0.9), word('GH', 0.7)];
    // 8 characters × mean confidence 0.8
    expect(recognitionScore(words)).toBeCloseTo(8 * 0.8, 10);
  });

  it('falls back to the raw character count when no confidence is reported', () => {
    const words = [word('ABCDEF', 0), word('GH', 0)];
    expect(recognitionScore(words)).toBe(8);
  });

  it('scores an empty result 0', () => {
    expect(recognitionScore([])).toBe(0);
    expect(recognitionScore([word('   ', 0.9)])).toBe(0);
  });
});

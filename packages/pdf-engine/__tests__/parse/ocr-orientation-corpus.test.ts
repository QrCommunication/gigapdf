/**
 * Corpus measurement of the orientation fallback — opt-in.
 *
 * This is the measurement the two fallback thresholds were chosen on, versioned
 * so a future change to the recognizer or to the rule can be re-measured without
 * rebuilding the harness.
 *
 * Needs a directory of PDFs and the OCR service:
 *
 *   OCR_MEASURE_CORPUS=/path/to/pdfs OCR_SERVICE_URL=http://127.0.0.1:8177 \
 *     npx vitest run __tests__/parse/ocr-orientation-corpus.test.ts
 *
 * Skipped otherwise. Only aggregates are printed — never document content.
 *
 * Ground truth: every raster is built by rotating an UPRIGHT render of page 1,
 * so orientation 0 is the correct frame and 90/180/270 are misread frames.
 *
 * Asserted invariants:
 *   1. a correctly displayed page NEVER triggers a second pass;
 *   2. the score of the correct frame is never beaten by a misread one, so the
 *      fallback (which keeps the higher score) can never lose a page that read
 *      well;
 *   3. the two thresholds sit between the measured bands.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getEngine } from '../../src/wasm';
import { getOcrWords, type NativeOcrWord } from '../../src/ocr-engine';
import {
  ORIENTATION_FALLBACK_CHARS_PER_WORD,
  ORIENTATION_FALLBACK_CONFIDENCE,
  recognitionIsWeak,
  recognitionScore,
} from '../../src/parse/ocr-searchable';
import { buildGeneratedCorpusPages } from './ocr-measure-helpers';

const corpusDir = process.env['OCR_MEASURE_CORPUS'];
const describeMeasure = corpusDir ? describe : describe.skip;

interface Raster {
  width: number;
  height: number;
  rgba: Uint8Array;
}

interface Observation {
  page: string;
  rotation: number;
  words: number;
  characters: number;
  charactersPerWord: number;
  meanConfidence: number;
  score: number;
  weak: boolean;
  ms: number;
}

/** Quarter turns clockwise, applied `turns` times. */
function rotate(source: Raster, turns: number): Raster {
  let current = source;
  for (let i = 0; i < turns; i++) {
    const { width, height, rgba } = current;
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4;
        const di = (x * height + (height - 1 - y)) * 4;
        out[di] = rgba[si]!;
        out[di + 1] = rgba[si + 1]!;
        out[di + 2] = rgba[si + 2]!;
        out[di + 3] = rgba[si + 3]!;
      }
    }
    current = { width: height, height: width, rgba: out };
  }
  return current;
}

function summarise(words: NativeOcrWord[]) {
  const characters = words.reduce((total, word) => total + word.text.trim().length, 0);
  const meanConfidence = words.length
    ? words.reduce((total, word) => total + word.confidence, 0) / words.length
    : 0;
  return {
    words: words.length,
    characters,
    charactersPerWord: words.length ? characters / words.length : 0,
    meanConfidence,
    score: recognitionScore(words),
    weak: recognitionIsWeak(words),
  };
}

describeMeasure('orientation fallback — corpus measurement (opt-in)', () => {
  it('never triggers a second pass on a readable page and never loses a page that read well', async () => {
    const giga = await getEngine();
    const files = readdirSync(corpusDir!)
      .filter((name) => name.toLowerCase().endsWith('.pdf'))
      .slice(0, 12);

    // The generated pages (varied faces and layouts) join the corpus, so the
    // measurement covers more than whatever documents a machine happens to hold.
    const pages: { label: string; bytes: Uint8Array }[] = files.map((file) => ({
      label: file,
      bytes: new Uint8Array(readFileSync(join(corpusDir!, file))),
    }));
    for (const generated of buildGeneratedCorpusPages(giga as never)) {
      pages.push({ label: generated.label, bytes: generated.bytes });
    }

    const observations: Observation[] = [];
    for (const page of pages) {
      const doc = giga.open(page.bytes);
      const decoded = giga.decodePng(doc.renderPage(1, 2));
      doc.close();
      if (!decoded) continue;
      const upright: Raster = {
        width: decoded.width,
        height: decoded.height,
        rgba: new Uint8Array(decoded.rgba),
      };
      for (const turns of [0, 1, 2, 3]) {
        const raster = rotate(upright, turns);
        const started = Date.now();
        const words = await getOcrWords(giga.rgbaToPng(raster.rgba, raster.width, raster.height), {
          model: 'latin',
        });
        observations.push({
          page: page.label,
          rotation: turns * 90,
          ...summarise(words),
          ms: Date.now() - started,
        });
      }
    }

    console.info('\n[corpus] page | rot | words | chars | chars/word | conf | score | weak | ms');
    for (const row of observations) {
      console.info(
        `[corpus] ${row.page.slice(0, 28).padEnd(28)} | ${String(row.rotation).padStart(3)} | ` +
          `${String(row.words).padStart(4)} | ${String(row.characters).padStart(5)} | ` +
          `${row.charactersPerWord.toFixed(1).padStart(6)} | ${row.meanConfidence.toFixed(3)} | ` +
          `${row.score.toFixed(0).padStart(6)} | ${row.weak ? 'oui' : 'non'} | ${row.ms}`,
      );
    }

    // Threshold curve: how many readable pages would trigger a second pass, and
    // how many misread frames would be missed, for a range of thresholds.
    const uprightRows = observations.filter((row) => row.rotation === 0);
    const misreadRows = observations.filter((row) => row.rotation !== 0);
    console.info('\n[corpus] seuil de confiance | pages lisibles déclenchées | cadres mal lus manqués');
    for (const threshold of [0.75, 0.8, 0.85, 0.87, 0.9, 0.92, 0.95]) {
      const unnecessary = uprightRows.filter(
        (row) => row.meanConfidence > 0 && row.meanConfidence < threshold,
      ).length;
      const missed = misreadRows.filter(
        (row) => row.meanConfidence > 0 && row.meanConfidence >= threshold,
      ).length;
      console.info(`[corpus] ${threshold.toFixed(2)} | ${unnecessary}/${uprightRows.length} | ${missed}/${misreadRows.length}`);
    }
    console.info('\n[corpus] seuil caractères/mot | pages lisibles déclenchées | cadres mal lus manqués');
    for (const threshold of [2, 3, 4, 5, 6, 7, 10]) {
      const unnecessary = uprightRows.filter((row) => row.charactersPerWord < threshold).length;
      const missed = misreadRows.filter((row) => row.charactersPerWord >= threshold).length;
      console.info(`[corpus] ${threshold} | ${unnecessary}/${uprightRows.length} | ${missed}/${misreadRows.length}`);
    }

    // 1. A correctly displayed page that reads never triggers a second pass.
    const unnecessary = uprightRows.filter(
      (row) => row.words > 0 && row.characters > 0 && row.weak,
    );
    expect(
      unnecessary.map((row) => `${row.page}@${row.rotation}`),
      'pages lisibles déclenchant un second passage',
    ).toEqual([]);

    // 2. The correct frame's score is never beaten by a misread one.
    for (const upright of uprightRows) {
      const better = misreadRows.filter(
        (row) => row.page === upright.page && row.score > upright.score,
      );
      expect(
        better.map((row) => `${row.page}@${row.rotation}`),
        'cadres mal lus mieux notés que le cadre correct',
      ).toEqual([]);
    }

    // 3. The thresholds against the measured bands. The confidence bands OVERLAP
    //    (documented trade-off): the threshold must never cost a readable page a
    //    second pass. The volume bands do not overlap.
    const readableConfidence = Math.min(
      ...uprightRows.filter((row) => row.words > 0).map((row) => row.meanConfidence),
    );
    const misreadConfidence = Math.max(...misreadRows.map((row) => row.meanConfidence));
    const readableTokens = Math.min(
      ...uprightRows.filter((row) => row.words > 0).map((row) => row.charactersPerWord),
    );
    const misreadTokens = Math.max(
      ...misreadRows.filter((row) => row.rotation !== 180 && row.words > 0).map(
        (row) => row.charactersPerWord,
      ),
    );
    console.info(
      `\n[corpus] bandes mesurées : confiance lisible ≥ ${readableConfidence.toFixed(3)}, ` +
        `mal lue ≤ ${misreadConfidence.toFixed(3)} (chevauchement : ` +
        `${misreadConfidence > readableConfidence ? 'oui' : 'non'}) ; caractères/mot lisibles ≥ ` +
        `${readableTokens.toFixed(1)}, mal lus (90/270) ≤ ${misreadTokens.toFixed(1)}`,
    );
    expect(ORIENTATION_FALLBACK_CONFIDENCE).toBeLessThanOrEqual(readableConfidence);
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeGreaterThan(misreadTokens);
    expect(ORIENTATION_FALLBACK_CHARS_PER_WORD).toBeLessThanOrEqual(readableTokens);
  }, 1_800_000);
});

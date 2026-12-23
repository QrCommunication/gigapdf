/**
 * Shared measurement primitives for the OCR pipelines.
 *
 * These are the pieces the D4/D5 audit measurements were built from, versioned so
 * a future change to the OCR pipelines can be measured again without rebuilding
 * the harness:
 *
 *   - synthetic "scan" rasters and image-only pages (`rasterWithBar`,
 *     `buildImageOnlyPage`);
 *   - the FAKE recognizer used by the placement measurements — it reads the ink
 *     bands of WHATEVER PNG the pipeline sends, so the ground truth is derived
 *     from the raster the pipeline actually produced, never from an assumption
 *     about the frame it chose (`inkBandWords`, `uprightOnlyRecognizer`);
 *   - the placement metrics (median gap to the ink, share within 10 pt, share
 *     contained, share on blank paper) — `expectedBoxes` + `measurePlacement`;
 *   - the editable metrics measured on the RENDERED output (residual ink, grey
 *     halo, replacement-size ratio) — `measureEditable`.
 *
 * Not a test file: imported by `ocr-placement-measure.test.ts` (always runs, no
 * service needed) and `ocr-editable-measure.test.ts` (opt-in, real scan + real
 * OCR service).
 */
import type { NativeOcrWord } from '../../src/ocr-engine';

/** A decoded raster: raw RGBA pixels + dimensions (top-left origin). */
export interface Raster {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** A white `w`×`h` raster with a black bar at [x0,x1) × [y0,y1). */
export function rasterWithBar(
  width: number,
  height: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): Raster {
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
    }
  }
  return { width, height, rgba };
}

/** 90° clockwise: old (x, y) → new (H-1-y, x); new dims (H, W). */
export function rotateCw(source: Raster): Raster {
  const { width, height, rgba } = source;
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
  return { width: height, height: width, rgba: out };
}

/** 90° counter-clockwise: old (x, y) → new (y, W-1-x); new dims (H, W). */
export function rotateCcw(source: Raster): Raster {
  const { width, height, rgba } = source;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = ((width - 1 - x) * height + y) * 4;
      out[di] = rgba[si]!;
      out[di + 1] = rgba[si + 1]!;
      out[di + 2] = rgba[si + 2]!;
      out[di + 3] = rgba[si + 3]!;
    }
  }
  return { width: height, height: width, rgba: out };
}

/** Mean luma of one pixel. */
export function lumaAt(raster: Raster, x: number, y: number): number {
  const i = (y * raster.width + x) * 4;
  return (raster.rgba[i]! + raster.rgba[i + 1]! + raster.rgba[i + 2]!) / 3;
}

/**
 * The FAKE recognizer: one word per contiguous band of ink rows, in the pixel
 * space of the raster it was handed. Confident, so it never triggers the
 * orientation fallback by itself.
 */
export function inkBandWords(raster: Raster): NativeOcrWord[] {
  const { width, height } = raster;
  const words: NativeOcrWord[] = [];
  let start = -1;
  const flush = (end: number): void => {
    if (start < 0) return;
    let minX = width;
    let maxX = -1;
    for (let y = start; y < end; y++) {
      for (let x = 0; x < width; x++) {
        if (lumaAt(raster, x, y) < 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    if (maxX >= minX) {
      words.push({
        text: 'IIIIIIII',
        x: minX,
        y: start,
        w: maxX - minX + 1,
        h: end - start,
        confidence: 1,
        model: 'fake',
      });
    }
    start = -1;
  };
  for (let y = 0; y < height; y++) {
    let ink = false;
    for (let x = 0; x < width && !ink; x++) ink = lumaAt(raster, x, y) < 128;
    if (ink) {
      if (start < 0) start = y;
    } else {
      flush(y);
    }
  }
  flush(height);
  return words;
}

/**
 * A recognizer that behaves like the REAL service on a raster it cannot read:
 * wide ink bands (upright text) come back as confident words, tall bands
 * (sideways text) as low-confidence one-character noise. Measured on the real
 * service with a 90° rotated scan: 20 words / 29 characters / mean confidence
 * 0.814, against 38 words / 1571 characters / 0.960 upright.
 */
export function uprightOnlyRecognizer(raster: Raster): NativeOcrWord[] {
  return inkBandWords(raster).map((word) =>
    word.w >= word.h * 2
      ? { ...word, text: 'LIGNE', confidence: 0.95 }
      : { ...word, text: '!', confidence: 0.5 },
  );
}

/** A page whose only content is `image`, optionally `/Rotate`d. */
export function buildImageOnlyPage(
  giga: {
    open(bytes: Uint8Array): {
      addPage(width: number, height: number, after?: number): number;
      deletePage(page: number): boolean;
      addImage(
        page: number,
        data: Uint8Array,
        x: number,
        y: number,
        w: number,
        h: number,
        opacity?: number,
      ): boolean;
      rotatePage(page: number, degrees: number): boolean;
      save(): Uint8Array;
      close(): void;
    };
    txtToPdf(text: string): Uint8Array;
    rgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array;
  },
  image: Raster,
  boxWidth: number,
  boxHeight: number,
  rotate: 0 | 90 | 180 | 270,
): Uint8Array {
  const doc = giga.open(giga.txtToPdf(' '));
  doc.addPage(boxWidth, boxHeight, 0);
  doc.deletePage(2);
  if (!doc.addImage(1, giga.rgbaToPng(image.rgba, image.width, image.height), 0, 0, boxWidth, boxHeight, 1)) {
    throw new Error('buildImageOnlyPage: addImage refused the scan');
  }
  if (rotate !== 0 && !doc.rotatePage(1, rotate)) {
    throw new Error('buildImageOnlyPage: rotatePage refused the rotation');
  }
  const bytes = doc.save();
  doc.close();
  return bytes;
}

/** A box in PDF user space (bottom-left origin). */
export interface UserBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Map recognized boxes (image pixels of a raster showing `frameRotation`) to
 * their PDF user-space rectangles — the geometry the layer MUST land on.
 */
export function expectedBoxes(
  words: readonly { text: string; x: number; y: number; w: number; h: number }[],
  page: { width: number; height: number },
  frameRotation: 0 | 90 | 180 | 270,
  rasterWidth: number,
): Map<string, UserBox> {
  const scale =
    frameRotation === 90 || frameRotation === 270 ? page.height / rasterWidth : page.width / rasterWidth;
  const toUser = (px: number, py: number): { x: number; y: number } => {
    switch (frameRotation) {
      case 90:
        return { x: py * scale, y: px * scale };
      case 180:
        return { x: page.width - px * scale, y: py * scale };
      case 270:
        return { x: page.width - py * scale, y: page.height - px * scale };
      default:
        return { x: px * scale, y: page.height - py * scale };
    }
  };
  const boxes = new Map<string, UserBox>();
  for (const word of words) {
    const corners = [
      toUser(word.x, word.y),
      toUser(word.x + word.w, word.y),
      toUser(word.x + word.w, word.y + word.h),
      toUser(word.x, word.y + word.h),
    ];
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    boxes.set(word.text, {
      x: Math.min(...xs),
      y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs),
      h: Math.max(...ys) - Math.min(...ys),
    });
  }
  return boxes;
}

/** The audit's placement metrics for one page. */
export interface PlacementMetrics {
  /** Runs matched to a recognized box. */
  matched: number;
  /** Median gap (pt) between a run's box and the ink box it must cover; 0 = they overlap. */
  medianGap: number;
  /** Share of runs within 10 pt of their ink. */
  within10Pct: number;
  /** Share of runs whose box sits inside their ink box (± 3 pt). */
  containedPct: number;
  /** Share of runs whose footprint lands on blank paper (ink coverage < 2 %). */
  onBlankPct: number;
}

/**
 * Compare the layer written into the output PDF with the ink it must cover.
 *
 * `engineRaster` is the raster the ENGINE rendered (the unrotated frame), used
 * to measure the ink actually under each run.
 */
export function measurePlacement(
  runs: readonly { text: string; x: number; y: number; width: number; height: number }[],
  expected: Map<string, UserBox>,
  engineRaster: Raster,
  pageHeight: number,
  scale: number,
): PlacementMetrics {
  const gaps: number[] = [];
  let within10 = 0;
  let contained = 0;
  let onBlank = 0;
  const tolerance = 3;
  for (const run of runs) {
    const box = expected.get(run.text);
    if (!box) continue;
    gaps.push(
      Math.hypot(
        Math.max(0, Math.max(box.x - (run.x + run.width), run.x - (box.x + box.w))),
        Math.max(0, Math.max(box.y - (run.y + run.height), run.y - (box.y + box.h))),
      ),
    );
    if (gaps[gaps.length - 1]! <= 10) within10++;
    if (
      run.x >= box.x - tolerance &&
      run.x + run.width <= box.x + box.w + tolerance &&
      run.y >= box.y - tolerance &&
      run.y + run.height <= box.y + box.h + tolerance
    ) {
      contained++;
    }
    const x0 = Math.max(0, Math.floor(run.x * scale));
    const x1 = Math.min(engineRaster.width, Math.ceil((run.x + run.width) * scale));
    const y0 = Math.max(0, Math.floor((pageHeight - (run.y + run.height)) * scale));
    const y1 = Math.min(engineRaster.height, Math.ceil((pageHeight - run.y) * scale));
    let ink = 0;
    let total = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        total++;
        if (lumaAt(engineRaster, x, y) < 128) ink++;
      }
    }
    if (total === 0 || ink / total < 0.02) onBlank++;
  }
  gaps.sort((a, b) => a - b);
  const matched = gaps.length;
  const pct = (value: number): number => (matched === 0 ? 0 : (value / matched) * 100);
  return {
    matched,
    medianGap: matched === 0 ? Number.NaN : gaps[Math.floor(matched / 2)]!,
    within10Pct: pct(within10),
    containedPct: pct(contained),
    onBlankPct: pct(onBlank),
  };
}

/** The audit's editable-OCR metrics, measured on the RENDERED output. */
export interface EditableMetrics {
  status: string;
  wordsAdded: number;
  masksAdded: number;
  linesSkipped: number;
  /** Patches found in the output page. */
  patches: number;
  /** Original ink pixels that survived inside a patch. */
  residue: number;
  /** Ink pixels the patches covered (the denominator of the residue share). */
  patchedInk: number;
  /** Patches leaving more than 20 residual pixels. */
  linesOver20: number;
  /** Largest residue of a single patch. */
  worstResidue: number;
  /** Clean-paper pixels a patch moved into a visible grey. */
  halo: number;
  /** Median drawn size ÷ the size the recognized box implies. */
  sizeRatioMedian: number;
  /** Smallest drawn size ÷ the size the recognized box implies. */
  sizeRatioMin: number;
}

/** Liberation Sans hhea metrics (unitsPerEm 2048) — the face the pipeline embeds. */
const EM_RATIO = (1854 + 434) / 2048;

/**
 * Measure the editable pipeline's output against the ORIGINAL raster.
 *
 * `words` are the recognizer's own boxes for the same raster (they give the size
 * each replacement should have been drawn at); `resultBytes` the pipeline output.
 * Residue excludes rows/columns that are a solid ink run across a whole patch in
 * the original — those are form rules the reconstruction restores on purpose.
 */
export function measureEditable(
  giga: {
    open(bytes: Uint8Array): {
      imageElements(page: number): {
        x: number;
        y: number;
        width: number;
        height: number;
        pixelWidth: number;
        pixelHeight: number;
      }[];
      textElements(page: number): { text: string; x: number; y: number; width: number; height: number; fontSize: number }[];
      renderPageNoText(page: number, scale: number): Uint8Array;
      close(): void;
    };
    decodePng(png: Uint8Array): Raster | null;
  },
  original: Raster,
  resultBytes: Uint8Array,
  page: { height: number },
  words: readonly NativeOcrWord[],
  result: { status: string; wordsAdded: number; masksAdded: number; linesSkipped: number },
  scale: number,
): EditableMetrics {
  const doc = giga.open(resultBytes);
  const images = doc.imageElements(1);
  const runs = doc.textElements(1);
  const background = giga.decodePng(doc.renderPageNoText(1, scale));
  doc.close();
  if (!background) throw new Error('measureEditable: the text-free render could not be decoded');

  const patches = images.filter(
    (image) => image.pixelWidth < original.width || image.pixelHeight < original.height,
  );

  let residue = 0;
  let patchedInk = 0;
  let halo = 0;
  let worstResidue = 0;
  let linesOver20 = 0;
  for (const patch of patches) {
    const x0 = Math.max(0, Math.round(patch.x * scale));
    const x1 = Math.min(original.width, Math.round((patch.x + patch.width) * scale));
    const y0 = Math.max(0, Math.round((page.height - (patch.y + patch.height)) * scale));
    const y1 = Math.min(original.height, Math.round((page.height - patch.y) * scale));
    if (x1 <= x0 || y1 <= y0) continue;

    const ruleRow = new Uint8Array(y1 - y0);
    const ruleColumn = new Uint8Array(x1 - x0);
    for (let y = y0; y < y1; y++) {
      let solid = true;
      for (let x = x0; x < x1 && solid; x++) if (lumaAt(original, x, y) >= 128) solid = false;
      ruleRow[y - y0] = solid ? 1 : 0;
    }
    for (let x = x0; x < x1; x++) {
      let solid = true;
      for (let y = y0; y < y1 && solid; y++) if (lumaAt(original, x, y) >= 128) solid = false;
      ruleColumn[x - x0] = solid ? 1 : 0;
    }

    let patchResidue = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const before = lumaAt(original, x, y);
        const after = lumaAt(background, x, y);
        if (before < 128) {
          patchedInk++;
          if (after < 128 && !ruleRow[y - y0] && !ruleColumn[x - x0]) patchResidue++;
        } else if (before >= 200 && after < 200 && after >= 128) {
          halo++;
        }
      }
    }
    residue += patchResidue;
    if (patchResidue > 20) linesOver20++;
    if (patchResidue > worstResidue) worstResidue = patchResidue;
  }

  const ratios: number[] = [];
  for (const word of words) {
    const implied = word.h / scale / EM_RATIO;
    if (!(implied > 0)) continue;
    const wordX = word.x / scale;
    const wordY = page.height - (word.y + word.h) / scale;
    let best: (typeof runs)[number] | null = null;
    let bestDistance = Infinity;
    for (const run of runs) {
      if (run.text !== word.text) continue;
      const distance = Math.hypot(run.x - wordX, run.y - wordY);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = run;
      }
    }
    if (!best || bestDistance > 20) continue;
    ratios.push(best.fontSize / implied);
  }
  ratios.sort((a, b) => a - b);

  return {
    status: result.status,
    wordsAdded: result.wordsAdded,
    masksAdded: result.masksAdded,
    linesSkipped: result.linesSkipped,
    patches: patches.length,
    residue,
    patchedInk,
    linesOver20,
    worstResidue,
    halo,
    sizeRatioMedian: ratios.length ? ratios[Math.floor(ratios.length / 2)]! : Number.NaN,
    sizeRatioMin: ratios.length ? ratios[0]! : Number.NaN,
  };
}

// ── Generated corpus pages ───────────────────────────────────────────────────
//
// Pages built with the engine's own standard fonts and a few layouts, so the
// orientation corpus is not limited to the documents a machine happens to hold:
// dense paragraphs, monospace, two columns, a numeric table, a ruled form, a
// sparse title page, mixed sizes, long words and short codes.

/** The engine surface the generator needs. */
export interface PageBuilderEngine {
  open(bytes: Uint8Array): {
    addPage(width: number, height: number, after?: number): number;
    deletePage(page: number): boolean;
    addStandardText(
      page: number,
      x: number,
      y: number,
      size: number,
      text: string,
      font?: string,
      rgb?: number,
    ): boolean;
    addRectangle(
      page: number,
      x: number,
      y: number,
      w: number,
      h: number,
      strokeRgb: number | null,
      fillRgb: number | null,
      lineWidth?: number,
      opacity?: number,
    ): boolean;
    save(): Uint8Array;
    close(): void;
  };
  txtToPdf(text: string): Uint8Array;
}

const PARAGRAPH =
  "Le présent acte reproduit les mentions portées au registre de l'état civil de la commune de naissance, " +
  "telles qu'elles figurent dans l'acte original, et atteste que la copie est conforme aux registres conservés " +
  "au service central d'état civil, conformément aux dispositions en vigueur.";

/** Split `text` into lines of at most `width` characters, at word boundaries. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/)) {
    if (current.length === 0) current = word;
    else if (current.length + 1 + word.length <= width) current += " " + word;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

/** A blank A4 page to draw on. */
function blankA4(engine: PageBuilderEngine) {
  const doc = engine.open(engine.txtToPdf(" "));
  doc.addPage(595, 842, 0);
  doc.deletePage(2);
  return doc;
}

/**
 * Build the generated corpus: one page per layout, returned as PDF bytes. Pure
 * with respect to the engine — the caller renders and measures them.
 */
export function buildGeneratedCorpusPages(engine: PageBuilderEngine): { label: string; bytes: Uint8Array }[] {
  const pages: { label: string; bytes: Uint8Array }[] = [];
  const emit = (label: string, draw: (doc: ReturnType<typeof blankA4>) => void): void => {
    const doc = blankA4(engine);
    draw(doc);
    const bytes = doc.save();
    doc.close();
    pages.push({ label, bytes });
  };

  emit("généré : paragraphe dense Helvetica", (doc) => {
    let y = 780;
    for (let i = 0; i < 6; i++) {
      for (const line of wrap(PARAGRAPH, 88)) {
        doc.addStandardText(1, 50, y, 10, line, "Helvetica", 0x000000);
        y -= 16;
      }
      y -= 8;
    }
  });

  emit("généré : paragraphe dense Times", (doc) => {
    let y = 780;
    for (let i = 0; i < 5; i++) {
      for (const line of wrap(PARAGRAPH, 72)) {
        doc.addStandardText(1, 50, y, 12, line, "Times-Roman", 0x000000);
        y -= 18;
      }
      y -= 10;
    }
  });

  emit("généré : monospace Courier", (doc) => {
    let y = 780;
    for (let i = 0; i < 5; i++) {
      for (const line of wrap(PARAGRAPH, 96)) {
        doc.addStandardText(1, 40, y, 9, line, "Courier", 0x000000);
        y -= 13;
      }
      y -= 6;
    }
  });

  emit("généré : deux colonnes", (doc) => {
    const lines = wrap(PARAGRAPH, 46);
    for (let i = 0; i < 22; i++) {
      doc.addStandardText(1, 50, 780 - i * 16, 10, lines[i % lines.length]!, "Helvetica", 0x000000);
      doc.addStandardText(1, 310, 780 - i * 16, 10, lines[(i + 11) % lines.length]!, "Helvetica", 0x000000);
    }
  });

  emit("généré : tableau de nombres", (doc) => {
    for (let row = 0; row < 24; row++) {
      const y = 780 - row * 28;
      for (let column = 0; column < 5; column++) {
        const value = (1234.56 + row * 37.21 + column * 11.1).toFixed(2).replace(".", ",");
        doc.addStandardText(1, 50 + column * 100, y, 11, value, "Helvetica", 0x000000);
      }
      doc.addRectangle(1, 50, y - 8, 495, 0.6, 0x000000, null, 0.6, 1);
    }
  });

  emit("généré : formulaire réglé", (doc) => {
    const labels = ["Nom de famille", "Prénoms", "Date de naissance", "Lieu de naissance", "Nationalité"];
    let y = 780;
    for (let i = 0; i < 15; i++) {
      const label = labels[i % labels.length]!;
      doc.addStandardText(1, 50, y, 11, label, "Helvetica", 0x000000);
      doc.addStandardText(1, 260, y, 11, "valeur enregistrée au registre", "Times-Roman", 0x000000);
      doc.addRectangle(1, 50, y - 8, 495, 0.6, 0x000000, null, 0.6, 1);
      y -= 42;
    }
  });

  emit("généré : page de titre clairsemée", (doc) => {
    doc.addStandardText(1, 120, 620, 28, "COPIE D'ACTE DE NAISSANCE", "Helvetica", 0x000000);
    doc.addStandardText(1, 180, 560, 14, "Service central d'état civil", "Times-Roman", 0x000000);
  });

  emit("généré : tailles mixtes", (doc) => {
    let y = 780;
    for (let section = 0; section < 4; section++) {
      doc.addStandardText(1, 50, y, 18, `Section ${section + 1} — mentions portées au registre`, "Helvetica", 0x000000);
      y -= 26;
      for (const line of wrap(PARAGRAPH, 88).slice(0, 6)) {
        doc.addStandardText(1, 50, y, 10, line, "Helvetica", 0x000000);
        y -= 16;
      }
      y -= 18;
    }
  });

  emit("généré : mots longs", (doc) => {
    const words = [
      "Geburtsurkundenübersetzung",
      "Standesamtsregisterauszug",
      "Personenstandsurkundenabschrift",
      "Geburtenregisterausfertigung",
      "Familienstandsbuchabschrift",
    ];
    let y = 780;
    for (let i = 0; i < 30; i++) {
      doc.addStandardText(1, 50, y, 11, words[i % words.length]!, "Times-Roman", 0x000000);
      y -= 22;
    }
  });

  emit("généré : codes courts", (doc) => {
    let y = 780;
    for (let row = 0; row < 30; row++) {
      const codes = Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(65 + ((row + i) % 26))}${10 + ((row * 3 + i) % 90)}`);
      doc.addStandardText(1, 50, y, 10, codes.join(" "), "Courier", 0x000000);
      y -= 22;
    }
  });

  return pages;
}

/**
 * Recorded baseline of the orientation corpus.
 *
 * These rows are the measurements the two fallback thresholds were chosen on:
 * 11 real documents (a scanned birth certificate, a payslip, a RIB, an insurance
 * form, a permit, a pitch deck, a guide, an enrolment dossier, and three
 * administrative forms) plus 10 generated pages (dense paragraphs in three
 * faces, two columns, a numeric table, a ruled form, a sparse title page, mixed
 * sizes, long words, short codes), each read in the four orientations.
 *
 * The rows hold only aggregates — never document content — and the labels are
 * anonymised. `ocr-orientation-baseline.test.ts` replays the fallback rule
 * against them offline, so a regression of the rule is visible in CI without the
 * OCR service; `ocr-orientation-corpus.test.ts` re-measures them for real when
 * `OCR_MEASURE_CORPUS` points at a directory.
 */
export interface BaselineRow {
  /** Anonymised page label (`réel-01`, `généré-03`, …). */
  page: string;
  /** Orientation the raster was read in; 0 is the correct frame. */
  rotation: 0 | 90 | 180 | 270;
  /** Words the recognizer returned. */
  words: number;
  /** Characters the recognizer returned (whitespace trimmed). */
  characters: number;
  /** Mean recognizer confidence. */
  meanConfidence: number;
}

/** The 11 real documents, read at 0° / 90° / 180° / 270°. */
export const REAL_BASELINE: readonly BaselineRow[] = [
  { page: 'réel-01', rotation: 0, words: 38, characters: 1571, meanConfidence: 0.96 },
  { page: 'réel-01', rotation: 90, words: 20, characters: 29, meanConfidence: 0.814 },
  { page: 'réel-01', rotation: 180, words: 36, characters: 1382, meanConfidence: 0.836 },
  { page: 'réel-01', rotation: 270, words: 28, characters: 32, meanConfidence: 0.725 },
  { page: 'réel-02', rotation: 0, words: 201, characters: 1395, meanConfidence: 0.913 },
  { page: 'réel-02', rotation: 90, words: 113, characters: 204, meanConfidence: 0.783 },
  { page: 'réel-02', rotation: 180, words: 199, characters: 1312, meanConfidence: 0.831 },
  { page: 'réel-02', rotation: 270, words: 129, characters: 208, meanConfidence: 0.793 },
  { page: 'réel-03', rotation: 0, words: 50, characters: 761, meanConfidence: 0.985 },
  { page: 'réel-03', rotation: 90, words: 27, characters: 27, meanConfidence: 0.744 },
  { page: 'réel-03', rotation: 180, words: 50, characters: 672, meanConfidence: 0.766 },
  { page: 'réel-03', rotation: 270, words: 25, characters: 28, meanConfidence: 0.733 },
  { page: 'réel-04', rotation: 0, words: 104, characters: 2925, meanConfidence: 0.954 },
  { page: 'réel-04', rotation: 90, words: 89, characters: 102, meanConfidence: 0.812 },
  { page: 'réel-04', rotation: 180, words: 98, characters: 2619, meanConfidence: 0.756 },
  { page: 'réel-04', rotation: 270, words: 53, characters: 57, meanConfidence: 0.794 },
  { page: 'réel-05', rotation: 0, words: 37, characters: 2330, meanConfidence: 0.966 },
  { page: 'réel-05', rotation: 90, words: 28, characters: 30, meanConfidence: 0.756 },
  { page: 'réel-05', rotation: 180, words: 36, characters: 2103, meanConfidence: 0.753 },
  { page: 'réel-05', rotation: 270, words: 21, characters: 23, meanConfidence: 0.808 },
  { page: 'réel-06', rotation: 0, words: 5, characters: 124, meanConfidence: 0.986 },
  { page: 'réel-06', rotation: 90, words: 3, characters: 3, meanConfidence: 0.873 },
  { page: 'réel-06', rotation: 180, words: 5, characters: 114, meanConfidence: 0.809 },
  { page: 'réel-06', rotation: 270, words: 2, characters: 2, meanConfidence: 0.759 },
  { page: 'réel-07', rotation: 0, words: 8, characters: 431, meanConfidence: 0.988 },
  { page: 'réel-07', rotation: 90, words: 4, characters: 4, meanConfidence: 0.787 },
  { page: 'réel-07', rotation: 180, words: 8, characters: 414, meanConfidence: 0.787 },
  { page: 'réel-07', rotation: 270, words: 11, characters: 11, meanConfidence: 0.834 },
  { page: 'réel-08', rotation: 0, words: 27, characters: 132, meanConfidence: 0.884 },
  { page: 'réel-08', rotation: 90, words: 11, characters: 17, meanConfidence: 0.766 },
  { page: 'réel-08', rotation: 180, words: 23, characters: 124, meanConfidence: 0.79 },
  { page: 'réel-08', rotation: 270, words: 17, characters: 28, meanConfidence: 0.79 },
  { page: 'réel-09', rotation: 0, words: 9, characters: 257, meanConfidence: 0.988 },
  { page: 'réel-09', rotation: 90, words: 2, characters: 2, meanConfidence: 0.685 },
  { page: 'réel-09', rotation: 180, words: 9, characters: 221, meanConfidence: 0.752 },
  { page: 'réel-09', rotation: 270, words: 1, characters: 1, meanConfidence: 0.701 },
  { page: 'réel-10', rotation: 0, words: 88, characters: 3651, meanConfidence: 0.951 },
  { page: 'réel-10', rotation: 90, words: 72, characters: 87, meanConfidence: 0.757 },
  { page: 'réel-10', rotation: 180, words: 86, characters: 3066, meanConfidence: 0.723 },
  { page: 'réel-10', rotation: 270, words: 91, characters: 97, meanConfidence: 0.782 },
  { page: 'réel-11', rotation: 0, words: 51, characters: 1021, meanConfidence: 0.927 },
  { page: 'réel-11', rotation: 90, words: 23, characters: 23, meanConfidence: 0.706 },
  { page: 'réel-11', rotation: 180, words: 50, characters: 1050, meanConfidence: 0.875 },
  { page: 'réel-11', rotation: 270, words: 26, characters: 31, meanConfidence: 0.73 },
];

/**
 * The 10 generated pages, read at 0° / 90° / 180° / 270°.
 *
 * Labels:
 *   généré-01 — généré : paragraphe dense Helvetica
 *   généré-02 — généré : paragraphe dense Times
 *   généré-03 — généré : monospace Courier
 *   généré-04 — généré : deux colonnes
 *   généré-05 — généré : tableau de nombres
 *   généré-06 — généré : formulaire réglé
 *   généré-07 — généré : page de titre clairsemée
 *   généré-08 — généré : tailles mixtes
 *   généré-09 — généré : mots longs
 *   généré-10 — généré : codes courts
 */
export const GENERATED_BASELINE: readonly BaselineRow[] = [
  {"page": "généré-01", "rotation": 0, "words": 24, "characters": 1690, "meanConfidence": 0.982125},
  {"page": "généré-01", "rotation": 90, "words": 4, "characters": 4, "meanConfidence": 0.658875},
  {"page": "généré-01", "rotation": 180, "words": 24, "characters": 1459, "meanConfidence": 0.685158},
  {"page": "généré-01", "rotation": 270, "words": 0, "characters": 0, "meanConfidence": 0},
  {"page": "généré-02", "rotation": 0, "words": 25, "characters": 1400, "meanConfidence": 0.98598},
  {"page": "généré-02", "rotation": 90, "words": 6, "characters": 6, "meanConfidence": 0.833583},
  {"page": "généré-02", "rotation": 180, "words": 25, "characters": 1110, "meanConfidence": 0.638552},
  {"page": "généré-02", "rotation": 270, "words": 7, "characters": 7, "meanConfidence": 0.658243},
  {"page": "généré-03", "rotation": 0, "words": 20, "characters": 1415, "meanConfidence": 0.981915},
  {"page": "généré-03", "rotation": 90, "words": 5, "characters": 5, "meanConfidence": 0.63896},
  {"page": "généré-03", "rotation": 180, "words": 20, "characters": 1395, "meanConfidence": 0.79311},
  {"page": "généré-03", "rotation": 270, "words": 5, "characters": 5, "meanConfidence": 0.689},
  {"page": "généré-04", "rotation": 0, "words": 44, "characters": 1763, "meanConfidence": 0.98403},
  {"page": "généré-04", "rotation": 90, "words": 0, "characters": 0, "meanConfidence": 0},
  {"page": "généré-04", "rotation": 180, "words": 44, "characters": 1550, "meanConfidence": 0.682668},
  {"page": "généré-04", "rotation": 270, "words": 2, "characters": 2, "meanConfidence": 0.6806},
  {"page": "généré-05", "rotation": 0, "words": 120, "characters": 840, "meanConfidence": 0.995836},
  {"page": "généré-05", "rotation": 90, "words": 93, "characters": 93, "meanConfidence": 0.763475},
  {"page": "généré-05", "rotation": 180, "words": 120, "characters": 796, "meanConfidence": 0.748522},
  {"page": "généré-05", "rotation": 270, "words": 9, "characters": 9, "meanConfidence": 0.770911},
  {"page": "généré-06", "rotation": 0, "words": 30, "characters": 648, "meanConfidence": 0.987807},
  {"page": "généré-06", "rotation": 90, "words": 8, "characters": 8, "meanConfidence": 0.714263},
  {"page": "généré-06", "rotation": 180, "words": 30, "characters": 555, "meanConfidence": 0.66463},
  {"page": "généré-06", "rotation": 270, "words": 9, "characters": 9, "meanConfidence": 0.6535},
  {"page": "généré-07", "rotation": 0, "words": 2, "characters": 53, "meanConfidence": 0.98705},
  {"page": "généré-07", "rotation": 90, "words": 1, "characters": 1, "meanConfidence": 0.5616},
  {"page": "généré-07", "rotation": 180, "words": 2, "characters": 44, "meanConfidence": 0.78045},
  {"page": "généré-07", "rotation": 270, "words": 1, "characters": 1, "meanConfidence": 0.6394},
  {"page": "généré-08", "rotation": 0, "words": 20, "characters": 1287, "meanConfidence": 0.98125},
  {"page": "généré-08", "rotation": 90, "words": 4, "characters": 4, "meanConfidence": 0.683675},
  {"page": "généré-08", "rotation": 180, "words": 20, "characters": 1135, "meanConfidence": 0.68941},
  {"page": "généré-08", "rotation": 270, "words": 1, "characters": 1, "meanConfidence": 0.5186},
  {"page": "généré-09", "rotation": 0, "words": 30, "characters": 822, "meanConfidence": 0.995503},
  {"page": "généré-09", "rotation": 90, "words": 40, "characters": 44, "meanConfidence": 0.794815},
  {"page": "généré-09", "rotation": 180, "words": 30, "characters": 731, "meanConfidence": 0.64011},
  {"page": "généré-09", "rotation": 270, "words": 5, "characters": 5, "meanConfidence": 0.85968},
  {"page": "généré-10", "rotation": 0, "words": 30, "characters": 1409, "meanConfidence": 0.980553},
  {"page": "généré-10", "rotation": 90, "words": 69, "characters": 72, "meanConfidence": 0.765064},
  {"page": "généré-10", "rotation": 180, "words": 30, "characters": 1405, "meanConfidence": 0.906823},
  {"page": "généré-10", "rotation": 270, "words": 139, "characters": 142, "meanConfidence": 0.776588},
];

/**
 * Conversion Office ↔ PDF via le moteur WASM `@qrcommunication/gigapdf-lib`.
 *
 * La conversion est faite entièrement en WebAssembly (zéro-dépendance,
 * déterministe, sûr pour les appels parallèles) : plus aucun binaire système,
 * plus aucun répertoire temporaire, plus aucune dépendance tierce.
 *
 * Note historique : ce module remplaçait un ancien chemin LibreOffice headless
 * (`soffice`) ; ce binaire n'est plus requis ni utilisé.
 */

import { getEngine } from '../wasm';

// ── Tables de formats ─────────────────────────────────────────────────────────

/**
 * Formats bureautiques acceptés en entrée pour la conversion Office → PDF.
 * Le moteur les auto-détecte par magic bytes :
 *  - OOXML (ZIP)            : docx, xlsx, pptx
 *  - Office 97-2003 (OLE2)  : doc, xls, ppt
 *  - OpenDocument (ZIP)     : odt, ods, odp
 */
export const OFFICE_IMPORT_FORMATS = [
  'docx',
  'xlsx',
  'pptx',
  'doc',
  'xls',
  'ppt',
  'odt',
  'ods',
  'odp',
] as const;

export type OfficeImportFormat = (typeof OFFICE_IMPORT_FORMATS)[number];

/** Garde de type pure : `value` est-il un format d'import Office supporté ? */
export function isOfficeImportFormat(value: string): value is OfficeImportFormat {
  return (OFFICE_IMPORT_FORMATS as readonly string[]).includes(value);
}

/**
 * Formats cibles supportés par {@link convertPdfToOffice}.
 * `xlsx` figure dans la signature pour compat d'appel mais rejette toujours
 * (un PDF n'est pas un tableur) — utiliser `convertPdfToXlsx` à la place.
 */
export const PDF_EXPORT_FORMATS = ['docx', 'xlsx', 'pptx', 'odt', 'odp'] as const;

export type PdfExportFormat = (typeof PDF_EXPORT_FORMATS)[number];

/** Garde de type pure : `value` est-il un format d'export PDF → Office supporté ? */
export function isPdfExportFormat(value: string): value is PdfExportFormat {
  return (PDF_EXPORT_FORMATS as readonly string[]).includes(value);
}

// ── Erreur dédiée ──────────────────────────────────────────────────────────────

/** Levée quand la conversion Office ↔ PDF échoue (contenu illisible, format cible non supporté). */
export class OfficeConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfficeConversionError';
  }
}

// ── API publique ──────────────────────────────────────────────────────────────

/**
 * Convertit un fichier Office en PDF via le moteur WASM. Le format source est
 * auto-détecté ; `sourceFormat` n'est gardé que pour les messages d'erreur et
 * la compatibilité de signature.
 *
 * @throws {OfficeConversionError} si le contenu est non reconnu ou vide
 */
export async function convertOfficeToPdf(
  buffer: Uint8Array,
  sourceFormat: OfficeImportFormat,
): Promise<Uint8Array> {
  const giga = await getEngine();
  let pdf: Uint8Array;
  try {
    pdf = giga.officeToPdf(buffer);
  } catch (err) {
    // Un piège du moteur (`RuntimeError: unreachable` — pile/mémoire WASM
    // épuisée sur un document gigantesque) doit rester une erreur MÉTIER
    // exploitable (HTTP 422 côté route), pas une 500 opaque.
    throw new OfficeConversionError(
      `could not convert ${sourceFormat} document to PDF: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  if (pdf.length === 0) {
    throw new OfficeConversionError(
      `could not convert ${sourceFormat} document to PDF (unrecognized or empty content)`,
    );
  }
  return pdf;
}

/** Mise en page d'un export PDF → Office. */
export type OfficeExportLayout = 'fixed' | 'flow';

/** Résultat d'un export PDF → Office, avec la mise en page réellement appliquée. */
export interface OfficeExportResult {
  bytes: Uint8Array;
  layout: OfficeExportLayout;
}

/**
 * Les exports à mise en page fixe du moteur (`toDocxFixed`, …). Absents d'un
 * moteur antérieur : l'appelant retombe alors sur l'export fluide plutôt que
 * d'échouer.
 */
interface FixedCapableDoc {
  toDocxFixed?: () => Uint8Array;
  toPptxFixed?: () => Uint8Array;
  toOdtFixed?: () => Uint8Array;
  toOdpFixed?: () => Uint8Array;
}

/**
 * Convertit un PDF en fichier Office en choisisant la mise en page.
 *
 *  - `fixed` — mise en page exacte : le fond graphique de chaque page est
 *    reproduit tel quel et chaque fragment de texte est posé à sa boîte, ce qui
 *    rend le document identique à la source (mesuré : 100 % des mots à moins de
 *    2 pt, une page par page source) ;
 *  - `flow` — document fluide : paragraphes, titres, listes et tableaux
 *    reconstruits, plus faciles à réécrire mais sans garantie de position.
 *
 * `fixed` ne retombe JAMAIS sur `flow` : si le moteur n'expose pas l'export
 * fixe du format demandé, l'appel échoue au lieu de servir un document qui ne
 * respecte pas la page. Le `layout` renvoyé dit lequel a réellement été
 * appliqué.
 *
 * @throws {OfficeConversionError} si le PDF est illisible ou le format cible
 *                                  n'est pas supporté
 */
export async function convertPdfToOfficeWithLayout(
  buffer: Uint8Array,
  targetFormat: PdfExportFormat,
  layout: OfficeExportLayout,
): Promise<OfficeExportResult> {
  if (targetFormat === 'xlsx') {
    throw new OfficeConversionError(
      'PDF → XLSX is not supported here: a PDF is not a spreadsheet. ' +
        'Use convertPdfToXlsx (table reconstruction) instead.',
    );
  }
  const giga = await getEngine();
  let doc;
  try {
    doc = giga.open(buffer);
  } catch {
    throw new OfficeConversionError('could not parse the source PDF');
  }
  try {
    if (layout === 'fixed') {
      const fixed = doc as unknown as FixedCapableDoc;
      const method =
        targetFormat === 'docx'
          ? fixed.toDocxFixed
          : targetFormat === 'pptx'
            ? fixed.toPptxFixed
            : targetFormat === 'odt'
              ? fixed.toOdtFixed
              : fixed.toOdpFixed;
      if (typeof method !== 'function') {
        // Never serve a flowing document when an exact layout was asked for:
        // that is the silent downgrade this export exists to remove.
        throw new OfficeConversionError(
          `exact layout is not available for ${targetFormat} in this engine version`,
        );
      }
      const bytes = method.call(fixed);
      if (bytes.length === 0) {
        throw new OfficeConversionError(`exact layout export produced no ${targetFormat} bytes`);
      }
      return { bytes, layout: 'fixed' };
    }
    const bytes =
      targetFormat === 'docx'
        ? doc.toDocx()
        : targetFormat === 'pptx'
          ? doc.toPptx()
          : targetFormat === 'odt'
            ? doc.toOdt()
            : doc.toOdp();
    return { bytes, layout: 'flow' };
  } finally {
    doc.close();
  }
}

/**
 * Convertit un PDF en fichier Office éditable (vrais éléments : texte positionné,
 * images ré-embarquées — pas une image de page).
 *
 *  - `docx` → Word OOXML
 *  - `pptx` → PowerPoint OOXML
 *  - `odt`  → OpenDocument Text
 *  - `odp`  → OpenDocument Presentation
 *  - `xlsx` → rejeté (utiliser `convertPdfToXlsx`)
 *
 * @throws {OfficeConversionError} si le PDF est illisible ou le format cible
 *                                  n'est pas supporté
 */
export async function convertPdfToOffice(
  buffer: Uint8Array,
  targetFormat: PdfExportFormat,
): Promise<Uint8Array> {
  if (targetFormat === 'xlsx') {
    throw new OfficeConversionError(
      'PDF → XLSX is not supported here: a PDF is not a spreadsheet. ' +
        'Use convertPdfToXlsx (table reconstruction) instead.',
    );
  }
  const giga = await getEngine();
  let doc;
  try {
    doc = giga.open(buffer);
  } catch {
    throw new OfficeConversionError('could not parse the source PDF');
  }
  try {
    switch (targetFormat) {
      case 'docx':
        return doc.toDocx();
      case 'pptx':
        return doc.toPptx();
      case 'odt':
        return doc.toOdt();
      case 'odp':
        return doc.toOdp();
    }
  } finally {
    doc.close();
  }
}

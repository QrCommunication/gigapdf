/**
 * ocr-line-ink.ts
 *
 * Mesure de l'étendue RÉELLE de l'encre autour d'une ligne OCR.
 *
 * Les boîtes OCR (les runs Tr3 invisibles posés par la reconnaissance) sont des
 * approximations : sur un vrai scan, les glyphes débordent (graisses, ascendantes,
 * bruit de papier, léger décalage de la reconnaissance). Le patch moteur
 * (`raster_patch`) ne remplit que le quadrilatère qu'on lui demande — tout pixel
 * hors de ce quadrilatère garde l'image d'origine. Sans mesure de l'encre, les
 * glyphes scannés restent donc visibles autour du texte de remplacement : c'est
 * l'effet « ça duplique au lieu de remplacer ».
 *
 * Ce module est PUR : il travaille sur un buffer RGBA déjà lu, pour rester
 * testable sans canvas ni DOM. L'appelant (editor-canvas) lit la région une
 * seule fois avec `getImageData` puis passe le buffer ici.
 */

import type { Bounds, Element } from "@giga-pdf/types";
import { isOcrInvisibleRun } from "./ocr-line";

/** Débordement d'encre, en points, au-delà d'une bbox (jamais négatif). */
export interface InkOverflow {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface InkOverflowRegion {
  /** Dimensions du buffer, en pixels device. */
  widthPx: number;
  heightPx: number;
  /** Position scène (points) du coin haut-gauche du buffer. */
  originX: number;
  originY: number;
  /** Pixels device par point. */
  scale: number;
}

export interface InkOverflowOptions {
  /** Couleur de fond locale (échantillonnée autour de la ligne). */
  background: readonly [number, number, number];
  /**
   * Contraste minimal (somme des écarts absolus par canal) pour qu'un pixel
   * compte comme encre. 60 ≈ un gris nettement plus sombre que le papier.
   */
  contrastThreshold?: number;
  /** Plafond de l'extension, en points (défaut 6). */
  maxPad?: number;
}

const DEFAULT_CONTRAST_THRESHOLD = 60;
const DEFAULT_MAX_PAD = 6;

/** Débordement nul — forme de repli quand aucune encre n'est mesurable. */
export const NO_INK_OVERFLOW: InkOverflow = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
};

/**
 * Mesure jusqu'où l'encre déborde de `bounds` dans le buffer fourni.
 *
 * Le buffer doit couvrir `bounds` étendu de `maxPad` au maximum : les pixels
 * hors du buffer sont simplement ignorés. Les pixels transparents (hors page)
 * ne comptent jamais comme encre.
 */
export function measureInkOverflow(
  rgba: Uint8ClampedArray | Uint8Array,
  region: InkOverflowRegion,
  bounds: Bounds,
  options: InkOverflowOptions,
): InkOverflow {
  const threshold = options.contrastThreshold ?? DEFAULT_CONTRAST_THRESHOLD;
  const maxPad = options.maxPad ?? DEFAULT_MAX_PAD;
  const [bgR, bgG, bgB] = options.background;
  const { widthPx, heightPx, originX, originY, scale } = region;
  if (widthPx <= 0 || heightPx <= 0 || scale <= 0) return { ...NO_INK_OVERFLOW };
  if (rgba.length < widthPx * heightPx * 4) return { ...NO_INK_OVERFLOW };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let py = 0; py < heightPx; py += 1) {
    const rowOffset = py * widthPx * 4;
    for (let px = 0; px < widthPx; px += 1) {
      const offset = rowOffset + px * 4;
      if (rgba[offset + 3]! < 250) continue; // hors page / non peint
      const contrast =
        Math.abs(rgba[offset]! - bgR) +
        Math.abs(rgba[offset + 1]! - bgG) +
        Math.abs(rgba[offset + 2]! - bgB);
      if (contrast < threshold) continue;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }

  if (minX === Infinity) return { ...NO_INK_OVERFLOW };

  const inkLeft = originX + minX / scale;
  const inkTop = originY + minY / scale;
  const inkRight = originX + (maxX + 1) / scale;
  const inkBottom = originY + (maxY + 1) / scale;

  const clamp = (value: number): number =>
    Math.min(Math.max(value, 0), maxPad);

  return {
    left: clamp(bounds.x - inkLeft),
    top: clamp(bounds.y - inkTop),
    right: clamp(inkRight - (bounds.x + bounds.width)),
    bottom: clamp(inkBottom - (bounds.y + bounds.height)),
  };
}

/**
 * Plafonne le débordement vertical pour qu'il n'atteigne jamais l'encre d'une
 * ligne voisine : la bande OCR au-dessus et au-dessous est connue par les runs,
 * on s'arrête donc au MILIEU de l'interligne.
 */
export function clampInkOverflowToNeighbours(
  overflow: InkOverflow,
  bounds: Bounds,
  neighbours: { above?: Bounds | null; below?: Bounds | null },
): InkOverflow {
  const top = neighbours.above
    ? Math.min(
        overflow.top,
        Math.max(0, (bounds.y - (neighbours.above.y + neighbours.above.height)) / 2),
      )
    : overflow.top;
  const bottom = neighbours.below
    ? Math.min(
        overflow.bottom,
        Math.max(0, (neighbours.below.y - (bounds.y + bounds.height)) / 2),
      )
    : overflow.bottom;
  return { ...overflow, top, bottom };
}

/**
 * Bandes des lignes OCR voisines (au-dessus / au-dessous), pour plafonner
 * l'extension verticale du masque : le patch moteur re-synthétise le fond à
 * partir des pixels JUSTE HORS du quadrilatère — y mordre l'encre d'une ligne
 * voisine l'étalerait dans le patch.
 *
 * Les runs invisibles sont regroupés en bandes par recouvrement vertical
 * (≥ 50 % de la plus petite hauteur), puis on renvoie l'union de la bande la
 * plus proche au-dessus et de la plus proche au-dessous.
 */
export function findNeighbourBands(
  elements: readonly Element[],
  lineBounds: Bounds,
): { above: Bounds | null; below: Bounds | null } {
  const runs = elements.filter(isOcrInvisibleRun);
  const bands: Bounds[] = [];
  for (const run of runs) {
    const bounds = run.bounds;
    const existing = bands.find((band) => {
      const overlap =
        Math.min(band.y + band.height, bounds.y + bounds.height) -
        Math.max(band.y, bounds.y);
      return overlap >= 0.5 * Math.min(band.height, bounds.height);
    });
    if (!existing) {
      bands.push({ ...bounds });
      continue;
    }
    const right = Math.max(existing.x + existing.width, bounds.x + bounds.width);
    const bottom = Math.max(existing.y + existing.height, bounds.y + bounds.height);
    existing.x = Math.min(existing.x, bounds.x);
    existing.y = Math.min(existing.y, bounds.y);
    existing.width = right - existing.x;
    existing.height = bottom - existing.y;
  }

  const lineTop = lineBounds.y;
  const lineBottom = lineBounds.y + lineBounds.height;
  let above: Bounds | null = null;
  let below: Bounds | null = null;
  for (const band of bands) {
    const bandBottom = band.y + band.height;
    const bandTop = band.y;
    if (bandBottom <= lineTop + 0.5) {
      if (!above || bandBottom > above.y + above.height) above = band;
      continue;
    }
    if (bandTop >= lineBottom - 0.5) {
      if (!below || bandTop < below.y) below = band;
    }
  }
  return { above, below };
}

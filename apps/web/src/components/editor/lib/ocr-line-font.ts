import { OCR_LINE_FONT_FAMILY } from "./ocr-line";

type OcrFontWeight = "normal" | "bold";
type OcrFontStyle = "normal" | "italic";

const FONT_BASES: Record<string, string> = {
  "LiberationSans-Regular": "LiberationSans",
  "LiberationSerif-Regular": "LiberationSerif",
  "LiberationMono-Regular": "LiberationMono",
  "CourierPrime-Regular": "CourierPrime",
};

const pending = new Map<string, Promise<boolean>>();

function normalizeFamily(family: string): string {
  return family.trim().replace(/^["']+|["']+$/g, "");
}

function alreadyRegistered(
  family: string,
  weight: OcrFontWeight,
  style: OcrFontStyle,
): boolean {
  const fonts = document.fonts;
  if (!fonts || typeof fonts.forEach !== "function") return false;
  let found = false;
  fonts.forEach((face) => {
    if (
      face.status === "loaded" &&
      normalizeFamily(face.family) === family &&
      (face.weight || "normal") === weight &&
      (face.style || "normal") === style
    ) {
      found = true;
    }
  });
  return found;
}

function assetName(
  family: string,
  weight: OcrFontWeight,
  style: OcrFontStyle,
): string | null {
  const base = FONT_BASES[family];
  if (!base) return null;
  const variant =
    weight === "bold" && style === "italic"
      ? "BoldItalic"
      : weight === "bold"
        ? "Bold"
        : style === "italic"
          ? "Italic"
          : "Regular";
  return `${base}-${variant}.ttf`;
}

export function ensureOcrLineFontLoaded(
  family = OCR_LINE_FONT_FAMILY,
  weight: OcrFontWeight = "normal",
  style: OcrFontStyle = "normal",
): Promise<boolean> {
  const key = `${family}:${weight}:${style}`;
  const existing = pending.get(key);
  if (existing) return existing;
  if (
    typeof document === "undefined" ||
    typeof FontFace === "undefined" ||
    !document.fonts
  ) {
    return Promise.resolve(false);
  }
  if (alreadyRegistered(family, weight, style)) return Promise.resolve(true);
  const asset = assetName(family, weight, style);
  if (!asset) return Promise.resolve(false);

  const attempt = (async (): Promise<boolean> => {
    const response = await fetch(`/fonts/${asset}`);
    if (!response.ok) {
      throw new Error(`OCR font asset failed (HTTP ${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    const face = new FontFace(family, bytes, { weight, style });
    await face.load();
    document.fonts.add(face);
    return true;
  })();

  const tracked = attempt.then(
    (ok) => ok,
    () => {
      pending.delete(key);
      return false;
    },
  );
  pending.set(key, tracked);
  return tracked;
}

/** @internal Tests uniquement : purge le cache module-level (isolation). */
export function __resetOcrLineFontForTests(): void {
  pending.clear();
}

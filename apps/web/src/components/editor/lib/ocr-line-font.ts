/**
 * ocr-line-font.ts
 *
 * Browser FontFace registration for the OCR line edit session preview.
 *
 * The session IText (and the baked replacement run) uses
 * `OCR_LINE_FONT_FAMILY` = "LiberationSans-Regular" — the SAME bundled face
 * the engine embeds at bake time (`pdf-engine/utils/bundled-fonts`). Without
 * a registered browser FontFace the canvas measures and paints the preview
 * with a serif fallback, so the on-screen width diverges from the baked
 * Liberation Sans metrics (mask too short, glyph overlap).
 *
 * The TTF is served as a static asset (`public/fonts/`, copied from
 * `packages/pdf-engine/fonts/` — keep the two in sync). Loading is cached
 * module-level: one fetch + one FontFace per page lifetime, concurrent
 * callers share the promise, and a failed attempt is purged so a later
 * double-click retries. Never rejects — resolves `false` when the face
 * cannot be made available (the caller refuses the edit honestly).
 */

import { OCR_LINE_FONT_FAMILY } from "./ocr-line";

/** Static asset URL (CSP font-src/connect-src 'self' covers it). */
const OCR_LINE_FONT_URL = "/fonts/LiberationSans-Regular.ttf";

let pending: Promise<boolean> | null = null;

function normalizeFamily(family: string): string {
  return family.trim().replace(/^["']+|["']+$/g, "");
}

/** Whether a LOADED face for the session family is already registered. */
function alreadyRegistered(): boolean {
  const fonts = document.fonts;
  if (!fonts || typeof fonts.forEach !== "function") return false;
  let found = false;
  fonts.forEach((face) => {
    if (
      face.status === "loaded" &&
      normalizeFamily(face.family) === OCR_LINE_FONT_FAMILY
    ) {
      found = true;
    }
  });
  return found;
}

/**
 * Resolve `true` once a real `LiberationSans-Regular` FontFace (identical
 * metrics to the baked face) is registered in `document.fonts`, `false` when
 * it cannot be loaded (no DOM/FontFace API, asset unreachable, bad font).
 */
export function ensureOcrLineFontLoaded(): Promise<boolean> {
  if (pending) return pending;
  if (
    typeof document === "undefined" ||
    typeof FontFace === "undefined" ||
    !document.fonts
  ) {
    return Promise.resolve(false);
  }
  if (alreadyRegistered()) return Promise.resolve(true);

  const attempt = (async (): Promise<boolean> => {
    const response = await fetch(OCR_LINE_FONT_URL);
    if (!response.ok) {
      throw new Error(`OCR font asset failed (HTTP ${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    const face = new FontFace(OCR_LINE_FONT_FAMILY, bytes);
    await face.load();
    document.fonts.add(face);
    return true;
  })();

  pending = attempt.then(
    (ok) => ok,
    () => {
      // Purge the failure so the next edit attempt retries the load.
      pending = null;
      return false;
    },
  );
  return pending;
}

/** @internal Tests uniquement : purge le cache module-level (isolation). */
export function __resetOcrLineFontForTests(): void {
  pending = null;
}
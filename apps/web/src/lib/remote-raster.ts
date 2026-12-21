/**
 * remote-raster.ts
 *
 * Décision « raster serveur » : quand le binaire PDF est trop volumineux pour
 * être téléchargé par le navigateur (scans de plusieurs centaines de Mo), le
 * fond de page est rendu page par page par le serveur et le binaire n'est
 * chargé qu'à la première sauvegarde.
 */

/** Seuil par défaut : 100 Mo. */
export const DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES = 100 * 1024 * 1024;

/** Seuil effectif (octets) — surchargeable par `NEXT_PUBLIC_REMOTE_RASTER_THRESHOLD_BYTES`. */
export function remoteRasterThresholdBytes(
  raw: string | undefined = process.env.NEXT_PUBLIC_REMOTE_RASTER_THRESHOLD_BYTES,
): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES;
}

/**
 * Faut-il rendre le fond de page côté serveur ?
 *
 * La vue continue garde le binaire local (ses pages inactives rasterisent
 * depuis le pool de pages) : le mode distant y est désactivé.
 */
export function shouldUseRemoteRaster(
  sizeBytes: number | null | undefined,
  isContinuous: boolean,
  thresholdBytes: number = remoteRasterThresholdBytes(),
): boolean {
  if (isContinuous) return false;
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return false;
  }
  return sizeBytes > thresholdBytes;
}

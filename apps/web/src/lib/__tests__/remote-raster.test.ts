import { describe, expect, it } from "vitest";
import {
  DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES,
  remoteRasterThresholdBytes,
  shouldUseRemoteRaster,
} from "../remote-raster";

describe("remoteRasterThresholdBytes", () => {
  it("falls back to 100 MB on an unusable value", () => {
    expect(remoteRasterThresholdBytes(undefined)).toBe(
      DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES,
    );
    expect(remoteRasterThresholdBytes("not-a-number")).toBe(
      DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES,
    );
    expect(remoteRasterThresholdBytes("0")).toBe(
      DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES,
    );
    expect(remoteRasterThresholdBytes("-5")).toBe(
      DEFAULT_REMOTE_RASTER_THRESHOLD_BYTES,
    );
  });

  it("honours a positive override", () => {
    expect(remoteRasterThresholdBytes("1048576")).toBe(1_048_576);
  });
});

describe("shouldUseRemoteRaster", () => {
  const threshold = 100 * 1024 * 1024;

  it("enables the server raster above the threshold, single-page view", () => {
    expect(shouldUseRemoteRaster(threshold + 1, false, threshold)).toBe(true);
  });

  it("stays local at or below the threshold", () => {
    expect(shouldUseRemoteRaster(threshold, false, threshold)).toBe(false);
    expect(shouldUseRemoteRaster(1024, false, threshold)).toBe(false);
  });

  it("never enables it in the continuous view", () => {
    expect(shouldUseRemoteRaster(threshold + 1, true, threshold)).toBe(false);
  });

  it("stays local when the size is unknown", () => {
    expect(shouldUseRemoteRaster(null, false, threshold)).toBe(false);
    expect(shouldUseRemoteRaster(undefined, false, threshold)).toBe(false);
    expect(shouldUseRemoteRaster(0, false, threshold)).toBe(false);
    expect(shouldUseRemoteRaster(Number.NaN, false, threshold)).toBe(false);
  });
});

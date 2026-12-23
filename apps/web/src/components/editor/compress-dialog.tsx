"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import React, { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { X, Loader2, Minimize2 } from "lucide-react";
import { useCompressPdf, downloadBlob } from "@giga-pdf/api";
import { formatBytes } from "@/lib/utils";

export interface CompressDialogProps {
  open: boolean;
  onClose: () => void;
  currentFile: File | null;
  /** Suggested filename for the resulting download. */
  baseFilename?: string;
  /**
   * Called with the compressed PDF when the user chooses to apply the
   * compression to the current document (instead of downloading a copy).
   * When omitted, the dialog falls back to download-only behaviour.
   */
  onApplied?: (blob: Blob) => void;
}

/** What to do with the compressed PDF once produced. */
type OutputMode = "apply" | "download";

/**
 * How to serialise the output:
 *   standard  — default recompression pipeline (maximum size reduction)
 *   optimize  — compact object streams + xref stream (ISO 32000)
 *   linearize — linearized / Fast Web View (progressive web rendering)
 */
type StructureMode = "standard" | "optimize" | "linearize";

/** %PDF header banner for the optimized / linearized output. */
type PdfVersion = "1.7" | "2.0";

/**
 * Before/after sizes keep two fraction digits so a small gain stays visible
 * (1.23 MB → 1.21 MB would otherwise read "1.2 MB → 1.2 MB").
 */
const COMPARISON_FRACTION_DIGITS = 2;

/**
 * CompressDialog — run the dedicated compression pipeline (re-serialisation:
 * Flate-compressed streams + object/xref streams — no garbage-collection pass)
 * on the current PDF and either swap the live document with the compressed
 * binary or download a compressed copy. Mirrors the WatermarkDialog
 * apply/download pattern.
 */
export function CompressDialog({
  open,
  onClose,
  currentFile,
  baseFilename = "document.pdf",
  onApplied,
}: CompressDialogProps) {
  const t = useTranslations("editor.compress");
  const locale = useLocale();
  const [outputMode, setOutputMode] = useState<OutputMode>("apply");
  const [structure, setStructure] = useState<StructureMode>("standard");
  const [version, setVersion] = useState<PdfVersion>("1.7");
  const compress = useCompressPdf();

  // Without an onApplied callback there is nothing to apply the result to —
  // the dialog degrades to download-only behaviour.
  const canApplyToDocument = Boolean(onApplied);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentFile || compress.isPending) return;
    const result = await compress.mutateAsync({
      file: currentFile,
      optimize: structure === "optimize",
      linearize: structure === "linearize",
      version,
    });
    if (canApplyToDocument && outputMode === "apply") {
      // Hand the compressed binary to the editor so it replaces the live
      // document (and gets persisted) instead of only producing a download.
      onApplied?.(result.blob);
    } else {
      downloadBlob(result.blob, baseFilename.replace(/\.pdf$/i, "") + ".compressed.pdf");
    }
    // Keep the dialog open: the before→after summary below tells the user
    // what the compression actually gained.
  };

  const handleClose = () => {
    compress.reset();
    onClose();
  };

  const dialogRef = useModalDialog(open, handleClose);

  if (!open) return null;

  const result = compress.data;
  const percent =
    result && result.originalSize > 0
      ? Math.round(((result.originalSize - result.compressedSize) / result.originalSize) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compress-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        ref={dialogRef}
        className="border-border bg-background relative flex w-full max-w-md flex-col rounded-xl border shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2">
            <Minimize2 size={18} className="text-muted-foreground" />
            <h2 id="compress-dialog-title" className="text-foreground text-lg font-semibold">
              {t("title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t("close")}
            className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1.5"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-4 px-6 pt-2 pb-6">
          <p className="text-muted-foreground text-sm">
            {t("currentSize", {
              size: currentFile ? formatBytes(currentFile.size, locale) : "—",
            })}
          </p>

          <fieldset>
            <legend className="text-foreground mb-1 block text-sm font-medium">
              {t("structureLabel")}
            </legend>
            <div className="space-y-2">
              {(
                [
                  {
                    value: "standard",
                    label: t("structureStandard"),
                    hint: t("structureStandardHint"),
                  },
                  {
                    value: "optimize",
                    label: t("structureOptimize"),
                    hint: t("structureOptimizeHint"),
                  },
                  {
                    value: "linearize",
                    label: t("structureLinearize"),
                    hint: t("structureLinearizeHint"),
                  },
                ] as const
              ).map((option) => (
                <label
                  key={option.value}
                  className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 transition-colors ${
                    structure === option.value
                      ? "border-primary bg-primary/5"
                      : "border-input hover:bg-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="compress-structure"
                    value={option.value}
                    checked={structure === option.value}
                    onChange={() => setStructure(option.value)}
                    className="accent-primary mt-0.5"
                  />
                  <span className="min-w-0">
                    <span className="text-foreground block text-sm font-medium">
                      {option.label}
                    </span>
                    <span className="text-muted-foreground block text-xs">{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {structure !== "standard" && (
            <div>
              <label
                htmlFor="compress-version"
                className="text-foreground mb-1 block text-sm font-medium"
              >
                {t("versionLabel")}
              </label>
              <select
                id="compress-version"
                value={version}
                onChange={(e) => setVersion(e.target.value as PdfVersion)}
                className="border-input bg-background focus:border-primary w-full rounded-md border px-3 py-2 text-sm focus:outline-none"
              >
                <option value="1.7">PDF 1.7</option>
                <option value="2.0">PDF 2.0</option>
              </select>
              <p className="text-muted-foreground mt-1 text-xs">{t("versionHint")}</p>
            </div>
          )}

          {canApplyToDocument && (
            <fieldset>
              <legend className="text-foreground mb-1 block text-sm font-medium">
                {t("modeLabel")}
              </legend>
              <div className="space-y-2">
                {(
                  [
                    {
                      value: "apply",
                      label: t("applyToDocument"),
                      hint: t("applyToDocumentHint"),
                    },
                    {
                      value: "download",
                      label: t("downloadOnly"),
                      hint: t("downloadOnlyHint"),
                    },
                  ] as const
                ).map((option) => (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 transition-colors ${
                      outputMode === option.value
                        ? "border-primary bg-primary/5"
                        : "border-input hover:bg-muted"
                    }`}
                  >
                    <input
                      type="radio"
                      name="compress-output-mode"
                      value={option.value}
                      checked={outputMode === option.value}
                      onChange={() => setOutputMode(option.value)}
                      className="accent-primary mt-0.5"
                    />
                    <span className="min-w-0">
                      <span className="text-foreground block text-sm font-medium">
                        {option.label}
                      </span>
                      <span className="text-muted-foreground block text-xs">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {result && (
            <div className="border-input bg-muted/30 rounded-md border px-3 py-2 text-sm">
              {result.compressedSize < result.originalSize ? (
                <p className="text-foreground">
                  {t("resultSmaller", {
                    before: formatBytes(result.originalSize, locale, COMPARISON_FRACTION_DIGITS),
                    after: formatBytes(result.compressedSize, locale, COMPARISON_FRACTION_DIGITS),
                    percent,
                  })}
                </p>
              ) : (
                <p className="text-muted-foreground">
                  {t("resultNotSmaller", {
                    before: formatBytes(result.originalSize, locale, COMPARISON_FRACTION_DIGITS),
                    after: formatBytes(result.compressedSize, locale, COMPARISON_FRACTION_DIGITS),
                  })}
                </p>
              )}
            </div>
          )}

          {compress.isError && (
            <p className="text-destructive text-sm">
              {(compress.error as Error)?.message ?? t("failed")}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleClose}
              className="border-input hover:bg-muted rounded-md border px-4 py-2 text-sm"
            >
              {result ? t("close") : t("cancel")}
            </button>
            <button
              type="submit"
              disabled={!currentFile || compress.isPending}
              className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-md px-4 py-2 text-sm disabled:opacity-50"
            >
              {compress.isPending && <Loader2 size={14} className="animate-spin" />}
              {t("compressButton")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

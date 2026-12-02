"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import { useState, useRef, useCallback } from "react";
import { useTranslations } from "next-intl";
import { X, Scissors, Download, Loader2, FileUp, AlertCircle } from "lucide-react";
import { useSplitPdf, downloadBlob } from "@giga-pdf/api";
import type { SplitPdfResult } from "@giga-pdf/api";

type SplitMode = "splitPoints" | "ranges";

export interface SplitDialogProps {
  open: boolean;
  onClose: () => void;
  currentFile?: File | null;
}

function base64ToBlob(base64: string, mimeType = "application/pdf"): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function parseSplitPoints(raw: string): number[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(",").map((s) => s.trim());
  const nums: number[] = [];
  for (const part of parts) {
    const n = parseInt(part, 10);
    if (isNaN(n) || n <= 0) return null;
    nums.push(n);
  }
  return nums.length > 0 ? nums : null;
}

function parseRanges(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(",").map((s) => s.trim());
  const rangePattern = /^\d+-\d+$/;
  for (const part of parts) {
    if (!rangePattern.test(part)) return null;
    const [start, end] = part.split("-").map(Number) as [number, number];
    if (start > end) return null;
  }
  return parts.length > 0 ? parts : null;
}

export function SplitDialog({ open, onClose, currentFile }: SplitDialogProps) {
  const t = useTranslations("editor.split");
  const [mode, setMode] = useState<SplitMode>("splitPoints");
  const [splitPointsInput, setSplitPointsInput] = useState("");
  const [rangesInput, setRangesInput] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [result, setResult] = useState<SplitPdfResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { mutate: splitPdf, isPending, error: mutationError, reset } = useSplitPdf();

  const activeFile = currentFile ?? selectedFile;

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0] ?? null;
      setSelectedFile(file);
      setValidationError(null);
      setResult(null);
      reset();
    },
    [reset]
  );

  const handleModeChange = useCallback(
    (newMode: SplitMode) => {
      setMode(newMode);
      setValidationError(null);
      setResult(null);
      reset();
    },
    [reset]
  );

  const handleSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      setValidationError(null);
      setResult(null);
      reset();

      if (!activeFile) {
        setValidationError(t("errorNoFile"));
        return;
      }

      if (mode === "splitPoints") {
        const points = parseSplitPoints(splitPointsInput);
        if (!points) {
          setValidationError(t("errorInvalidSplitPoints"));
          return;
        }
        splitPdf(
          { file: activeFile, options: { splitPoints: points } },
          {
            onSuccess: (data) => setResult(data),
          }
        );
      } else {
        const ranges = parseRanges(rangesInput);
        if (!ranges) {
          setValidationError(t("errorInvalidRanges"));
          return;
        }
        splitPdf(
          { file: activeFile, options: { ranges } },
          {
            onSuccess: (data) => setResult(data),
          }
        );
      }
    },
    [activeFile, mode, splitPointsInput, rangesInput, splitPdf, reset, t]
  );

  const handleDownloadPart = useCallback((base64: string, filename: string) => {
    const blob = base64ToBlob(base64);
    downloadBlob(blob, filename);
  }, []);

  const handleDownloadAll = useCallback(() => {
    if (!result) return;
    for (const part of result.parts) {
      const blob = base64ToBlob(part.data);
      downloadBlob(blob, part.filename);
    }
  }, [result]);

  const handleClose = useCallback(() => {
    setSplitPointsInput("");
    setRangesInput("");
    setSelectedFile(null);
    setValidationError(null);
    setResult(null);
    reset();
    onClose();
  }, [onClose, reset]);

  const dialogRef = useModalDialog(open, handleClose);

  if (!open) return null;

  const errorMessage =
    validationError ?? (mutationError instanceof Error ? mutationError.message : null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="split-dialog-title"
    >
      <div
        ref={dialogRef}
        className="bg-background border-border relative flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border shadow-2xl"
      >
        {/* Header */}
        <div className="border-border flex shrink-0 items-center justify-between border-b px-6 py-4">
          <div className="flex items-center gap-2">
            <Scissors size={20} className="text-primary" />
            <h2 id="split-dialog-title" className="text-foreground text-base font-semibold">
              {t("title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t("closeDialog")}
            className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md p-1 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <form id="split-form" onSubmit={handleSubmit} noValidate>
            <div className="flex flex-col gap-5">
              {/* File input — only shown when no currentFile prop */}
              {!currentFile && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="split-file-input" className="text-foreground text-sm font-medium">
                    {t("fileLabel")}
                  </label>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        fileInputRef.current?.click();
                      }
                    }}
                    className="border-border hover:border-primary hover:bg-muted/50 flex cursor-pointer items-center gap-3 rounded-lg border-2 border-dashed px-4 py-3 transition-colors"
                  >
                    <FileUp size={18} className="text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground truncate text-sm">
                      {selectedFile ? selectedFile.name : t("filePlaceholder")}
                    </span>
                  </div>
                  <input
                    ref={fileInputRef}
                    id="split-file-input"
                    type="file"
                    accept=".pdf,application/pdf"
                    className="sr-only"
                    onChange={handleFileChange}
                    aria-label={t("fileInputAria")}
                  />
                </div>
              )}

              {/* Active file indicator when currentFile is provided */}
              {currentFile && (
                <div className="bg-muted flex items-center gap-2 rounded-lg px-3 py-2">
                  <FileUp size={15} className="text-muted-foreground shrink-0" />
                  <span className="text-muted-foreground truncate text-sm">{currentFile.name}</span>
                </div>
              )}

              {/* Mode toggle */}
              <div className="flex flex-col gap-2">
                <span className="text-foreground text-sm font-medium">{t("modeLabel")}</span>
                <div className="flex gap-4">
                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="radio"
                      name="split-mode"
                      value="splitPoints"
                      checked={mode === "splitPoints"}
                      onChange={() => handleModeChange("splitPoints")}
                      className="accent-primary"
                    />
                    <span className="text-foreground text-sm">{t("modeByPages")}</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 select-none">
                    <input
                      type="radio"
                      name="split-mode"
                      value="ranges"
                      checked={mode === "ranges"}
                      onChange={() => handleModeChange("ranges")}
                      className="accent-primary"
                    />
                    <span className="text-foreground text-sm">{t("modeByRanges")}</span>
                  </label>
                </div>
              </div>

              {/* Input based on mode */}
              {mode === "splitPoints" ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="split-points-input"
                    className="text-foreground text-sm font-medium"
                  >
                    {t("splitPointsLabel")}
                  </label>
                  <input
                    id="split-points-input"
                    type="text"
                    value={splitPointsInput}
                    onChange={(e) => {
                      setSplitPointsInput(e.target.value);
                      setValidationError(null);
                    }}
                    placeholder={t("splitPointsPlaceholder")}
                    className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none"
                    aria-describedby="split-points-hint"
                  />
                  <p id="split-points-hint" className="text-muted-foreground text-xs">
                    {t("splitPointsHint")}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="ranges-input" className="text-foreground text-sm font-medium">
                    {t("rangesLabel")}
                  </label>
                  <input
                    id="ranges-input"
                    type="text"
                    value={rangesInput}
                    onChange={(e) => {
                      setRangesInput(e.target.value);
                      setValidationError(null);
                    }}
                    placeholder={t("rangesPlaceholder")}
                    className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none"
                    aria-describedby="ranges-hint"
                  />
                  <p id="ranges-hint" className="text-muted-foreground text-xs">
                    {t("rangesHint")}
                  </p>
                </div>
              )}

              {/* Error message */}
              {errorMessage && (
                <div
                  role="alert"
                  className="bg-destructive/10 border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2.5"
                >
                  <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
                  <p className="text-destructive text-sm">{errorMessage}</p>
                </div>
              )}

              {/* Results */}
              {result && result.parts.length > 0 && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="text-foreground text-sm font-medium">
                      {t("partsCreated", { count: result.partsCount })}
                    </span>
                    {result.parts.length > 1 && (
                      <button
                        type="button"
                        onClick={handleDownloadAll}
                        className="text-primary flex items-center gap-1.5 text-xs hover:underline"
                      >
                        <Download size={13} />
                        {t("downloadAll")}
                      </button>
                    )}
                  </div>
                  <ul className="flex flex-col gap-1.5" role="list">
                    {result.parts.map((part, index) => (
                      <li
                        key={`${part.filename}-${index}`}
                        className="border-border bg-muted/30 flex items-center justify-between rounded-lg border px-3 py-2"
                      >
                        <span className="text-foreground mr-3 truncate text-sm">
                          {part.filename}
                          {part.pageCount !== null && (
                            <span className="text-muted-foreground ml-1.5 text-xs">
                              {t("pageCount", { count: part.pageCount })}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDownloadPart(part.data, part.filename)}
                          aria-label={t("downloadPart", { filename: part.filename })}
                          className="bg-primary text-primary-foreground hover:bg-primary/90 flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
                        >
                          <Download size={13} />
                          {t("download")}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </form>
        </div>

        {/* Footer */}
        <div className="border-border flex shrink-0 items-center justify-end gap-3 border-t px-6 py-4">
          <button
            type="button"
            onClick={handleClose}
            className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg px-4 py-2 text-sm font-medium transition-colors"
          >
            {result ? t("closeButton") : t("cancel")}
          </button>
          {!result && (
            <button
              type="submit"
              form="split-form"
              disabled={isPending || !activeFile}
              className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isPending ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  {t("splitting")}
                </>
              ) : (
                <>
                  <Scissors size={15} />
                  {t("submit")}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

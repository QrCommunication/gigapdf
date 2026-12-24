"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import { useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { X, FileCode, Globe, Download, Loader2, AlertCircle } from "lucide-react";
import { useConvertToPdf, downloadBlob } from "@giga-pdf/api";
import { clientLogger } from "@/lib/client-logger";

type ConvertMode = "html" | "url";

interface ConvertDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type PageFormat = "A4" | "Letter" | "Legal";
type Orientation = "portrait" | "landscape";

interface MarginValues {
  top: string;
  right: string;
  bottom: string;
  left: string;
}

const PAGE_FORMATS: PageFormat[] = ["A4", "Letter", "Legal"];
const ORIENTATIONS: Orientation[] = ["portrait", "landscape"];

function buildMarginString(margins: MarginValues): string {
  const top = margins.top.trim() || "0";
  const right = margins.right.trim() || "0";
  const bottom = margins.bottom.trim() || "0";
  const left = margins.left.trim() || "0";
  return `${top}mm ${right}mm ${bottom}mm ${left}mm`;
}

function MarginInput({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type="number"
          min="0"
          step="1"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          placeholder="0"
          className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 pr-8 text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        />
        <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs">
          mm
        </span>
      </div>
    </div>
  );
}

export function ConvertDialog({ isOpen, onClose }: ConvertDialogProps) {
  const t = useTranslations("editor.convert");
  const [mode, setMode] = useState<ConvertMode>("html");
  const [htmlContent, setHtmlContent] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [outputName, setOutputName] = useState("converted.pdf");
  const [pageFormat, setPageFormat] = useState<PageFormat>("A4");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [margins, setMargins] = useState<MarginValues>({
    top: "10",
    right: "10",
    bottom: "10",
    left: "10",
  });
  const [fitToPage, setFitToPage] = useState(false);
  const [fitMinScale, setFitMinScale] = useState(String(2 / 3));
  const [error, setError] = useState<string | null>(null);
  const [uncoveredGlyphs, setUncoveredGlyphs] = useState<string[]>([]);

  const { mutateAsync: convertToPdf, isPending } = useConvertToPdf();

  const handleModeChange = useCallback((newMode: ConvertMode) => {
    setMode(newMode);
    setError(null);
  }, []);

  const handleMarginChange = useCallback(
    (side: keyof MarginValues) => (value: string) => {
      setMargins((prev) => ({ ...prev, [side]: value }));
    },
    []
  );

  const handleClose = useCallback(() => {
    if (isPending) return;
    setMode("html");
    setHtmlContent("");
    setUrlInput("");
    setOutputName("converted.pdf");
    setPageFormat("A4");
    setOrientation("portrait");
    setMargins({ top: "10", right: "10", bottom: "10", left: "10" });
    setFitToPage(false);
    setFitMinScale(String(2 / 3));
    setError(null);
    setUncoveredGlyphs([]);
    onClose();
  }, [isPending, onClose]);

  const handleConvert = useCallback(async () => {
    setError(null);
    setUncoveredGlyphs([]);

    if (mode === "html" && !htmlContent.trim()) {
      setError(t("errors.htmlRequired"));
      return;
    }

    if (mode === "url") {
      const trimmedUrl = urlInput.trim();
      if (!trimmedUrl) {
        setError(t("errors.urlRequired"));
        return;
      }
      try {
        new URL(trimmedUrl);
      } catch {
        setError(t("errors.urlInvalid"));
        return;
      }
    }

    try {
      const { blob, uncoveredGlyphs: missing } = await convertToPdf({
        ...(mode === "html" ? { html: htmlContent } : { url: urlInput.trim() }),
        format: pageFormat,
        landscape: orientation === "landscape",
        pageSize: pageFormat,
        margin: buildMarginString(margins),
        fitToPage,
        fitMinScale: Number(fitMinScale),
      });

      downloadBlob(blob, outputName.trim() || "converted.pdf");
      if (missing.length > 0) {
        setUncoveredGlyphs(missing);
      } else {
        handleClose();
      }
    } catch (err) {
      clientLogger.error("[ConvertDialog] conversion failed:", err);
      setError(err instanceof Error ? err.message : t("errors.conversionFailed"));
    }
  }, [
    mode,
    htmlContent,
    urlInput,
    outputName,
    pageFormat,
    orientation,
    margins,
    fitToPage,
    fitMinScale,
    convertToPdf,
    t,
    handleClose,
  ]);

  const dialogRef = useModalDialog(isOpen, handleClose);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="convert-dialog-title"
    >
      <div
        ref={dialogRef}
        className="bg-background border-border relative flex max-h-[90dvh] w-full max-w-[calc(100vw-2rem)] flex-col rounded-xl border shadow-2xl sm:max-w-lg"
      >
        {/* Header */}
        <div className="border-border flex shrink-0 items-center justify-between border-b px-6 py-4">
          <div className="flex items-center gap-2">
            <Download size={20} className="text-primary" />
            <h2 id="convert-dialog-title" className="text-foreground text-base font-semibold">
              {t("title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isPending}
            aria-label={t("closeAria")}
            className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-md p-1 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="flex flex-col gap-5">
            {/* Mode tabs */}
            <div className="border-border bg-muted/40 flex gap-1 rounded-lg border p-1">
              <button
                type="button"
                onClick={() => handleModeChange("html")}
                disabled={isPending}
                aria-pressed={mode === "html"}
                className={[
                  "flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  mode === "html"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                ].join(" ")}
              >
                <FileCode size={15} />
                HTML
              </button>
              <button
                type="button"
                onClick={() => handleModeChange("url")}
                disabled={isPending}
                aria-pressed={mode === "url"}
                className={[
                  "flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                  mode === "url"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                ].join(" ")}
              >
                <Globe size={15} />
                URL
              </button>
            </div>

            {/* HTML input */}
            {mode === "html" && (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="convert-html-content"
                  className="text-foreground text-sm font-medium"
                >
                  {t("htmlLabel")}
                </label>
                <textarea
                  id="convert-html-content"
                  value={htmlContent}
                  onChange={(e) => {
                    setHtmlContent(e.target.value);
                    setError(null);
                  }}
                  disabled={isPending}
                  placeholder={t("htmlPlaceholder")}
                  rows={8}
                  className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full resize-y rounded-lg border px-3 py-2 font-mono text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  spellCheck={false}
                />
              </div>
            )}

            {/* URL input */}
            {mode === "url" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="convert-url-input" className="text-foreground text-sm font-medium">
                  {t("urlLabel")}
                </label>
                <input
                  id="convert-url-input"
                  type="url"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    setError(null);
                  }}
                  disabled={isPending}
                  placeholder="https://example.com"
                  className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
                <p className="text-muted-foreground text-xs">{t("urlHint")}</p>
              </div>
            )}

            {/* Output filename */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="convert-output-name" className="text-foreground text-sm font-medium">
                {t("outputLabel")}
              </label>
              <input
                id="convert-output-name"
                type="text"
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                disabled={isPending}
                placeholder="converted.pdf"
                className="border-input bg-background text-foreground placeholder:text-muted-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            {/* Page options */}
            <div className="border-border bg-muted/20 flex flex-col gap-3 rounded-lg border px-4 py-4">
              <span className="text-foreground text-sm font-medium">{t("pageOptions")}</span>

              <div className="grid grid-cols-2 gap-3">
                {/* Page format */}
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="convert-page-format"
                    className="text-foreground text-sm font-medium"
                  >
                    {t("formatLabel")}
                  </label>
                  <select
                    id="convert-page-format"
                    value={pageFormat}
                    onChange={(e) => setPageFormat(e.target.value as PageFormat)}
                    disabled={isPending}
                    className="border-input bg-background text-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {PAGE_FORMATS.map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {fmt}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Orientation */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-foreground text-sm font-medium">
                    {t("orientationLabel")}
                  </span>
                  <div className="flex gap-3 pt-1">
                    {ORIENTATIONS.map((value) => (
                      <label
                        key={value}
                        className="flex cursor-pointer items-center gap-2 select-none"
                      >
                        <input
                          type="radio"
                          name="convert-orientation"
                          value={value}
                          checked={orientation === value}
                          onChange={() => setOrientation(value)}
                          disabled={isPending}
                          className="accent-primary"
                        />
                        <span className="text-foreground text-sm">
                          {t(`orientations.${value}`)}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Margins */}
              <div className="flex flex-col gap-2">
                <span className="text-foreground text-sm font-medium">{t("marginsLabel")}</span>
                <div className="grid grid-cols-4 gap-2">
                  <MarginInput
                    id="convert-margin-top"
                    label={t("margins.top")}
                    value={margins.top}
                    onChange={handleMarginChange("top")}
                    disabled={isPending}
                  />
                  <MarginInput
                    id="convert-margin-right"
                    label={t("margins.right")}
                    value={margins.right}
                    onChange={handleMarginChange("right")}
                    disabled={isPending}
                  />
                  <MarginInput
                    id="convert-margin-bottom"
                    label={t("margins.bottom")}
                    value={margins.bottom}
                    onChange={handleMarginChange("bottom")}
                    disabled={isPending}
                  />
                  <MarginInput
                    id="convert-margin-left"
                    label={t("margins.left")}
                    value={margins.left}
                    onChange={handleMarginChange("left")}
                    disabled={isPending}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <label
                  htmlFor="convert-fit-to-page"
                  className="flex cursor-pointer items-center gap-2 text-sm font-medium"
                >
                  <input
                    id="convert-fit-to-page"
                    type="checkbox"
                    checked={fitToPage}
                    onChange={(event) => setFitToPage(event.target.checked)}
                    disabled={isPending}
                    className="accent-primary"
                  />
                  {t("fitToPageLabel")}
                </label>
                <p className="text-muted-foreground text-xs">{t("fitToPageDescription")}</p>

                {fitToPage && (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="convert-fit-min-scale" className="text-sm font-medium">
                      {t("fitMinScaleLabel")}
                    </label>
                    <select
                      id="convert-fit-min-scale"
                      value={fitMinScale}
                      onChange={(event) => setFitMinScale(event.target.value)}
                      disabled={isPending}
                      className="border-input bg-background text-foreground focus:ring-primary/50 focus:border-primary w-full rounded-lg border px-3 py-2 text-sm transition-colors focus:ring-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <option value={String(2 / 3)}>{t("fitMinScaleDefault")}</option>
                      <option value="0.5">{t("fitMinScaleComplete")}</option>
                    </select>
                  </div>
                )}
              </div>
            </div>

            {uncoveredGlyphs.length > 0 && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5"
              >
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
                    {t("glyphWarningTitle")}
                  </p>
                  <p className="text-sm text-amber-700 dark:text-amber-400">
                    {t("glyphWarningDescription", {
                      glyphs: uncoveredGlyphs.join(" "),
                    })}
                  </p>
                </div>
              </div>
            )}

            {/* Error message */}
            {error && (
              <div
                role="alert"
                className="bg-destructive/10 border-destructive/20 flex items-start gap-2 rounded-lg border px-3 py-2.5"
              >
                <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
                <p className="text-destructive text-sm">{error}</p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="border-border flex shrink-0 items-center justify-end gap-3 border-t px-6 py-4">
          <button
            type="button"
            onClick={handleClose}
            disabled={isPending}
            className="text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={handleConvert}
            disabled={isPending}
            className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                {t("converting")}
              </>
            ) : (
              <>
                <Download size={15} />
                {t("title")}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

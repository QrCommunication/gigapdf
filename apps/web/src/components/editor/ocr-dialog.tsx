"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import React, { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { X, Loader2, ScanText, Download, AlertCircle } from "lucide-react";
import {
  useOcrPdf,
  useMakeSearchablePdf,
  useMakeEditableOcrPdf,
  useIsOcrAvailable,
  downloadBlob,
} from "@giga-pdf/api";
import type { DocumentLanguageInfo } from "@giga-pdf/types";
import { SCRIPT_CHOICES, SCRIPTS_FOR_CHOICE, type ScriptChoice } from "@/lib/ocr-scripts";

export interface OcrDialogProps {
  open: boolean;
  onClose: () => void;
  currentFile: File | null;
  baseFilename?: string;
  /**
   * 1-based number of the page currently focused in the editor. Drives the
   * "current page only" scope for the searchable/editable modes. Defaults to 1
   * when omitted (e.g. a non-editor caller).
   */
  currentPageNumber?: number;
  /** Total pages, used to run whole-document OCR as bounded per-page requests. */
  pageCount?: number;
  /**
   * Detected document language. When its dominant script maps to one of the OCR
   * writing systems, the script selector is pre-filled with it (the user can
   * still change it). Absent / unmapped ⇒ the historical Latin default.
   */
  documentLanguage?: DocumentLanguageInfo;
  /**
   * Called with the searchable PDF (invisible OCR text layer baked in) when
   * the user picks the "searchable" output mode. When omitted, the dialog
   * falls back to downloading the searchable copy.
   */
  onApplied?: (blob: Blob, info?: { linesSkipped?: number }) => void;
}

type Dpi = 144 | 200 | 300;
/**
 * "text" extracts plain text; "searchable" bakes an invisible text layer
 * (appearance preserved); "editable" reconstructs the scanned background and lays
 * on top so the recognized text can be corrected in the editor.
 */
type OutputMode = "text" | "searchable" | "editable";

/**
 * OCR scope for the binary (searchable/editable) modes: the whole document
 * (historical default) or only the page currently focused in the editor.
 */
type OcrScope = "document" | "currentPage";

/**
 * Map a detected `DocumentLanguage.script` (engine taxonomy) to the OCR writing
 * system choice to pre-select. Returns `null` when the script doesn't pin a
 * single choice (e.g. `"cjk"`/`"other"` are ambiguous), so the caller keeps the
 * Latin default. `lang` refines CJK to Japanese/Korean when available.
 */
function scriptToChoice(info: DocumentLanguageInfo | undefined): ScriptChoice | null {
  if (!info) return null;
  switch (info.script) {
    case "latin":
      return "latin";
    case "cyrillic":
      return "cyrillic";
    case "arabic":
      return "arabic";
    case "hebrew":
      return "hebrew";
    case "cjk":
      // The bundled models distinguish Japanese/Korean; refine via the ISO code
      // when present, otherwise leave the default (Chinese variants share "cjk").
      if (info.lang === "ja") return "japanese";
      if (info.lang === "ko") return "korean";
      return null;
    default:
      return null;
  }
}

/**
 * OcrDialog — run OCR on the current PDF. Three output modes:
 *   - "text" (historical): extracted text shown inline, downloadable .txt
 *   - "searchable": the OCR words are written back into the PDF as an
 *     INVISIBLE text layer (opacity 0) so scanned pages become selectable
 *     and searchable. The page appearance is preserved.
 *   - "editable": each scanned text background is reconstructed from surrounding
 *     pixels (preserving rules and gradients) and a REAL visible run is laid on top.
 * The "searchable"/"editable" results replace the live document via onApplied.
 * A searchable/editable result with zero words added (unchanged blob) is never
 * applied: the dialog stays open and shows a mode-specific error instead.
 * Higher DPI (200/300) takes longer but recovers low-resolution scans better.
 */
export function OcrDialog({
  open,
  onClose,
  currentFile,
  baseFilename = "document",
  currentPageNumber = 1,
  pageCount = 1,
  documentLanguage,
  onApplied,
}: OcrDialogProps) {
  const t = useTranslations("editor.ocr");
  // Pre-select the detected writing system (falls back to Latin when the script
  // is absent/ambiguous). Lazy init so the detection drives the very first render.
  const [script, setScript] = useState<ScriptChoice>(
    () => scriptToChoice(documentLanguage) ?? "latin"
  );
  const [dpi, setDpi] = useState<Dpi>(144);
  const [pagesInput, setPagesInput] = useState("");
  const [outputMode, setOutputMode] = useState<OutputMode>("text");
  // Binary-mode scope: OCR the whole document (default) or just the page the
  // user is currently on. Threaded to the engine as a 1-page `pageRange`.
  const [scope, setScope] = useState<OcrScope>("document");
  // Opt-in handwriting recognition. The engine ships a single cursive model,
  // Latin only, so the option is offered only for the Latin writing system.
  const [handwriting, setHandwriting] = useState(false);

  const ocr = useOcrPdf();
  const makeSearchable = useMakeSearchablePdf();
  const makeEditable = useMakeEditableOcrPdf();
  const availabilityCheck = useIsOcrAvailable();
  const [available, setAvailable] = useState<boolean | null>(null);
  // Résultat binaire à 0 mot (échec embed, script non couvert ou pages déjà
  // textuelles) : le blob renvoyé est inchangé — erreur affichée dans le dialog,
  // sans appliquer ni fermer.
  const [binaryNoText, setBinaryNoText] = useState(false);
  // Lignes reconnues mais laissées en pixels scannés parce qu'aucun patch n'a pu
  // être écrit sans abîmer la page (tampon, signature, zone graphique, résidu
  // d'encre). Un résultat à 0 mot avec ce compteur > 0 n'est pas « aucun texte
  // reconnu » : le message doit le dire.
  const [binarySkippedLines, setBinarySkippedLines] = useState(0);

  const [binaryProgress, setBinaryProgress] = useState<{ completed: number; total: number } | null>(null);

  // Probe availability once per opening.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    availabilityCheck.mutateAsync().then((ok) => {
      if (!cancelled) setAvailable(ok);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // On (re)open, pre-select the detected writing system so reopening on another
  // document reflects ITS language (the user can still override afterwards).
  useEffect(() => {
    if (!open) return;
    const detected = scriptToChoice(documentLanguage);
    if (detected) setScript(detected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, documentLanguage?.script, documentLanguage?.lang]);

  useEffect(() => {
    if (!open) {
      ocr.reset();
      makeSearchable.reset();
      makeEditable.reset();
      setBinaryNoText(false);
      setBinarySkippedLines(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsePages = (raw: string): number[] | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const out = new Set<number>();
    for (const part of trimmed.split(",")) {
      const seg = part.trim();
      const range = seg.match(/^(\d+)\s*-\s*(\d+)$/);
      if (range) {
        for (let i = Number(range[1]); i <= Number(range[2]); i++) out.add(i);
      } else if (/^\d+$/.test(seg)) {
        out.add(Number(seg));
      }
    }
    return out.size > 0 ? Array.from(out).sort((a, b) => a - b) : undefined;
  };

  const busy = ocr.isPending || makeSearchable.isPending || makeEditable.isPending || binaryProgress !== null;
  /** Both binary modes (searchable/editable) bake an OCR PDF the editor adopts. */
  const isBinaryMode = outputMode === "searchable" || outputMode === "editable";
  /** 1-based page the "current page only" scope targets (always ≥ 1). */
  const targetPage = Math.max(1, Math.floor(currentPageNumber));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentFile || available === false || busy) return;

    if (isBinaryMode) {
      setBinaryNoText(false);
      setBinarySkippedLines(0);
      // Restrict the OCR engine to the chosen writing system's bundled model(s).
      const scripts = SCRIPTS_FOR_CHOICE[script];
      // Handwriting recognition is Latin-only — never send it for other scripts.
      const useHandwriting = handwriting && script === "latin";
      const runBinary = (file: Blob, pageRange?: { from: number; to: number }) => {
        const options = { dpi, scripts, handwriting: useHandwriting, pageRange };
        return outputMode === "editable"
          ? makeEditable.mutateAsync({ file, options })
          : makeSearchable.mutateAsync({ file, options });
      };
      let result: { blob: Blob; wordsAdded: number; linesSkipped?: number };
      const totalPages = Number.isFinite(pageCount) ? Math.max(1, Math.floor(pageCount)) : 1;
      if (scope === "document" && totalPages > 1) {
        // One bounded request per page avoids proxy timeouts on large scans. Each
        // result feeds the next page and only the final complete PDF is adopted.
        let working: Blob = currentFile;
        let wordsAdded = 0;
        let linesSkipped = 0;
        setBinaryProgress({ completed: 0, total: totalPages });
        try {
          for (let page = 1; page <= totalPages; page++) {
            const pageResult = await runBinary(working, { from: page, to: page });
            working = pageResult.blob;
            wordsAdded += pageResult.wordsAdded;
            linesSkipped += (pageResult as { linesSkipped?: number }).linesSkipped ?? 0;
            setBinaryProgress({ completed: page, total: totalPages });
          }
        } finally {
          setBinaryProgress(null);
        }
        result = { blob: working, wordsAdded, linesSkipped };
      } else {
        const pageRange = scope === "currentPage" ? { from: targetPage, to: targetPage } : undefined;
        result = await runBinary(currentFile, pageRange);
      }
      // Réponse 200 mais X-Ocr-Words-Added: 0 : le blob est inchangé. Ne jamais
      // l'appliquer/le télécharger comme un succès — le dialog reste ouvert avec
      // une erreur honnête (même garde que useAutoOcr), quel que soit le mode binaire.
      if (isBinaryMode && result.wordsAdded <= 0) {
        setBinarySkippedLines(result.linesSkipped ?? 0);
        setBinaryNoText(true);
        return;
      }
      if (onApplied) {
        // Hand the OCR'd binary to the editor so it replaces the live document
        // (and gets persisted + re-parsed), exactly like the watermark flow. The
        // skipped-line count travels with it so the caller's toast can say the
        // result is partial instead of implying full editability.
        // The extra argument is passed ONLY when lines were skipped, so a full
        // result keeps the historical single-argument call shape.
        const skipped = result.linesSkipped ?? 0;
        if (skipped > 0) onApplied(result.blob, { linesSkipped: skipped });
        else onApplied(result.blob);
        onClose();
      } else {
        const suffix = outputMode === "editable" ? ".editable.pdf" : ".searchable.pdf";
        downloadBlob(result.blob, baseFilename.replace(/\.pdf$/i, "") + suffix);
        onClose();
      }
      return;
    }

    await ocr.mutateAsync({
      file: currentFile,
      options: {
        // The plain-text extractor is script-agnostic (the engine loads every
        // bundled model); `lang` is kept only to satisfy the route contract.
        lang: "fra+eng",
        dpi,
        format: "text",
        pages: parsePages(pagesInput),
      },
    });
  };

  const downloadTxt = () => {
    if (!ocr.data) return;
    const blob = new Blob([ocr.data.fullText], { type: "text/plain;charset=utf-8" });
    downloadBlob(blob, baseFilename.replace(/\.pdf$/i, "") + ".ocr.txt");
  };

  const dialogRef = useModalDialog(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocr-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="border-border bg-background relative flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border shadow-2xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2">
            <ScanText size={18} className="text-muted-foreground" />
            <h2 id="ocr-dialog-title" className="text-foreground text-lg font-semibold">
              Reconnaissance de texte (OCR)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1.5"
          >
            <X size={16} />
          </button>
        </div>

        {available === false ? (
          <div className="flex items-start gap-3 px-6 py-6 text-sm">
            <AlertCircle size={18} className="text-destructive mt-0.5 shrink-0" />
            <p className="text-muted-foreground">
              Le moteur OCR n'est pas disponible. Réessayez plus tard ou contactez l'administrateur.
            </p>
          </div>
        ) : (
          <form
            onSubmit={submit}
            className="grid shrink-0 grid-cols-3 gap-3 space-y-3 px-6 pt-2 pb-4"
          >
            <fieldset className="col-span-3">
              <legend className="text-foreground mb-1 block text-xs font-medium">
                {t("modeLabel")}
              </legend>
              <div className="space-y-2">
                {(
                  [
                    {
                      value: "text",
                      label: t("modeText"),
                      hint: t("modeTextHint"),
                    },
                    {
                      value: "searchable",
                      label: t("modeSearchable"),
                      hint: t("modeSearchableHint"),
                    },
                    {
                      value: "editable",
                      label: t("modeEditable"),
                      hint: t("modeEditableHint"),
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
                      name="ocr-output-mode"
                      value={option.value}
                      checked={outputMode === option.value}
                      onChange={() => {
                        setOutputMode(option.value);
                        setBinaryNoText(false);
                        setBinarySkippedLines(0);
                      }}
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

            {/* OCR scope (binary modes only): whole document or current page. */}
            <fieldset className="col-span-3">
              <legend className="text-foreground mb-1 block text-xs font-medium">
                {t("scopeLabel")}
              </legend>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { value: "document", label: t("scopeDocument") },
                    {
                      value: "currentPage",
                      label: t("scopeCurrentPage", { page: targetPage }),
                    },
                  ] as const
                ).map((option) => (
                  <label
                    key={option.value}
                    className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm transition-colors ${
                      !isBinaryMode
                        ? "border-input cursor-not-allowed opacity-60"
                        : scope === option.value
                          ? "border-primary bg-primary/5 cursor-pointer"
                          : "border-input hover:bg-muted cursor-pointer"
                    }`}
                    title={!isBinaryMode ? t("scopeTextHint") : undefined}
                  >
                    <input
                      type="radio"
                      name="ocr-scope"
                      value={option.value}
                      checked={scope === option.value}
                      disabled={!isBinaryMode}
                      onChange={() => setScope(option.value)}
                      className="accent-primary"
                    />
                    <span className="text-foreground">{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div>
              <label
                htmlFor="ocr-script"
                className="text-foreground mb-1 block text-xs font-medium"
              >
                {t("scriptLabel")}
              </label>
              <select
                id="ocr-script"
                value={script}
                onChange={(e) => setScript(e.target.value as ScriptChoice)}
                disabled={!isBinaryMode}
                title={!isBinaryMode ? t("scriptTextHint") : undefined}
                className="border-input bg-background focus:ring-ring w-full rounded-md border px-2 py-1.5 text-sm focus:ring-2 focus:outline-none disabled:opacity-50"
              >
                {SCRIPT_CHOICES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {t(`lang.${c.value}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-3">
              <label
                className={`flex items-start gap-2 text-xs ${
                  isBinaryMode && script === "latin"
                    ? "text-foreground cursor-pointer"
                    : "text-muted-foreground cursor-not-allowed opacity-60"
                }`}
                title={
                  !isBinaryMode
                    ? t("scriptTextHint")
                    : script !== "latin"
                      ? t("handwritingLatinOnlyHint")
                      : undefined
                }
              >
                <input
                  type="checkbox"
                  checked={handwriting && script === "latin"}
                  disabled={!isBinaryMode || script !== "latin"}
                  onChange={(e) => setHandwriting(e.target.checked)}
                  className="accent-primary mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-medium">{t("handwritingLabel")}</span>
                  <span className="text-muted-foreground block">{t("handwritingHint")}</span>
                </span>
              </label>
            </div>
            <div>
              <label className="text-foreground mb-1 block text-xs font-medium">
                Qualité (DPI)
              </label>
              <select
                value={dpi}
                onChange={(e) => setDpi(Number(e.target.value) as Dpi)}
                className="border-input bg-background focus:ring-ring w-full rounded-md border px-2 py-1.5 text-sm focus:ring-2 focus:outline-none"
              >
                <option value={144}>144 (rapide)</option>
                <option value={200}>200 (équilibré)</option>
                <option value={300}>300 (haute qualité)</option>
              </select>
            </div>
            <div>
              <label className="text-foreground mb-1 block text-xs font-medium">Pages</label>
              <input
                value={pagesInput}
                onChange={(e) => setPagesInput(e.target.value)}
                placeholder="1-3, 5"
                disabled={isBinaryMode}
                title={isBinaryMode ? t("pagesIgnoredHint") : undefined}
                className="border-input bg-background focus:ring-ring w-full rounded-md border px-2 py-1.5 text-sm focus:ring-2 focus:outline-none disabled:opacity-50"
              />
            </div>
            <div className="col-span-3 flex items-center justify-end gap-3">
              {makeSearchable.isPending && (
                <p className="text-muted-foreground text-xs">{t("searchableProcessing")}</p>
              )}
              {makeEditable.isPending && (
                <p className="text-muted-foreground text-xs">{t("editableProcessing")}</p>
              )}
              {binaryProgress && (
                <p className="text-muted-foreground text-xs" role="status">
                  {t("pageProgress", binaryProgress)}
                </p>
              )}
              <button
                type="submit"
                disabled={!currentFile || busy}
                className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-md px-4 py-1.5 text-sm disabled:opacity-50"
              >
                {busy && <Loader2 size={14} className="animate-spin" />}
                {outputMode === "searchable"
                  ? t("searchableButton")
                  : outputMode === "editable"
                    ? t("editableButton")
                    : "Lancer l'OCR"}
              </button>
            </div>
          </form>
        )}

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {ocr.isError && (
            <p className="text-destructive text-sm">
              {(ocr.error as Error)?.message ?? "L'OCR a échoué."}
            </p>
          )}
          {makeSearchable.isError && (
            <p className="text-destructive text-sm">
              {(makeSearchable.error as Error)?.message ?? t("searchableFailed")}
            </p>
          )}
          {makeEditable.isError && (
            <p className="text-destructive text-sm">
              {(makeEditable.error as Error)?.message ?? t("editableFailed")}
            </p>
          )}
          {binaryNoText && (
            <p className="text-destructive text-sm" role="alert">
              {binarySkippedLines > 0
                ? `L'OCR a reconnu ${binarySkippedLines} ligne(s) mais aucune n'a pu être rendue éditable sans abîmer la page (tampon, signature, zone graphique, résidu d'encre) — le document est inchangé.`
                : outputMode === "searchable"
                  ? "L'OCR n'a produit aucun texte cherchable (0 mot ajouté) — le document est inchangé. Essayez un autre script ou une qualité (DPI) supérieure."
                  : "L'OCR n'a produit aucun texte éditable (0 mot ajouté) — le document est inchangé. Essayez un autre script ou une qualité (DPI) supérieure."}
            </p>
          )}
          {ocr.data && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-muted-foreground text-xs">
                  {ocr.data.pages.length} page(s) traitée(s) — {ocr.data.fullText.length} caractères
                  extraits
                </p>
                <button
                  type="button"
                  onClick={downloadTxt}
                  className="border-input hover:bg-muted flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs"
                >
                  <Download size={12} />
                  Télécharger .txt
                </button>
              </div>
              <textarea
                value={ocr.data.fullText}
                readOnly
                className="border-input bg-muted/30 h-64 w-full rounded-md border px-3 py-2 font-mono text-xs"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

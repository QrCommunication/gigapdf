"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import React, { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Shapes, Upload, X } from "lucide-react";

/** Placement of the SVG on the page, in PDF points (origin bottom-left, Y up). */
export interface InsertSvgPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InsertSvgValue {
  /** Inline SVG markup. */
  svg: string;
  /** Explicit placement; omitted means "centre on the current page". */
  placement?: InsertSvgPlacement;
}

export interface InsertSvgDialogProps {
  open: boolean;
  onClose: () => void;
  onApply: (value: InsertSvgValue) => void;
}

// Accepts a leading XML prolog or the root <svg> element — same guard the
// /api/pdf/insert-svg route enforces server-side.
const SVG_PREFIX = /^\s*(<\?xml[\s>]|<svg[\s>])/i;

// Sensible non-centred defaults (points). 1in margin, a square-ish graphic.
const DEFAULT_PLACEMENT: InsertSvgPlacement = { x: 72, y: 72, w: 200, h: 200 };

/**
 * Dialog to insert an SVG graphic onto the current page. The user pastes markup
 * or uploads a `.svg` file; placement defaults to "centred" (computed by the
 * editor from the page dimensions) or can be entered explicitly in PDF points.
 * Mirrors {@link InsertLinkDialog}: a fixed overlay modal with apply/cancel.
 */
export function InsertSvgDialog({ open, onClose, onApply }: InsertSvgDialogProps) {
  const t = useTranslations("editor.insert.svgDialog");
  const [svg, setSvg] = useState("");
  const [centered, setCentered] = useState(true);
  const [placement, setPlacement] = useState<InsertSvgPlacement>(DEFAULT_PLACEMENT);
  const fileRef = useRef<HTMLInputElement>(null);

  // Re-seed the form each time the dialog OPENS (idiomatic render-time reset).
  const [wasOpen, setWasOpen] = useState(false);
  if (open && !wasOpen) {
    setWasOpen(true);
    setSvg("");
    setCentered(true);
    setPlacement(DEFAULT_PLACEMENT);
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  const dialogRef = useModalDialog(open, onClose);

  if (!open) return null;

  const trimmed = svg.trim();
  const svgValid = SVG_PREFIX.test(trimmed);
  const placementValid =
    centered ||
    (Number.isFinite(placement.x) &&
      Number.isFinite(placement.y) &&
      placement.w > 0 &&
      placement.h > 0);
  const canApply = svgValid && placementValid;

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setSvg(await f.text());
    // Allow re-selecting the same file later.
    e.target.value = "";
  };

  const setNum = (key: keyof InsertSvgPlacement) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setPlacement((prev) => ({ ...prev, [key]: Number(e.target.value) }));

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canApply) return;
    onApply({ svg: trimmed, placement: centered ? undefined : placement });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="insert-svg-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="border-border bg-background relative flex w-full max-w-lg flex-col rounded-xl border shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2">
            <Shapes size={18} className="text-muted-foreground" />
            <h2 id="insert-svg-dialog-title" className="text-foreground text-lg font-semibold">
              {t("title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="text-muted-foreground hover:bg-muted hover:text-foreground rounded-md p-1.5"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleApply} className="space-y-4 px-6 pt-2 pb-6">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="insert-svg-code"
                className="text-foreground block text-sm font-medium"
              >
                {t("codeLabel")}
              </label>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="border-input text-muted-foreground hover:bg-muted flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs"
              >
                <Upload size={13} />
                {t("upload")}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={handleFile}
              />
            </div>
            <textarea
              id="insert-svg-code"
              value={svg}
              onChange={(e) => setSvg(e.target.value)}
              placeholder={t("codePlaceholder")}
              rows={6}
              spellCheck={false}
              className="border-input bg-background focus:ring-ring w-full resize-y rounded-md border px-3 py-2 font-mono text-sm focus:ring-2 focus:outline-none"
            />
            {trimmed && !svgValid ? (
              <p className="text-destructive mt-1 text-xs">{t("codeInvalid")}</p>
            ) : null}
          </div>

          <label className="text-foreground flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={centered}
              onChange={(e) => setCentered(e.target.checked)}
              className="border-input h-4 w-4 rounded"
            />
            {t("centered")}
          </label>

          {!centered ? (
            <fieldset className="grid grid-cols-2 gap-3">
              <legend className="text-foreground col-span-2 mb-1 text-sm font-medium">
                {t("placementLabel")}
              </legend>
              {(["x", "y", "w", "h"] as const).map((k) => (
                <div key={k}>
                  <label
                    htmlFor={`insert-svg-${k}`}
                    className="text-muted-foreground mb-1 block text-xs"
                  >
                    {t(`field_${k}`)}
                  </label>
                  <input
                    id={`insert-svg-${k}`}
                    type="number"
                    value={placement[k]}
                    onChange={setNum(k)}
                    className="border-input bg-background focus:ring-ring w-full rounded-md border px-3 py-2 text-sm focus:ring-2 focus:outline-none"
                  />
                </div>
              ))}
            </fieldset>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="border-input hover:bg-muted rounded-md border px-4 py-2 text-sm"
            >
              {t("cancel")}
            </button>
            <button
              type="submit"
              disabled={!canApply}
              className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-4 py-2 text-sm disabled:opacity-50"
            >
              {t("apply")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

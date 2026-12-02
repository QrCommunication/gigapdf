"use client";

import { useModalDialog } from "@/hooks/use-modal-dialog";

import React, { useState } from "react";
import { useTranslations } from "next-intl";
import { X, Loader2, PanelTop } from "lucide-react";
import type { HeaderFooterSpec } from "@qrcommunication/gigapdf-lib";
import type { HeaderFooterKind } from "./lib/page-headers-footers";

export interface HeadersFootersDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Apply a header/footer band to the current document. The editor bakes the
   * spec onto the live PDF and persists it (mirrors the watermark apply flow).
   */
  onApply: (kind: HeaderFooterKind, spec: HeaderFooterSpec) => void;
  /** Remove every header/footer band of the given kind from the document. */
  onRemove: (kind: HeaderFooterKind) => void;
  /**
   * Optional text to seed the editor with — used by the Word auto-detect flow
   * to pre-fill the band the document originally carried.
   */
  initialHeaderText?: string;
  initialFooterText?: string;
  /** Whether an apply/remove operation is currently running (disables actions). */
  busy?: boolean;
}

type Align = "left" | "center" | "right";

const ALIGNMENTS: Align[] = ["left", "center", "right"];

/** Clamp a 0–255 channel into the 0..1 range the engine expects. */
function channel01(value: number): number {
  return Math.min(1, Math.max(0, value / 255));
}

/** Map a `#rrggbb` hex string to an `[r, g, b]` triple in `0..1` per channel. */
function hexToRgb01(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m || !m[1]) return [0, 0, 0];
  const int = parseInt(m[1], 16);
  return [channel01((int >> 16) & 0xff), channel01((int >> 8) & 0xff), channel01(int & 0xff)];
}

/**
 * HeadersFootersDialog — Word-style running headers & footers. Edits one
 * {@link HeaderFooterSpec} at a time, switching between the header and footer
 * "band". Text supports the `{{page}}` / `{{pages}}` tokens (substituted by the
 * engine per page). Colour is opt-in (a checkbox gates the picker; when off the
 * `color` field is omitted so the engine default — black — applies).
 */
export function HeadersFootersDialog({
  open,
  onClose,
  onApply,
  onRemove,
  initialHeaderText = "",
  initialFooterText = "",
  busy = false,
}: HeadersFootersDialogProps) {
  const t = useTranslations("editor.headersFooters");

  const [band, setBand] = useState<HeaderFooterKind>("header");
  const [headerText, setHeaderText] = useState(initialHeaderText);
  const [footerText, setFooterText] = useState(initialFooterText);
  const [align, setAlign] = useState<Align>("center");
  const [fontSize, setFontSize] = useState(10);
  const [useColor, setUseColor] = useState(false);
  const [color, setColor] = useState("#000000");
  const [pageRangeInput, setPageRangeInput] = useState("");
  const [showOnFirstPage, setShowOnFirstPage] = useState(true);

  const text = band === "header" ? headerText : footerText;
  const setText = band === "header" ? setHeaderText : setFooterText;

  // Parse an inclusive 1-based "first-last" range; a single number is treated as
  // [n, n]. Empty / unparsable input means "every page" (undefined → engine
  // default, which is the whole document).
  const parsePageRange = (raw: string): [number, number] | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const range = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const first = Number(range[1]);
      const last = Number(range[2]);
      return first <= last ? [first, last] : [last, first];
    }
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return [n, n];
    }
    return undefined;
  };

  const buildSpec = (): HeaderFooterSpec => {
    const spec: HeaderFooterSpec = {
      text: text.trim(),
      align,
      fontSize,
      showOnFirstPage,
    };
    const pageRange = parsePageRange(pageRangeInput);
    if (pageRange) spec.pageRange = pageRange;
    // Colour is opt-in: omit `color` entirely when unchecked so the engine
    // default (black) applies, rather than forcing [0,0,0].
    if (useColor) spec.color = hexToRgb01(color);
    return spec;
  };

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    onApply(band, buildSpec());
  };

  const handleRemove = () => {
    if (busy) return;
    onRemove(band);
  };

  const dialogRef = useModalDialog(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="headers-footers-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="border-border bg-background relative flex w-full max-w-md flex-col rounded-xl border shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2">
            <PanelTop size={18} className="text-muted-foreground" />
            <h2 id="headers-footers-dialog-title" className="text-foreground text-lg font-semibold">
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
          {/* Band switch: header vs footer */}
          <fieldset>
            <legend className="text-foreground mb-1 block text-sm font-medium">
              {t("bandLabel")}
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {(["header", "footer"] as const).map((b) => (
                <label
                  key={b}
                  className={`flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${
                    band === b
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-input text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="hf-band"
                    value={b}
                    checked={band === b}
                    onChange={() => setBand(b)}
                    className="sr-only"
                  />
                  {b === "header" ? t("bandHeader") : t("bandFooter")}
                </label>
              ))}
            </div>
          </fieldset>

          <div>
            <label className="text-foreground mb-1 block text-sm font-medium">
              {t("textLabel")}
            </label>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("textPlaceholder")}
              className="border-input bg-background focus:ring-ring w-full rounded-md border px-3 py-2 text-sm focus:ring-2 focus:outline-none"
              required
            />
            <p className="text-muted-foreground mt-1 text-xs">{t("tokenHint")}</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-foreground mb-1 block text-sm font-medium">
                {t("alignLabel")}
              </label>
              <select
                value={align}
                onChange={(e) => setAlign(e.target.value as Align)}
                className="border-input bg-background focus:ring-ring w-full rounded-md border px-3 py-2 text-sm focus:ring-2 focus:outline-none"
              >
                {ALIGNMENTS.map((a) => (
                  <option key={a} value={a}>
                    {t(`align.${a}`)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-foreground mb-1 block text-sm font-medium">
                {t("fontSizeLabel")}
              </label>
              <input
                type="number"
                min={6}
                max={48}
                value={fontSize}
                onChange={(e) =>
                  setFontSize(Math.min(48, Math.max(6, Number(e.target.value) || 10)))
                }
                className="border-input bg-background focus:ring-ring w-full rounded-md border px-3 py-2 text-sm focus:ring-2 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="text-foreground flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={useColor}
                onChange={(e) => setUseColor(e.target.checked)}
                className="accent-primary"
              />
              {t("colorLabel")}
            </label>
            {useColor && (
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                aria-label={t("colorPickerLabel")}
                className="border-input bg-background mt-2 h-9 w-16 cursor-pointer rounded-md border"
              />
            )}
          </div>

          <div>
            <label className="text-foreground mb-1 block text-sm font-medium">
              {t("pageRangeLabel")}
            </label>
            <input
              value={pageRangeInput}
              onChange={(e) => setPageRangeInput(e.target.value)}
              placeholder={t("pageRangePlaceholder")}
              className="border-input bg-background focus:ring-ring w-full rounded-md border px-3 py-2 text-sm focus:ring-2 focus:outline-none"
            />
          </div>

          <label className="text-foreground flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={showOnFirstPage}
              onChange={(e) => setShowOnFirstPage(e.target.checked)}
              className="accent-primary"
            />
            {t("showOnFirstPage")}
          </label>

          <div className="flex justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={handleRemove}
              disabled={busy}
              className="border-input text-destructive hover:bg-destructive/10 rounded-md border px-4 py-2 text-sm disabled:opacity-50"
            >
              {band === "header" ? t("removeHeader") : t("removeFooter")}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="border-input hover:bg-muted rounded-md border px-4 py-2 text-sm"
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                disabled={!text.trim() || busy}
                className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-2 rounded-md px-4 py-2 text-sm disabled:opacity-50"
              >
                {busy && <Loader2 size={14} className="animate-spin" />}
                {t("apply")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

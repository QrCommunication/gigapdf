"use client";

import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { useTranslations } from "next-intl";

interface ImageAltEditorProps {
  imageIndex: number;
  pageNumber: number;
  initialAlt: string | null;
  onSave: (args: { page: number; index: number; alt: string }) => Promise<void>;
}

type SaveState = "idle" | "saving" | "saved" | "error";

export function ImageAltEditor({
  imageIndex,
  pageNumber,
  initialAlt,
  onSave,
}: ImageAltEditorProps) {
  const t = useTranslations("editor.properties.image");
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const [draft, setDraft] = useState(initialAlt ?? "");
  const [state, setState] = useState<SaveState>("idle");

  useEffect(() => {
    setDraft(initialAlt ?? "");
    setState("idle");
  }, [imageIndex, pageNumber, initialAlt]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const alt = draft.trim();
    if (!alt || state === "saving") return;
    setState("saving");
    try {
      await onSave({ page: pageNumber, index: imageIndex, alt });
      setState("saved");
    } catch {
      setState("error");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 border-t pt-3">
      <label htmlFor={inputId} className="block text-xs font-medium">
        {t("altLabel")}
      </label>
      <p id={hintId} className="text-muted-foreground text-xs">
        {t("altHint")}
      </p>
      <textarea
        id={inputId}
        name="alt"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setState("idle");
        }}
        aria-describedby={hintId}
        required
        maxLength={2000}
        rows={3}
        className="bg-background focus-visible:outline-primary min-h-20 w-full resize-y rounded-md border px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
      />
      <button
        type="submit"
        disabled={state === "saving"}
        className="hover:bg-accent min-h-12 w-full rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50"
      >
        {state === "saving" ? t("altSaving") : t("altSave")}
      </button>
      {state === "saved" ? (
        <p role="status" aria-live="polite" className="text-muted-foreground text-xs">
          {t("altSaved")}
        </p>
      ) : null}
      {state === "error" ? (
        <p role="alert" className="text-destructive text-xs">
          {t("altError")}
        </p>
      ) : null}
    </form>
  );
}

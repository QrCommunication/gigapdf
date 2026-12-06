"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Progress } from "@giga-pdf/ui";
import type { LoadPhase } from "@/hooks/use-document";

/** Délai (ms) avant d'afficher l'indice « document volumineux » en phase analyzing. */
const SLOW_ANALYSIS_HINT_MS = 30_000;

export interface LoadingScreenProps {
  /** Progression 0 → 100 (déjà bornée/monotone côté hook). */
  value: number;
  /** Phase courante du pipeline de chargement. */
  phase: LoadPhase;
  /** Pages dont les éléments ont été fusionnés (phase `elements`). */
  pagesParsed: number;
  /** Total de pages à fusionner (phase `elements`). */
  pagesTotal: number;
}

/**
 * Animation décorative : trois « pages » empilées qui défilent. Purement
 * visuelle (aria-hidden) ; figée sous prefers-reduced-motion via globals.css.
 */
function LoadingPagesAnimation() {
  return (
    <div className="gp-loading-stack" aria-hidden="true">
      <div className="gp-loading-page" />
      <div className="gp-loading-page" />
      <div className="gp-loading-page" />
    </div>
  );
}

/**
 * Écran de chargement de l'éditeur PDF : barre de progression synchronisée aux
 * jalons réels du chargement (connecting → analyzing → elements → building) +
 * animation de pages. Présentationnel — aucune logique, juste l'affichage de la
 * progression fournie par `useDocument().loadProgress`.
 */
export function LoadingScreen({ value, phase, pagesParsed, pagesTotal }: LoadingScreenProps) {
  const t = useTranslations("editor");
  const pct = Math.round(value);
  // `idle` n'a pas de libellé dédié (phase transitoire avant tout chargement) :
  // on retombe sur `connecting` pour éviter une clé i18n manquante.
  const phaseKey = phase === "idle" ? "connecting" : phase;
  const label = t(`loadingScreen.${phaseKey}`);
  const showPages = phase === "elements" && pagesTotal > 0;

  // Indice « document volumineux » : l'analyse d'un PDF tout-image peut
  // légitimement durer ; passé un seuil, on détaille pourquoi la phase
  // `analyzing` piétine au lieu de laisser croire à un plantage.
  // `slowHintPhase` est ajusté au render quand la phase change (pattern React
  // sanctionné) et armé par un timer asynchrone — aucun setState synchrone
  // dans l'effet.
  const [slowHintPhase, setSlowHintPhase] = useState<LoadPhase | null>(null);
  if (phase !== "analyzing" && slowHintPhase !== null) {
    setSlowHintPhase(null);
  }
  useEffect(() => {
    if (phase !== "analyzing") return;
    const timer = setTimeout(() => setSlowHintPhase("analyzing"), SLOW_ANALYSIS_HINT_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  const showSlowHint = phase === "analyzing" && slowHintPhase === "analyzing";

  return (
    <div className="flex h-screen items-center justify-center">
      <div className="flex flex-col items-center gap-6">
        <LoadingPagesAnimation />

        <div className="flex flex-col items-center gap-1 text-center">
          <p className="text-foreground text-sm font-medium">{label}</p>
          {showPages && (
            <p className="text-muted-foreground text-xs">
              {t("loadingScreen.pages", { parsed: pagesParsed, total: pagesTotal })}
            </p>
          )}
          {showSlowHint && (
            <p className="text-muted-foreground text-xs">{t("loadingScreen.slowAnalysis")}</p>
          )}
        </div>

        <Progress value={pct} className="w-72" aria-label={t("loadingScreen.aria")} />

        <p className="text-muted-foreground text-xs tabular-nums">
          {t("loadingScreen.percent", { value: pct })}
        </p>

        {/* Statut accessible : annonce la phase + la valeur aux lecteurs d'écran. */}
        <span className="sr-only" aria-live="polite">
          {t("loadingScreen.srStatus", { phase: label, value: pct })}
        </span>
      </div>
    </div>
  );
}

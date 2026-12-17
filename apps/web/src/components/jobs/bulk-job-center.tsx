"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import * as ui from "@giga-pdf/ui";
import {
  cancelBulkJob,
  dismissBulkJob,
  getBulkJobsSnapshot,
  subscribeBulkJobs,
  type BulkJob,
} from "@/lib/bulk-jobs";

/**
 * Centre des lots groupés : widget fixe, non bloquant, qui suit les lots du
 * store singleton. Il survit aux navigations client (monté dans le layout
 * applicatif) mais pas à un rechargement complet.
 */

const NAMESPACE = "documents.bulkJobs";
const EMPTY_JOBS: readonly BulkJob[] = [];
const getServerSnapshot = () => EMPTY_JOBS;

type Translate = (key: string, values?: Record<string, string | number>) => string;

function notifyFinished(job: BulkJob, t: Translate): void {
  const cancelled = job.status === "cancelled";
  const payload = {
    title: t(cancelled ? "cancelled" : "done"),
    description: cancelled
      ? t("cancelledDescription", { completed: job.completed, total: job.total })
      : t("finishedDescription", {
          completed: job.completed,
          total: job.total,
          failed: job.failed,
        }),
    ...(job.failed > 0 ? { variant: "destructive" as const } : {}),
  };
  try {
    if (typeof ui.toast === "function") ui.toast(payload);
  } catch {
    // Toast module-level indisponible : le lot reste affiché dans le centre
    // jusqu'au dismiss, qui sert alors de notification finale.
  }
}

function BulkJobCard({ job }: { job: BulkJob }) {
  const t = useTranslations(NAMESPACE);
  const running = job.status === "running";
  const percent = job.total > 0 ? Math.round((job.completed / job.total) * 100) : 0;

  return (
    <li className="pointer-events-auto rounded-lg border bg-background p-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{t(job.kind)}</span>
        {running ? (
          <ui.Button size="sm" variant="ghost" onClick={() => cancelBulkJob(job.id)}>
            {t("cancel")}
          </ui.Button>
        ) : (
          <ui.Button size="sm" variant="ghost" onClick={() => dismissBulkJob(job.id)}>
            {t("dismiss")}
          </ui.Button>
        )}
      </div>
      {job.total > 0 && (
        // La barre partagée attend un pourcentage ; ARIA conserve le compte
        // d'éléments traités pour les technologies d'assistance.
        <ui.Progress
          className="mt-2 h-2"
          value={percent}
          max={100}
          aria-valuenow={job.completed}
          aria-valuemax={job.total}
          aria-valuetext={t("progress", { completed: job.completed, total: job.total })}
        />
      )}
      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{t("progress", { completed: job.completed, total: job.total })}</span>
        <span role="status">{t(running ? "running" : job.status)}</span>
      </div>
      {job.failed > 0 && (
        <p className="mt-1 text-xs text-destructive">{t("failed", { count: job.failed })}</p>
      )}
    </li>
  );
}

export function BulkJobCenter() {
  const t = useTranslations(NAMESPACE);
  const jobs = useSyncExternalStore(subscribeBulkJobs, getBulkJobsSnapshot, getServerSnapshot);
  const notifiedRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(false);

  useEffect(() => {
    const notified = notifiedRef.current;
    if (!mountedRef.current) {
      // Premier passage : les lots déjà terminés restent affichés sans être
      // renotifiés (le centre a été monté après leur fin).
      mountedRef.current = true;
      for (const job of jobs) {
        if (job.status !== "running") notified.add(job.id);
      }
      return;
    }
    for (const job of jobs) {
      if (job.status === "running" || notified.has(job.id)) continue;
      notified.add(job.id);
      notifyFinished(job, t);
    }
  }, [jobs, t]);

  if (jobs.length === 0) return null;

  return (
    <aside
      aria-label={t("title")}
      className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2 sm:inset-x-auto sm:right-4 sm:w-80"
    >
      <ul className="flex flex-col gap-2">
        {jobs.map((job) => (
          <BulkJobCard key={job.id} job={job} />
        ))}
      </ul>
    </aside>
  );
}

/**
 * Store des lots groupés (copie / déplacement / suppression de documents).
 *
 * Singleton de module : les lots survivent aux navigations client (le module
 * n'est jamais réévalué) mais pas à un rechargement complet (F5) — rien n'est
 * persisté. L'UI s'y abonne via `useSyncExternalStore`.
 *
 * Sémantique d'un lot :
 *  - 3 items au plus traités en parallèle, par lot ;
 *  - `completed` compte les items traités (succès + échecs), `failed` les échecs ;
 *  - un échec n'arrête pas le lot ;
 *  - `cancelBulkJob` fige le lot à l'état `cancelled`, abort le signal transmis
 *    aux items en vol et ne démarre plus aucun item ;
 *  - à la fin d'un lot terminé, `gigapdf:documents-changed` est émis si au
 *    moins un item a été traité ; après une annulation, un passage réconcilie
 *    la liste après le règlement côté client des requêtes déjà parties.
 */

import { clientLogger } from "./client-logger";

export type BulkJobKind = "copy" | "move" | "delete";
export type BulkJobStatus = "running" | "done" | "cancelled";

export interface BulkJob {
  id: string;
  kind: BulkJobKind;
  total: number;
  completed: number;
  failed: number;
  status: BulkJobStatus;
}

export interface BulkJobOptions {
  kind: BulkJobKind;
  items: readonly string[];
  prepare?: (signal: AbortSignal) => Promise<void>;
  runItem: (id: string, index: number, signal: AbortSignal) => Promise<void>;
}

/** Événement `window` émis quand un lot a modifié des documents. */
export const DOCUMENTS_CHANGED_EVENT = "gigapdf:documents-changed";

const CONCURRENCY = 3;

interface JobRuntime {
  job: BulkJob;
  controller: AbortController;
  refreshAfterCancel: boolean;
}

const runtimes = new Map<string, JobRuntime>();
const listeners = new Set<() => void>();
let snapshot: readonly BulkJob[] = [];
let jobCounter = 0;

function publish(): void {
  snapshot = Array.from(runtimes.values(), (runtime) => runtime.job);
  for (const listener of [...listeners]) listener();
}

function emitDocumentsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DOCUMENTS_CHANGED_EVENT));
}

function finish(
  runtime: JobRuntime,
  status: BulkJobStatus,
  counters?: Pick<BulkJob, "completed" | "failed">,
): void {
  if (runtime.job.status !== "running") return;
  runtime.job = { ...runtime.job, ...counters, status };
  publish();
  if (runtime.job.completed > 0) emitDocumentsChanged();
}

async function run(
  runtime: JobRuntime,
  queue: readonly string[],
  prepare: BulkJobOptions["prepare"],
  runItem: BulkJobOptions["runItem"],
): Promise<void> {
  const signal = runtime.controller.signal;

  if (queue.length === 0) {
    finish(runtime, "done");
    return;
  }

  if (prepare) {
    try {
      await prepare(signal);
    } catch (error) {
      if (runtime.job.status === "cancelled") {
        if (runtime.refreshAfterCancel) {
          runtime.refreshAfterCancel = false;
          emitDocumentsChanged();
        }
        return;
      }
      clientLogger.error("bulk-jobs.prepare-failed", error);
      finish(runtime, "done", { completed: 0, failed: queue.length });
      return;
    }
  }

  let next = 0;
  const worker = async (): Promise<void> => {
    while (runtime.job.status === "running") {
      const index = next++;
      const item = queue[index];
      if (item === undefined) return;
      let failed = false;
      try {
        await runItem(item, index, signal);
      } catch (error) {
        failed = true;
        if (!signal.aborted) {
          clientLogger.error("bulk-jobs.item-failed", error, {
            jobId: runtime.job.id,
            itemId: item,
            index,
          });
        }
      }
      if (runtime.job.status !== "running") return;
      runtime.job = {
        ...runtime.job,
        completed: runtime.job.completed + 1,
        failed: runtime.job.failed + (failed ? 1 : 0),
      };
      publish();
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  if (runtime.job.status === "cancelled") {
    if (runtime.refreshAfterCancel) {
      runtime.refreshAfterCancel = false;
      emitDocumentsChanged();
    }
    return;
  }
  finish(runtime, "done");
}

/**
 * Démarre un lot et renvoie son identifiant. Le lot apparaît immédiatement
 * dans le snapshot avec `status: "running"` ; son exécution se poursuit en
 * arrière-plan, y compris après la fin de l'appelant.
 */
export function startBulkJob({ kind, items, prepare, runItem }: BulkJobOptions): string {
  const queue = Array.from(items);
  const id = `bulk-job-${++jobCounter}`;
  const runtime: JobRuntime = {
    job: { id, kind, total: queue.length, completed: 0, failed: 0, status: "running" },
    controller: new AbortController(),
    refreshAfterCancel: false,
  };
  runtimes.set(id, runtime);
  publish();
  void run(runtime, queue, prepare, runItem);
  return id;
}

/** Snapshot courant, stable (même référence) tant qu'aucun lot ne change. */
export function getBulkJobsSnapshot(): readonly BulkJob[] {
  return snapshot;
}

export function subscribeBulkJobs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Annule un lot en cours : les items restants ne seront jamais démarrés. */
export function cancelBulkJob(id: string): void {
  const runtime = runtimes.get(id);
  if (!runtime || runtime.job.status !== "running") return;
  runtime.job = { ...runtime.job, status: "cancelled" };
  runtime.refreshAfterCancel = true;
  runtime.controller.abort();
  publish();
}

/** Retire du snapshot un lot terminé (`done` ou `cancelled`). */
export function dismissBulkJob(id: string): void {
  const runtime = runtimes.get(id);
  if (!runtime || runtime.job.status === "running") return;
  runtimes.delete(id);
  publish();
}

/**
 * Tests du store de lots groupés (`startBulkJob` & co).
 *
 * Le store est un singleton de module : chaque test recharge le module
 * (`vi.resetModules()` + import dynamique) pour repartir d'un état neuf, sans
 * exposer de fonction de reset dans l'API publique.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type BulkJobsModule = typeof import("../bulk-jobs");

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason?: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Accès indexé sûr (`noUncheckedIndexedAccess`). */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`index ${index} hors limites`);
  return item;
}

/** Laisse la boucle d'événements vider les micro-tâches du lot. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

let store: BulkJobsModule;

beforeEach(async () => {
  vi.resetModules();
  store = await import("../bulk-jobs");
});

function jobOf(id: string) {
  const job = store.getBulkJobsSnapshot().find((candidate) => candidate.id === id);
  if (!job) throw new Error(`lot ${id} absent du snapshot`);
  return job;
}

describe("startBulkJob — progression", () => {
  it("expose le lot dès le démarrage puis incrémente completed à chaque item traité", async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const runItem = vi.fn((_id: string, index: number) => at(gates, index).promise);

    const id = store.startBulkJob({ kind: "copy", items: ["a", "b", "c", "d"], runItem });

    expect(store.getBulkJobsSnapshot()).toEqual([
      { id, kind: "copy", total: 4, completed: 0, failed: 0, status: "running" },
    ]);
    expect(runItem).toHaveBeenCalledWith("a", 0, expect.any(AbortSignal));

    at(gates, 0).resolve();
    await flush();
    expect(jobOf(id)).toMatchObject({ completed: 1, failed: 0, status: "running" });

    at(gates, 1).resolve();
    at(gates, 2).resolve();
    await flush();
    expect(jobOf(id)).toMatchObject({ completed: 3, failed: 0, status: "running" });

    at(gates, 3).resolve();
    await flush();
    expect(jobOf(id)).toEqual({
      id,
      kind: "copy",
      total: 4,
      completed: 4,
      failed: 0,
      status: "done",
    });
    expect(runItem).toHaveBeenCalledTimes(4);
  });

  it("termine immédiatement un lot sans item, sans appeler prepare", async () => {
    const prepare = vi.fn(async () => {});
    const runItem = vi.fn(async () => {});

    const id = store.startBulkJob({ kind: "delete", items: [], prepare, runItem });

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(jobOf(id)).toEqual({
      id,
      kind: "delete",
      total: 0,
      completed: 0,
      failed: 0,
      status: "done",
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(runItem).not.toHaveBeenCalled();
  });
});

describe("startBulkJob — concurrence", () => {
  it("ne traite jamais plus de 3 items en parallèle", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const runItem = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
    });

    const id = store.startBulkJob({
      kind: "move",
      items: Array.from({ length: 12 }, (_, index) => `item-${index}`),
      runItem,
    });

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(runItem).toHaveBeenCalledTimes(12);
    expect(maxInFlight).toBe(3);
    expect(jobOf(id).completed).toBe(12);
  });
});

describe("startBulkJob — échecs", () => {
  it("poursuit le lot malgré les échecs partiels", async () => {
    const runItem = vi.fn(async (_id: string, index: number) => {
      if (index % 2 === 1) throw new Error(`échec ${index}`);
    });

    const id = store.startBulkJob({
      kind: "delete",
      items: ["a", "b", "c", "d", "e"],
      runItem,
    });

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(jobOf(id)).toEqual({
      id,
      kind: "delete",
      total: 5,
      completed: 5,
      failed: 2,
      status: "done",
    });
    expect(runItem).toHaveBeenCalledTimes(5);
  });

  it("compte un item qui échoue comme traité", async () => {
    const gate = deferred();
    const id = store.startBulkJob({
      kind: "copy",
      items: ["a", "b"],
      runItem: (_id, index) => (index === 0 ? gate.promise : Promise.resolve()),
    });

    gate.reject(new Error("boom"));
    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(jobOf(id)).toMatchObject({ completed: 2, failed: 1 });
  });
});

describe("startBulkJob — prepare", () => {
  it("exécute prepare une seule fois, avant le premier item", async () => {
    const order: string[] = [];
    const prepare = vi.fn(async () => {
      order.push("prepare");
    });
    const runItem = vi.fn(async (id: string) => {
      order.push(id);
    });

    const id = store.startBulkJob({
      kind: "move",
      items: ["a", "b", "c", "d"],
      prepare,
      runItem,
    });

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(order).toEqual(["prepare", "a", "b", "c", "d"]);
  });

  it("signale les items en échec sans les compter traités si prepare échoue", async () => {
    const prepare = vi.fn(async () => {
      throw new Error("destination indisponible");
    });
    const runItem = vi.fn(async () => {});

    const id = store.startBulkJob({
      kind: "copy",
      items: ["a", "b", "c"],
      prepare,
      runItem,
    });

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(runItem).not.toHaveBeenCalled();
    expect(jobOf(id)).toEqual({
      id,
      kind: "copy",
      total: 3,
      completed: 0,
      failed: 3,
      status: "done",
    });
  });

  it("annule pendant prepare sans lancer le moindre item", async () => {
    const gate = deferred();
    const prepare = vi.fn(() => gate.promise);
    const runItem = vi.fn(async () => {});

    const id = store.startBulkJob({ kind: "delete", items: ["a"], prepare, runItem });
    await flush();
    store.cancelBulkJob(id);

    expect(jobOf(id).status).toBe("cancelled");
    gate.resolve();
    await flush();
    expect(runItem).not.toHaveBeenCalled();
    expect(jobOf(id)).toMatchObject({ completed: 0, failed: 0, status: "cancelled" });
  });
});

describe("cancelBulkJob", () => {
  it("fige le lot, abort le signal et ne démarre plus aucun item", async () => {
    const gates = Array.from({ length: 5 }, () => deferred());
    const signals: AbortSignal[] = [];
    const runItem = vi.fn((_id: string, index: number, signal: AbortSignal) => {
      signals.push(signal);
      return at(gates, index).promise;
    });

    const id = store.startBulkJob({
      kind: "copy",
      items: ["a", "b", "c", "d", "e"],
      runItem,
    });
    await flush();
    expect(runItem).toHaveBeenCalledTimes(3);

    at(gates, 0).resolve();
    await flush();
    expect(jobOf(id).completed).toBe(1);
    expect(runItem).toHaveBeenCalledTimes(4);

    store.cancelBulkJob(id);
    expect(jobOf(id).status).toBe("cancelled");
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(signals[0]).toBe(signals[3]);

    // Seules les gates des items démarrés ont un consommateur.
    for (const gate of gates.slice(0, runItem.mock.calls.length)) {
      gate.reject(new DOMException("Aborted", "AbortError"));
    }
    await flush();

    expect(runItem).toHaveBeenCalledTimes(4);
    expect(jobOf(id)).toEqual({
      id,
      kind: "copy",
      total: 5,
      completed: 1,
      failed: 0,
      status: "cancelled",
    });
  });

  it("est sans effet sur un lot déjà terminé ou annulé", async () => {
    const id = store.startBulkJob({
      kind: "copy",
      items: ["a"],
      runItem: async () => {},
    });
    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));

    const listener = vi.fn();
    store.subscribeBulkJobs(listener);
    store.cancelBulkJob(id);
    store.cancelBulkJob("lot-inconnu");

    expect(jobOf(id).status).toBe("done");
    expect(listener).not.toHaveBeenCalled();
  });

  it("n'annule que le lot visé", async () => {
    const gates = [deferred(), deferred()];
    const signals: AbortSignal[] = [];
    const runItem = (itemId: string, _index: number, signal: AbortSignal) => {
      signals.push(signal);
      return itemId === "a" ? at(gates, 0).promise : at(gates, 1).promise;
    };

    const first = store.startBulkJob({ kind: "copy", items: ["a"], runItem });
    const second = store.startBulkJob({ kind: "move", items: ["b"], runItem });
    await flush();

    store.cancelBulkJob(first);
    expect(jobOf(first).status).toBe("cancelled");
    expect(jobOf(second).status).toBe("running");
    expect(at(signals, 0).aborted).toBe(true);
    expect(at(signals, 1).aborted).toBe(false);

    at(gates, 1).resolve();
    await vi.waitFor(() => expect(jobOf(second).status).toBe("done"));
  });
});

describe("dismissBulkJob", () => {
  it("retire un lot terminé et laisse un lot en cours", async () => {
    const gate = deferred();
    const running = store.startBulkJob({ kind: "copy", items: ["a"], runItem: () => gate.promise });
    const finished = store.startBulkJob({
      kind: "move",
      items: ["b"],
      runItem: async () => {},
    });
    await vi.waitFor(() => expect(jobOf(finished).status).toBe("done"));

    store.dismissBulkJob(running);
    expect(store.getBulkJobsSnapshot().map((job) => job.id)).toEqual([running, finished]);

    store.dismissBulkJob(finished);
    expect(store.getBulkJobsSnapshot().map((job) => job.id)).toEqual([running]);

    store.dismissBulkJob("lot-inconnu");
    expect(store.getBulkJobsSnapshot()).toHaveLength(1);

    store.cancelBulkJob(running);
    store.dismissBulkJob(running);
    expect(store.getBulkJobsSnapshot()).toEqual([]);
    gate.resolve();
    await flush();
  });
});

describe("abonnement", () => {
  it("notifie à chaque changement et cesse après désabonnement", async () => {
    const listener = vi.fn();
    const unsubscribe = store.subscribeBulkJobs(listener);

    const id = store.startBulkJob({
      kind: "copy",
      items: ["a", "b"],
      runItem: async () => {},
    });
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    const callsWhenDone = listener.mock.calls.length;
    expect(callsWhenDone).toBeGreaterThan(1);

    unsubscribe();
    unsubscribe();
    store.dismissBulkJob(id);
    expect(listener).toHaveBeenCalledTimes(callsWhenDone);
    expect(store.getBulkJobsSnapshot()).toEqual([]);
  });

  it("notifie tous les listeners et n'en garde aucun après désabonnement", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = store.subscribeBulkJobs(first);
    store.subscribeBulkJobs(second);

    const id = store.startBulkJob({ kind: "copy", items: [], runItem: async () => {} });
    expect(jobOf(id).status).toBe("done");
    const firstCalls = first.mock.calls.length;
    const secondCalls = second.mock.calls.length;
    expect(firstCalls).toBeGreaterThan(0);
    expect(secondCalls).toBe(firstCalls);

    unsubscribeFirst();
    store.dismissBulkJob(id);
    expect(first).toHaveBeenCalledTimes(firstCalls);
    expect(second).toHaveBeenCalledTimes(secondCalls + 1);
    expect(store.getBulkJobsSnapshot()).toEqual([]);
  });

  it("renvoie une référence de snapshot stable tant que rien ne change", async () => {
    const empty = store.getBulkJobsSnapshot();
    expect(store.getBulkJobsSnapshot()).toBe(empty);

    const id = store.startBulkJob({
      kind: "copy",
      items: ["a"],
      runItem: async () => {},
    });
    const created = store.getBulkJobsSnapshot();
    expect(created).not.toBe(empty);
    expect(store.getBulkJobsSnapshot()).toBe(created);

    const jobBefore = jobOf(id);
    await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
    expect(jobOf(id)).not.toBe(jobBefore);
    expect(jobBefore.status).toBe("running");
  });
});

describe("événement gigapdf:documents-changed", () => {
  function listenForChanges() {
    const listener = vi.fn();
    window.addEventListener("gigapdf:documents-changed", listener);
    return {
      listener,
      stop: () => window.removeEventListener("gigapdf:documents-changed", listener),
    };
  }

  it("est émis une fois sur window à la fin d'un lot ayant traité au moins un item", async () => {
    const { listener, stop } = listenForChanges();
    try {
      const id = store.startBulkJob({
        kind: "copy",
        items: ["a", "b"],
        runItem: async () => {},
      });

      await vi.waitFor(() => expect(jobOf(id).status).toBe("done"));
      expect(listener).toHaveBeenCalledTimes(1);
      const event = at(listener.mock.calls, 0)[0] as CustomEvent;
      expect(event).toBeInstanceOf(CustomEvent);
      expect(event.type).toBe("gigapdf:documents-changed");
      expect(jobOf(id).status).toBe("done");
    } finally {
      stop();
    }
  });

  it("est émis une seule fois à l'annulation après le règlement des items en vol", async () => {
    const { listener, stop } = listenForChanges();
    try {
      const gates = [deferred(), deferred()];
      const id = store.startBulkJob({
        kind: "delete",
        items: ["a", "b"],
        runItem: (_itemId, index) => at(gates, index).promise,
      });
      await flush();
      at(gates, 0).resolve();
      await flush();
      expect(listener).not.toHaveBeenCalled();

      store.cancelBulkJob(id);
      expect(listener).not.toHaveBeenCalled();
      at(gates, 1).resolve();
      await flush();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it("est émis après l'annulation si un item en vol aboutit, mais pas pour un lot vide", async () => {
    const { listener, stop } = listenForChanges();
    try {
      const gate = deferred();
      const cancelled = store.startBulkJob({
        kind: "copy",
        items: ["a"],
        runItem: () => gate.promise,
      });
      await flush();
      store.cancelBulkJob(cancelled);

      const empty = store.startBulkJob({ kind: "move", items: [], runItem: async () => {} });
      await vi.waitFor(() => expect(jobOf(empty).status).toBe("done"));

      gate.resolve();
      await flush();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});

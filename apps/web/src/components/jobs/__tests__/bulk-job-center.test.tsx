/**
 * Tests du centre de lots : widget fixe, non bloquant, branché sur le store
 * via `useSyncExternalStore`.
 *
 * `next-intl` est mocké pour exposer clé + valeurs ICU telles que le composant
 * les demande ; le toast module-level de `@giga-pdf/ui` est remplacé par un spy
 * (les composants Button / Progress restent les vrais).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkJobCenter } from "../bulk-job-center";
import {
  cancelBulkJob,
  dismissBulkJob,
  getBulkJobsSnapshot,
  startBulkJob,
} from "@/lib/bulk-jobs";

const { namespaces, toastMock } = vi.hoisted(() => ({
  namespaces: [] as string[],
  toastMock: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => {
    namespaces.push(namespace);
    return (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key;
  },
}));

vi.mock("@giga-pdf/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: toastMock,
}));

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

/** Vide les micro-tâches du lot dans un `act` (mises à jour React incluses). */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  namespaces.length = 0;
  toastMock.mockReset();
});

afterEach(() => {
  act(() => {
    for (const job of getBulkJobsSnapshot()) {
      cancelBulkJob(job.id);
      dismissBulkJob(job.id);
    }
  });
});

describe("BulkJobCenter — affichage", () => {
  it("ne rend rien tant qu'aucun lot n'est connu", () => {
    const { container } = render(<BulkJobCenter />);

    expect(container).toBeEmptyDOMElement();
    expect(namespaces).toEqual(["documents.bulkJobs"]);
  });

  it("affiche la progression completed/total, les échecs et le statut", async () => {
    const gates = [deferred(), deferred(), deferred()];
    startBulkJob({
      kind: "copy",
      items: ["a", "b", "c"],
      runItem: (_id, index) => at(gates, index).promise,
    });
    render(<BulkJobCenter />);

    expect(screen.getByRole("complementary", { name: "title" })).toBeInTheDocument();
    expect(screen.getByText("copy")).toBeInTheDocument();
    expect(screen.getByText("running")).toBeInTheDocument();
    expect(screen.getByText('progress {"completed":0,"total":3}')).toBeInTheDocument();
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "3");
    expect(screen.queryByText(/^failed/)).not.toBeInTheDocument();

    at(gates, 0).resolve();
    await settle();
    expect(screen.getByText('progress {"completed":1,"total":3}')).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(screen.getByRole("progressbar").firstElementChild).toHaveStyle({
      transform: "translateX(-67%)",
    });

    at(gates, 1).reject(new Error("boom"));
    await settle();
    expect(screen.getByText('progress {"completed":2,"total":3}')).toBeInTheDocument();
    expect(screen.getByText('failed {"count":1}')).toBeInTheDocument();

    at(gates, 2).resolve();
    await settle();
    expect(screen.getByText('progress {"completed":3,"total":3}')).toBeInTheDocument();
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.queryByText("running")).not.toBeInTheDocument();
  });

  it("affiche chaque lot avec son propre kind", () => {
    const first = deferred();
    const second = deferred();
    startBulkJob({ kind: "copy", items: ["a"], runItem: () => first.promise });
    startBulkJob({ kind: "delete", items: ["b"], runItem: () => second.promise });
    render(<BulkJobCenter />);

    expect(screen.getByText("copy")).toBeInTheDocument();
    expect(screen.getByText("delete")).toBeInTheDocument();
    expect(screen.getAllByRole("progressbar")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "cancel" })).toHaveLength(2);
  });
});

describe("BulkJobCenter — annulation et dismiss", () => {
  it("annule un lot en cours sans démarrer les items restants", async () => {
    const gates = Array.from({ length: 5 }, () => deferred());
    const runItem = vi.fn((_id: string, index: number) => at(gates, index).promise);
    startBulkJob({ kind: "delete", items: ["a", "b", "c", "d", "e"], runItem });
    render(<BulkJobCenter />);

    expect(screen.getByRole("button", { name: "cancel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "dismiss" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await settle();

    expect(screen.getByText("cancelled")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "cancel" })).not.toBeInTheDocument();
    expect(runItem).toHaveBeenCalledTimes(3);
    expect(screen.getByText('progress {"completed":0,"total":5}')).toBeInTheDocument();
  });

  it("retire un lot terminé", async () => {
    startBulkJob({ kind: "move", items: ["a"], runItem: async () => {} });
    render(<BulkJobCenter />);

    await waitFor(() => expect(screen.getByText("done")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "cancel" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(getBulkJobsSnapshot()).toEqual([]);
  });
});

describe("BulkJobCenter — non bloquant", () => {
  it("laisse cliquables les éléments situés derrière le widget", () => {
    const onOutsideClick = vi.fn();
    const gate = deferred();
    startBulkJob({ kind: "copy", items: ["a"], runItem: () => gate.promise });
    render(
      <>
        <button onClick={onOutsideClick}>outside</button>
        <BulkJobCenter />
      </>,
    );

    const region = screen.getByRole("complementary", { name: "title" });
    expect(region.className).toContain("fixed");
    expect(region.className).toContain("pointer-events-none");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "outside" }));

    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "cancel" })).toBeInTheDocument();
  });
});

describe("BulkJobCenter — notification finale", () => {
  it("notifie via le toast module-level et émet gigapdf:documents-changed", async () => {
    const onChanged = vi.fn();
    window.addEventListener("gigapdf:documents-changed", onChanged);
    try {
      render(<BulkJobCenter />);
      await act(async () => {
        startBulkJob({ kind: "copy", items: ["a", "b"], runItem: async () => {} });
      });

      await waitFor(() => expect(screen.getByText("done")).toBeInTheDocument());

      expect(toastMock).toHaveBeenCalledTimes(1);
      expect(toastMock).toHaveBeenCalledWith({
        title: "done",
        description: 'finishedDescription {"completed":2,"total":2,"failed":0}',
      });
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("gigapdf:documents-changed", onChanged);
    }
  });

  it("signale les échecs dans la notification", async () => {
    render(<BulkJobCenter />);
    await act(async () => {
      startBulkJob({
        kind: "delete",
        items: ["a", "b"],
        runItem: async (_id, index) => {
          if (index === 1) throw new Error("boom");
        },
      });
    });

    await waitFor(() => expect(screen.getByText("done")).toBeInTheDocument());

    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith({
      title: "done",
      description: 'finishedDescription {"completed":2,"total":2,"failed":1}',
      variant: "destructive",
    });
  });

  it("notifie l'annulation", async () => {
    const gates = Array.from({ length: 5 }, () => deferred());
    const runItem = vi.fn((_id: string, index: number) => at(gates, index).promise);
    startBulkJob({ kind: "move", items: ["a", "b", "c", "d", "e"], runItem });
    render(<BulkJobCenter />);

    at(gates, 0).resolve();
    await settle();
    expect(toastMock).not.toHaveBeenCalled();
    expect(runItem).toHaveBeenCalledTimes(4);

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    await settle();

    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledWith({
      title: "cancelled",
      description: 'cancelledDescription {"completed":1,"total":5}',
    });

    for (const gate of gates.slice(0, 4)) gate.resolve();
    await settle();
    expect(runItem).toHaveBeenCalledTimes(4);
  });

  it("garde le lot affiché et retirable si le toast module-level échoue", async () => {
    toastMock.mockImplementation(() => {
      throw new Error("toast indisponible");
    });
    render(<BulkJobCenter />);
    await act(async () => {
      startBulkJob({ kind: "copy", items: ["a"], runItem: async () => {} });
    });

    await waitFor(() => expect(screen.getByText("done")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "dismiss" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("ne renotifie pas un lot déjà terminé au montage", async () => {
    startBulkJob({ kind: "copy", items: ["a"], runItem: async () => {} });
    await settle();

    render(<BulkJobCenter />);

    expect(screen.getByText("done")).toBeInTheDocument();
    expect(toastMock).not.toHaveBeenCalled();
  });
});

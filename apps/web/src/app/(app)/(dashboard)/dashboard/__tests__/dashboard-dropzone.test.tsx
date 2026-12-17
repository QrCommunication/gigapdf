/**
 * Tests de la zone de drop de la page d'accueil /dashboard :
 *  - un PDF déposé emprunte exactement le pipeline d'upload existant
 *    (uploadDocument → téléchargement → saveDocument) ;
 *  - un fichier non-PDF est refusé (aucun transfert, message d'erreur) ;
 *  - un drag sans payload « Files » (drag interne) est ignoré ;
 *  - l'overlay de drop est nettoyé après le drop (compteur de profondeur à 0) ;
 *  - plusieurs fichiers déposés sont traités séquentiellement.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

// ─── État partagé avec la factory vi.mock (hoisté) ──────────────────────────
const h = vi.hoisted(() => ({
  uploadDocumentMock: vi.fn(),
  saveDocumentMock: vi.fn(),
  listDocumentsMock: vi.fn(),
  getQuotaMock: vi.fn(),
  getAuthTokenMock: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/components/dashboard/stats-cards", () => ({ StatsCards: () => null }));

vi.mock("@/components/dashboard/document-grid", () => ({
  DocumentGrid: () => null,
}));

vi.mock("@/lib/api", () => ({
  getAuthToken: (...args: unknown[]) => h.getAuthTokenMock(...args),
  api: {
    listDocuments: (...args: unknown[]) => h.listDocumentsMock(...args),
    getQuota: (...args: unknown[]) => h.getQuotaMock(...args),
    uploadDocument: (...args: unknown[]) => h.uploadDocumentMock(...args),
    saveDocument: (...args: unknown[]) => h.saveDocumentMock(...args),
  },
}));

import DashboardPage from "../page";

type SaveDocumentParams = { name: string; file: Blob };

const pdfFile = (name = "doc.pdf") =>
  new File(["%PDF-1.4 test-bytes"], name, { type: "application/pdf" });

/** Payload de drag contenant des fichiers (ce que le navigateur expose). */
function fileDrag(files: File[]) {
  return { dataTransfer: { types: ["Files"], files } };
}

/** Drag interne (texte, URL, élément de la page) : aucun fichier. */
const internalDrag = {
  dataTransfer: { types: ["text/plain"], files: [] as File[] },
};

beforeEach(() => {
  h.uploadDocumentMock.mockReset();
  h.saveDocumentMock.mockReset();
  h.listDocumentsMock.mockReset();
  h.getQuotaMock.mockReset();
  h.getAuthTokenMock.mockReset();

  h.listDocumentsMock.mockResolvedValue({
    items: [],
    pagination: { total: 0, page: 1, per_page: 6, total_pages: 0 },
  });
  h.getQuotaMock.mockResolvedValue(null);
  h.uploadDocumentMock.mockResolvedValue({ document_id: "doc-1" });
  h.saveDocumentMock.mockResolvedValue({});
  h.getAuthTokenMock.mockResolvedValue("test-token");

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * Rend la page et attend la fin du chargement initial (skeletons → contenu).
 * Le titre est une cible de drop réaliste : l'événement bulle jusqu'à la zone.
 */
async function renderDashboard() {
  render(<DashboardPage />);
  return screen.findByText("title");
}

describe("DashboardPage — zone de drop", () => {
  it("fait passer un PDF déposé par le pipeline d'upload existant", async () => {
    const zone = await renderDashboard();
    const file = pdfFile();

    fireEvent.drop(zone, fileDrag([file]));

    await waitFor(() =>
      expect(h.uploadDocumentMock).toHaveBeenCalledTimes(1),
    );
    // Le fichier déposé est celui envoyé (même pipeline que l'input).
    expect(h.uploadDocumentMock.mock.calls[0]?.[0]).toBe(file);

    // Le pipeline complet suit : téléchargement du PDF puis sauvegarde.
    await waitFor(() => expect(h.saveDocumentMock).toHaveBeenCalledTimes(1));
    const params = h.saveDocumentMock.mock.calls[0]?.[0] as SaveDocumentParams;
    expect(params.name).toBe("doc");
  });

  it("refuse un fichier non-PDF sans lancer de transfert", async () => {
    const zone = await renderDashboard();

    fireEvent.drop(
      zone,
      fileDrag([new File(["hello"], "notes.txt", { type: "text/plain" })]),
    );

    await waitFor(() =>
      expect(screen.getByText("upload.error")).toBeInTheDocument(),
    );
    expect(h.uploadDocumentMock).not.toHaveBeenCalled();
    expect(h.saveDocumentMock).not.toHaveBeenCalled();
  });

  it("ignore un drag sans payload Files (drag interne)", async () => {
    const zone = await renderDashboard();

    fireEvent.dragEnter(zone, internalDrag);
    fireEvent.dragOver(zone, internalDrag);
    expect(screen.queryByText("import.dropTitle")).toBeNull();

    // Pas de preventDefault : le navigateur garde son comportement (pas de drop).
    const notCancelled = fireEvent.drop(zone, internalDrag);
    expect(notCancelled).toBe(true);
    expect(h.uploadDocumentMock).not.toHaveBeenCalled();
    expect(screen.queryByText("import.dropTitle")).toBeNull();
  });

  it("nettoie l'overlay après le drop et remet le compteur de profondeur à 0", async () => {
    const zone = await renderDashboard();

    expect(screen.queryByText("import.dropTitle")).toBeNull();

    // Deux entrées puis un seul leave : le curseur est toujours dans la zone.
    fireEvent.dragEnter(zone, fileDrag([]));
    fireEvent.dragEnter(zone, fileDrag([]));
    fireEvent.dragLeave(zone, fileDrag([]));
    expect(screen.getByText("import.dropTitle")).toBeInTheDocument();

    fireEvent.drop(zone, fileDrag([pdfFile()]));

    expect(screen.queryByText("import.dropTitle")).toBeNull();

    // Un leave tardif (événement en retard) ne doit pas réactiver l'overlay.
    fireEvent.dragLeave(zone, fileDrag([]));
    expect(screen.queryByText("import.dropTitle")).toBeNull();

    await waitFor(() =>
      expect(h.uploadDocumentMock).toHaveBeenCalledTimes(1),
    );
  });

  it("traite plusieurs fichiers déposés séquentiellement", async () => {
    const zone = await renderDashboard();
    const first = pdfFile("first.pdf");
    const second = pdfFile("second.pdf");

    const gate: { release: (() => void) | null } = { release: null };
    h.uploadDocumentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve({ document_id: "doc-1" });
        }),
    );

    fireEvent.drop(zone, fileDrag([first, second]));

    await waitFor(() =>
      expect(h.uploadDocumentMock).toHaveBeenCalledTimes(1),
    );
    expect(h.uploadDocumentMock.mock.calls[0]?.[0]).toBe(first);
    // Le second attend la fin du premier (pas de transfert concurrent).
    expect(h.saveDocumentMock).not.toHaveBeenCalled();

    gate.release?.();

    await waitFor(() =>
      expect(h.uploadDocumentMock).toHaveBeenCalledTimes(2),
    );
    expect(h.uploadDocumentMock.mock.calls[1]?.[0]).toBe(second);
  });

  it("garde le refus visible dans un lot mixte (non-PDF puis PDF valide)", async () => {
    const listResponse = {
      items: [],
      pagination: { total: 0, page: 1, per_page: 6, total_pages: 0 },
    };
    // 1er appel : chargement initial. 2e appel : rechargement qui suit le
    // fichier valide, retenu pour observer l'état AVANT sa fin (sinon un
    // bandeau pas encore effacé donnerait un faux vert).
    const gate: { release: (() => void) | null } = { release: null };
    h.listDocumentsMock.mockImplementationOnce(async () => listResponse);
    h.listDocumentsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve(listResponse);
        }),
    );

    const zone = await renderDashboard();
    const rejected = new File(["hello"], "notes.txt", { type: "text/plain" });
    const valid = pdfFile("valid.pdf");

    fireEvent.drop(zone, fileDrag([rejected, valid]));

    // Le non-PDF est refusé : seul le PDF valide part dans le pipeline.
    await waitFor(() =>
      expect(h.uploadDocumentMock).toHaveBeenCalledTimes(1),
    );
    expect(h.uploadDocumentMock.mock.calls[0]?.[0]).toBe(valid);
    await waitFor(() => expect(h.saveDocumentMock).toHaveBeenCalledTimes(1));

    // Le rechargement post-upload est en vol : l'ancien bandeau n'est plus là.
    await waitFor(() => expect(h.listDocumentsMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("upload.error")).toBeNull(),
    );

    gate.release?.();

    // Lot terminé : le refus du non-PDF doit toujours être affiché.
    await waitFor(() =>
      expect(screen.getByText("upload.error")).toBeInTheDocument(),
    );
    expect(h.uploadDocumentMock).toHaveBeenCalledTimes(1);
  });
});

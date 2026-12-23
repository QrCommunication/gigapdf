/**
 * ocr-dialog.test.tsx
 *
 * Garde-fou « faux succès » des chemins manuels editable et searchable : une
 * réponse 200 avec X-Ocr-Words-Added: 0 (échec embed, scripts non couverts ou
 * pages déjà textuelles) renvoie un blob INCHANGÉ. Le dialog ne doit ni
 * l'appliquer (onApplied), ni le télécharger, ni se fermer — il affiche une
 * erreur honnête adaptée au mode. Les succès editable et searchable
 * (wordsAdded > 0) restent inchangés.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// next-intl mock : namespacé, même SHAPE de factory que les autres tests du
// dossier (labels queryables : "editor.ocr.modeEditable", …).
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

const { mockOcr, mockMakeSearchable, mockMakeEditable, mockIsOcrAvailable, mockDownloadBlob } =
  vi.hoisted(() => ({
    mockOcr: vi.fn(),
    mockMakeSearchable: vi.fn(),
    mockMakeEditable: vi.fn(),
    mockIsOcrAvailable: vi.fn(),
    mockDownloadBlob: vi.fn(),
  }));

vi.mock("@giga-pdf/api", () => ({
  useOcrPdf: () => ({
    mutateAsync: mockOcr,
    isPending: false,
    isError: false,
    error: null,
    data: undefined,
    reset: vi.fn(),
  }),
  useMakeSearchablePdf: () => ({
    mutateAsync: mockMakeSearchable,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useMakeEditableOcrPdf: () => ({
    mutateAsync: mockMakeEditable,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useIsOcrAvailable: () => ({ mutateAsync: mockIsOcrAvailable }),
  downloadBlob: mockDownloadBlob,
}));

import { OcrDialog } from "../ocr-dialog";

afterEach(cleanup);

const unchangedBlob = new Blob(["%PDF-unchanged"], { type: "application/pdf" });
const ocrBlob = new Blob(["%PDF-ocr"], { type: "application/pdf" });

function baseProps(overrides: Partial<Parameters<typeof OcrDialog>[0]> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    currentFile: new File(["%PDF-fake"], "scan.pdf", { type: "application/pdf" }),
    ...overrides,
  };
}

/** Sélectionne le mode de sortie puis soumet le formulaire. */
function selectModeAndSubmit(mode: "searchable" | "editable", buttonKey: string) {
  fireEvent.click(screen.getByDisplayValue(mode));
  fireEvent.click(screen.getByText(`editor.ocr.${buttonKey}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsOcrAvailable.mockResolvedValue(true);
});

describe("OcrDialog — editable avec wordsAdded = 0 (blob inchangé)", () => {
  beforeEach(() => {
    mockMakeEditable.mockResolvedValue({
      blob: unchangedBlob,
      pagesProcessed: 1,
      wordsAdded: 0,
      masksAdded: 0,
    });
  });

  it("n'applique PAS le blob, ne ferme PAS le dialog et affiche une erreur honnête", async () => {
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");

    await waitFor(() => {
      expect(mockMakeEditable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/aucun texte éditable/i)).toBeInTheDocument();
    });

    expect(props.onApplied).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("annonce les lignes laissées en pixels quand AUCUNE n'a pu être rendue éditable sans risque", async () => {
    // 0 mot ajouté + linesSkipped > 0 : le texte a bien été reconnu, mais aucun
    // patch n'a pu être écrit sans abîmer la page (tampon, signature, zone
    // graphique, résidu d'encre). Le message ne doit pas dire « aucun texte ».
    mockMakeEditable.mockResolvedValue({
      blob: unchangedBlob,
      pagesProcessed: 1,
      wordsAdded: 0,
      masksAdded: 0,
      linesSkipped: 4,
    });
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");

    await waitFor(() => {
      expect(mockMakeEditable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByText(/aucune n'a pu être rendue éditable sans abîmer la page/i),
      ).toBeInTheDocument();
    });

    expect(screen.queryByText(/aucun texte éditable/i)).not.toBeInTheDocument();
    expect(props.onApplied).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("ne télécharge PAS le blob et ne ferme PAS le dialog sans onApplied (fallback download)", async () => {
    const props = baseProps();
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");

    await waitFor(() => {
      expect(mockMakeEditable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/aucun texte éditable/i)).toBeInTheDocument();
    });

    expect(mockDownloadBlob).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("efface l'erreur et applique normalement quand un nouvel essai produit des mots", async () => {
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");
    await waitFor(() => {
      expect(screen.getByText(/aucun texte éditable/i)).toBeInTheDocument();
    });

    mockMakeEditable.mockResolvedValue({
      blob: ocrBlob,
      pagesProcessed: 1,
      wordsAdded: 12,
      masksAdded: 2,
    });
    fireEvent.click(screen.getByText("editor.ocr.editableButton"));

    await waitFor(() => {
      expect(props.onApplied).toHaveBeenCalledWith(ocrBlob);
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/aucun texte éditable/i)).not.toBeInTheDocument();
  });
  it("efface l'erreur quand l'utilisateur change de mode de sortie", async () => {
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");
    await waitFor(() => {
      expect(screen.getByText(/aucun texte éditable/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByDisplayValue("searchable"));

    await waitFor(() => {
      expect(screen.queryByText(/aucun texte/i)).not.toBeInTheDocument();
    });
  });
});

describe("OcrDialog — searchable avec wordsAdded = 0 (blob inchangé)", () => {
  it("n'applique PAS le blob, ne ferme PAS le dialog et affiche une erreur cherchable", async () => {
    mockMakeSearchable.mockResolvedValue({
      blob: unchangedBlob,
      pagesProcessed: 0,
      wordsAdded: 0,
    });
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("searchable", "searchableButton");

    await waitFor(() => {
      expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByText(/aucun texte cherchable/i)).toBeInTheDocument();
    });

    expect(props.onApplied).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(mockDownloadBlob).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("OcrDialog — OCR manuel page par page", () => {
  it("chaîne les trois pages et n'applique que le PDF final", async () => {
    const pageOne = new Blob(["%PDF-page-1"], { type: "application/pdf" });
    const pageTwo = new Blob(["%PDF-page-2"], { type: "application/pdf" });
    const pageThree = new Blob(["%PDF-page-3"], { type: "application/pdf" });
    mockMakeSearchable
      .mockResolvedValueOnce({ blob: pageOne, pagesProcessed: 1, wordsAdded: 2 })
      .mockResolvedValueOnce({ blob: pageTwo, pagesProcessed: 1, wordsAdded: 0 })
      .mockResolvedValueOnce({ blob: pageThree, pagesProcessed: 1, wordsAdded: 3 });
    const props = baseProps({ onApplied: vi.fn(), pageCount: 3 });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("searchable", "searchableButton");

    await waitFor(() => {
      expect(props.onApplied).toHaveBeenCalledWith(pageThree);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(3);
    expect(mockMakeSearchable.mock.calls.map((call) => call[0].options.pageRange)).toEqual([
      { from: 1, to: 1 },
      { from: 2, to: 2 },
      { from: 3, to: 3 },
    ]);
    expect(mockMakeSearchable.mock.calls[0]![0].file).toBe(props.currentFile);
    expect(mockMakeSearchable.mock.calls[1]![0].file).toBe(pageOne);
    expect(mockMakeSearchable.mock.calls[2]![0].file).toBe(pageTwo);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
  it("garde une seule requête ciblée en mode page courante, même sur 5000 pages", async () => {
    mockMakeSearchable.mockResolvedValue({ blob: ocrBlob, pagesProcessed: 1, wordsAdded: 1 });
    const props = baseProps({ onApplied: vi.fn(), pageCount: 5000, currentPageNumber: 7 });
    render(<OcrDialog {...props} />);

    fireEvent.click(screen.getByDisplayValue("searchable"));
    fireEvent.click(screen.getByDisplayValue("currentPage"));
    fireEvent.click(screen.getByText("editor.ocr.searchableButton"));

    await waitFor(() => {
      expect(props.onApplied).toHaveBeenCalledWith(ocrBlob);
    });
    expect(mockMakeSearchable).toHaveBeenCalledTimes(1);
    expect(mockMakeSearchable.mock.calls[0]![0].options.pageRange).toEqual({ from: 7, to: 7 });
  });
});

describe("OcrDialog — succès préservés (wordsAdded > 0)", () => {
  it("editable wordsAdded > 0 : applique le blob et ferme le dialog", async () => {
    mockMakeEditable.mockResolvedValue({
      blob: ocrBlob,
      pagesProcessed: 1,
      wordsAdded: 42,
      masksAdded: 3,
    });
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");

    await waitFor(() => {
      expect(props.onApplied).toHaveBeenCalledWith(ocrBlob);
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/aucun texte éditable/i)).not.toBeInTheDocument();
  });

  it("searchable wordsAdded > 0 : applique le blob et ferme le dialog (comportement inchangé)", async () => {
    mockMakeSearchable.mockResolvedValue({
      blob: ocrBlob,
      pagesProcessed: 1,
      wordsAdded: 7,
    });
    const props = baseProps({ onApplied: vi.fn() });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("searchable", "searchableButton");

    await waitFor(() => {
      expect(props.onApplied).toHaveBeenCalledWith(ocrBlob);
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(mockMakeEditable).not.toHaveBeenCalled();
  });

  it("editable wordsAdded > 0 sans onApplied : télécharge le blob et ferme (fallback inchangé)", async () => {
    mockMakeEditable.mockResolvedValue({
      blob: ocrBlob,
      pagesProcessed: 1,
      wordsAdded: 5,
      masksAdded: 1,
    });
    const props = baseProps({ baseFilename: "scan.pdf" });
    render(<OcrDialog {...props} />);

    selectModeAndSubmit("editable", "editableButton");

    await waitFor(() => {
      expect(mockDownloadBlob).toHaveBeenCalledWith(ocrBlob, "scan.editable.pdf");
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});

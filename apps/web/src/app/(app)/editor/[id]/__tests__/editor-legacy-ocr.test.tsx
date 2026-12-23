/**
 * Tests de l'UI « OCR hérité » de la page éditeur :
 *  - quand au moins une page porte `legacyOcrOverlay === true`, une bannière
 *    NON BLOQUANTE (pattern remoteBinaryUpdatePending, role="status") explique
 *    l'ancien calque OCR et propose « Restaurer + relancer OCR » ;
 *  - jamais d'auto-restore : ni au chargement, ni à l'ouverture du dialog ;
 *  - le bouton (bannière OU entrée du menu Actions) ouvre un Dialog de
 *    confirmation ACCESSIBLE (role="dialog", aria-modal, nom + description,
 *    focus initial, Escape) décrivant l'archivage et la durée potentielle ;
 *  - confirmer appelle la restauration SANS double confirm (window.confirm
 *    n'est plus jamais utilisé) ;
 *  - si isDirty, save() est awaited AVANT api.restoreOriginalDocument et un
 *    retour false ABORTE la restauration (toast, pas de reload) ;
 *  - le chemin confirmé recharge la page (ce qui relance autoOCR au /load) ;
 *  - la promesse de relance AUTO du dialog n'est affichée que si l'auto-OCR
 *    repartira vraiment (toutes les pages legacy et ≤ 50 pages) ; sinon
 *    (mixte ou > 50) texte honnête « OCR manuel nécessaire » ;
 *  - anti-boucle : marqueur localStorage par document posé avant l'API,
 *    retiré si l'API échoue (retry possible) ; après reload, si les pages
 *    sont toujours legacy ET le marqueur présent, bannière d'échec NON
 *    CLIQUABLE (v1 déjà legacy) à la place du bouton restore ;
 *  - document sans flag legacy : aucune bannière, même si le marqueur existe.
 *
 * Scaffolding de mocks repris de editor-index-ocr.test.tsx (convention du
 * dépôt : fetch stubbé via vi.stubGlobal, pas de MSW).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// ─── État partagé avec les factories vi.mock (hoisté) ────────────────────────
const h = vi.hoisted(() => {
  const emptyArray: never[] = [];
  return {
    toastMock: vi.fn(),
    indexOcrBlocksMock: vi.fn(),
    restoreMock: vi.fn(),
    saveMock: vi.fn(),
    reloadMock: vi.fn(),
    ocrAvailable: vi.fn(async () => false),
    makeEditable: vi.fn(),
    makeSearchable: vi.fn(),
    isDirty: false,
    pageHydrationErrors: {} as Record<number, string>,
    emptyArray,
    visiblePages: [0, 1, 2],
    pdfFile: new File(["%PDF-1.4 test-bytes"], "doc.pdf", {
      type: "application/pdf",
    }),
    pages: [] as Array<{
      pageId: string;
      elements: unknown[];
      dimensions: { width: number; height: number; rotation: number };
      legacyOcrOverlay?: boolean;
    }>,
  };
});

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
  useLocale: () => "fr",
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "doc-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("zustand/react/shallow", () => ({
  useShallow: (fn: unknown) => fn,
}));

vi.mock("@/hooks/use-media-query", () => ({
  useMediaQuery: () => false,
  MOBILE_MEDIA_QUERY: "(max-width: 767px)",
  COMPACT_MEDIA_QUERY: "(max-width: 1023px)",
}));

vi.mock("@/hooks/use-document", () => ({
  useDocument: () => ({
    name: "Doc test",
    pages: h.pages,
    currentPage: h.pages[0] ?? null,
    currentPageIndex: 0,
    loading: false,
    loadProgress: { value: 100, phase: "done" },
    error: null,
    documentId: "doc-1",
    goToPage: vi.fn(),
    reload: vi.fn(),
    isDirty: h.isDirty,
    setDirty: vi.fn(),
    addPage: vi.fn(),
    deletePage: vi.fn(),
    reorderPages: vi.fn(),
    duplicatePage: vi.fn(),
    addElementToPage: vi.fn(),
    updateElementInPage: vi.fn(),
    removeElementFromPage: vi.fn(),
    replacePages: vi.fn(),
    setName: vi.fn(),
    outlines: h.emptyArray,
    documentLanguage: "fr",
    layers: h.emptyArray,
    userLayers: h.emptyArray,
    createLayer: vi.fn(),
    deleteLayer: vi.fn(),
    renameLayer: vi.fn(),
    reorderLayer: vi.fn(),
    setLayerVisible: vi.fn(),
    setLayerLocked: vi.fn(),
    assignElementToLayer: vi.fn(),
    restoreLayers: vi.fn(),
    embeddedFiles: h.emptyArray,
    flattenedPdfFile: h.pdfFile,
    pageHydrationErrors: h.pageHydrationErrors,
    retryPageHydration: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-document-save", () => ({
  useDocumentSave: () => ({
    saving: false,
    saveError: null,
    lastSaved: null,
    save: h.saveMock,
    saveWithPriority: vi.fn(async () => true),
    pendingChanges: false,
  }),
}));

vi.mock("@/hooks/use-collaboration", () => ({
  useCollaboration: () => ({
    collaborators: h.emptyArray,
    cursors: h.emptyArray,
    sendCursorPosition: vi.fn(),
    collaboratorCount: 0,
    isConnected: false,
    emitBinaryUpdate: vi.fn(),
    emitElementUpdate: vi.fn(),
    emitElementDelete: vi.fn(),
    emitElementLock: vi.fn(),
    emitElementUnlock: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-page-thumbnails", () => ({
  usePageThumbnails: () => ({}),
}));

vi.mock("@giga-pdf/editor", () => ({
  useCanvasStore: (sel: any) =>
    sel({
      activeTool: "select",
      zoom: 1,
      fitMode: null,
      shapeType: "rectangle",
      annotationType: null,
      fieldKind: null,
      strokeColor: "#000000",
      fillColor: "transparent",
      strokeWidth: 1,
      viewMode: "single",
      showRulers: false,
      rulerUnit: "mm",
      setActiveTool: vi.fn(),
      setZoom: vi.fn(),
      setFitMode: vi.fn(),
      setShapeType: vi.fn(),
      setAnnotationType: vi.fn(),
      setFieldKind: vi.fn(),
      setStrokeColor: vi.fn(),
      setFillColor: vi.fn(),
      setStrokeWidth: vi.fn(),
      setViewMode: vi.fn(),
      toggleRulers: vi.fn(),
      setRulerUnit: vi.fn(),
      setCurrentPage: vi.fn(),
    }),
  useViewStore: (sel: any) =>
    sel({
      activePageIndex: 0,
      setActivePageIndex: vi.fn(),
      visiblePages: h.visiblePages,
    }),
  useSelectionStore: (sel: any) =>
    sel({
      selectedElementIds: new Set<string>(),
      selectElements: vi.fn(),
      clearSelection: vi.fn(),
      deselectElement: vi.fn(),
    }),
  useUIStore: (sel: any) =>
    sel({
      showFormsPanel: false,
      isContentEditActive: false,
      toggleFormsPanel: vi.fn(),
      setContentEditActive: vi.fn(),
      headersFootersEnabled: false,
      toggleHeadersFooters: vi.fn(),
      setHeadersFootersEnabled: vi.fn(),
    }),
  useOperationsStore: (sel: any) =>
    sel({
      peek: () => [],
      drain: () => [],
      queueAdd: vi.fn(),
      queueUpdate: vi.fn(),
      queueDelete: vi.fn(),
      queueReorder: vi.fn(),
    }),
  useCollaborationStore: (sel: any) => sel({ lockElement: vi.fn(), unlockElement: vi.fn() }),
  useEmbeddedFonts: () => ({
    getFontFaceName: (name: string) => name,
    fonts: h.emptyArray,
    isLoading: false,
  }),
  buildDocumentFontOptions: () => [],
  buildTableElements: vi.fn(),
  buildListContent: vi.fn(),
  clonePastedElements: vi.fn(),
  extractPaintableStyle: vi.fn(),
  applyPaintableStyle: vi.fn(),
}));

vi.mock("@giga-pdf/api", () => ({
  useFlattenPdf: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePdfPageOperation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMakeEditableOcrPdf: () => ({ mutateAsync: h.makeEditable, isPending: false }),
  useMakeSearchablePdf: () => ({ mutateAsync: h.makeSearchable, isPending: false }),
  useIsOcrAvailable: () => ({ mutateAsync: h.ocrAvailable, isPending: false }),
  downloadBlob: vi.fn(),
  useApplyElements: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApplyOcgLayers: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApplyModelOps: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTableStructure: () => ({
    mutateAsync: vi.fn(async () => ({ tables: [] })),
    isPending: false,
  }),
  useElementUpdates: vi.fn(),
  useDocumentLayers: () => ({ data: undefined }),
  useSaveDocumentLayers: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  socketClient: {
    isConnected: () => false,
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

vi.mock("@giga-pdf/ui", () => ({
  Button: ({ children, variant, size, asChild, ...rest }: any) => (
    <button {...rest}>{children}</button>
  ),
  useToast: () => ({ toast: h.toastMock }),
  DropdownMenu: ({ children }: any) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: any) => <>{children}</>,
  DropdownMenuContent: ({ children }: any) => <>{children}</>,
  DropdownMenuItem: ({ children, ...rest }: any) => <div {...rest}>{children}</div>,
  DropdownMenuLabel: ({ children }: any) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: any) => <>{children}</>,
  DropdownMenuSubContent: ({ children }: any) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children, ...rest }: any) => <div {...rest}>{children}</div>,
  Sheet: ({ children }: any) => <>{children}</>,
  SheetContent: () => null,
  SheetTitle: ({ children }: any) => <>{children}</>,
  SheetClose: ({ children }: any) => <>{children}</>,
}));

vi.mock("@/components/editor", () => ({
  EditorCanvas: () => null,
  EditorToolbar: (props: { onIndexOcr?: () => void; indexOcrBusy?: boolean }) => (
    <button type="button" disabled={props.indexOcrBusy} onClick={() => props.onIndexOcr?.()}>
      Indexer OCR
    </button>
  ),
  PagesSidebar: () => null,
  PropertiesPanel: () => null,
  CollaborationOverlay: () => null,
  CollaboratorsList: () => null,
  DocumentInfoSidebar: () => null,
  ContinuousPageView: () => null,
  MobileZoomControls: () => null,
}));

vi.mock("@/components/editor/editor-edit-tools", () => ({
  EditorEditTools: () => null,
}));
vi.mock("@/components/editor/loading-screen", () => ({
  LoadingScreen: () => null,
}));
vi.mock("@/components/version-label", () => ({ VersionLabel: () => null }));
vi.mock("@/components/editor/find-replace-dialog", () => ({
  FindReplaceDialog: () => null,
}));
vi.mock("@/components/editor/forms-panel", () => ({ FormsPanel: () => null }));
vi.mock("@/components/editor/form-fill-overlay", () => ({
  FormFillOverlay: () => null,
}));
vi.mock("@/components/editor/table-edit-overlay", () => ({
  TableEditOverlay: () => null,
}));
vi.mock("@/components/sharing/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("@/components/editor/content-edit-layer", () => ({
  ContentEditProvider: ({ children }: any) => <>{children}</>,
  ContentEditToolbar: () => null,
  ContentEditZones: () => null,
}));
vi.mock("@/components/editor/header-footer-zone", () => ({
  HeaderFooterZone: () => null,
}));
vi.mock("@/components/editor/resize-page-dialog", () => ({
  ResizePageDialog: () => null,
}));
vi.mock("@/components/editor/redact-pii-dialog", () => ({
  RedactPiiDialog: () => null,
}));
vi.mock("@/components/editor/signature-capture-dialog", () => ({
  SignatureCaptureDialog: () => null,
}));

vi.mock("@/components/editor/lib/export-document", () => ({
  exportDocumentAs: vi.fn(),
  exportFilename: () => "doc.pdf",
}));
vi.mock("@/components/editor/lib/export-pages-as-images", () => ({
  exportPagesAsImages: vi.fn(),
}));
vi.mock("@/components/editor/lib/extract-text", () => ({
  extractDocumentBlocks: vi.fn(async () => []),
  extractDocumentText: vi.fn(async () => ""),
}));
vi.mock("@/components/editor/lib/redact-pii", () => ({
  redactDocument: vi.fn(),
  groupRectsByPage: vi.fn(() => new Map()),
  webRectToPdf: vi.fn(),
}));
vi.mock("@/components/editor/lib/outline-bake", () => ({
  bakeOutline: vi.fn(async () => null),
}));
vi.mock("@/components/editor/lib/page-margins", () => ({
  applyPageMargins: vi.fn(),
  readAllPageMargins: vi.fn(async () => ({})),
}));
vi.mock("@/components/editor/lib/page-headers-footers", () => ({
  applyHeaderFooter: vi.fn(),
  removeHeaderFooter: vi.fn(),
  detectHeaderFooter: vi.fn(async () => null),
  bakeRunningHeaderFooter: vi.fn(),
  readRunningHeaderFooter: vi.fn(() => null),
  documentHasSignatures: vi.fn(async () => false),
}));

vi.mock("@/lib/api", () => ({
  getAuthToken: vi.fn(async () => "test-token"),
  api: new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === "indexOcrBlocks"
          ? h.indexOcrBlocksMock
          : prop === "restoreOriginalDocument"
            ? h.restoreMock
            : vi.fn(async () => ({})),
    }
  ),
}));

import EditorPage from "../page";

// ─── Helpers ─────────────────────────────────────────────────────────────────
const setPages = (count: number, overlayPages: number[] = []) => {
  h.pages = Array.from({ length: count }, (_, i) => ({
    pageId: `page-${i + 1}`,
    elements: [],
    dimensions: { width: 595, height: 842, rotation: 0 },
    ...(overlayPages.includes(i + 1) ? { legacyOcrOverlay: true } : {}),
  }));
};

const openDialogFromBanner = () => {
  fireEvent.click(screen.getByRole("button", { name: "legacyOcr.bannerAction" }));
  return screen.getByRole("dialog", { name: "legacyOcr.dialogTitle" });
};

const MARKER_KEY = "gigapdf:legacyOcrRestoreAttempted:doc-1";

let confirmSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  h.toastMock.mockReset();
  h.restoreMock.mockReset();
  h.restoreMock.mockResolvedValue({ restored: true });
  h.saveMock.mockReset();
  h.saveMock.mockResolvedValue(true);
  h.reloadMock.mockReset();
  h.ocrAvailable.mockReset();
  h.ocrAvailable.mockResolvedValue(false);
  h.makeEditable.mockReset();
  h.makeSearchable.mockReset();
  h.isDirty = false;
  h.pageHydrationErrors = {};
  confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
  // jsdom 30 : window.location est unforgeable côté jsdom mais la propriété
  // `location` du global vitest est configurable → stubGlobal suffit pour
  // observer le reload post-restore (unstubGlobals:true restaure après coup).
  vi.stubGlobal("location", {
    ...window.location,
    href: window.location.href,
    reload: h.reloadMock,
  });
});

afterEach(() => {
  cleanup();
});

describe("EditorPage — bannière OCR hérité", () => {
  it("affiche une bannière non bloquante quand une page porte legacyOcrOverlay===true, sans auto-restore", () => {
    setPages(3, [2]);
    render(<EditorPage />);

    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("legacyOcr.banner");
    const action = screen.getByRole("button", { name: "legacyOcr.bannerAction" });
    expect(action).toBeEnabled();

    // Non bloquante : l'éditeur reste utilisable, aucun dialog ouvert,
    // aucune restauration ni confirmation déclenchée au chargement.
    expect(screen.getByRole("button", { name: "Indexer OCR" })).toBeEnabled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.restoreMock).not.toHaveBeenCalled();
    expect(h.saveMock).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("pas de bannière quand le champ est absent ou false", () => {
    setPages(2);
    const { unmount } = render(<EditorPage />);
    expect(screen.queryByText("legacyOcr.banner")).toBeNull();
    unmount();

    setPages(2);
    h.pages[0]!.legacyOcrOverlay = false;
    render(<EditorPage />);
    expect(screen.queryByText("legacyOcr.banner")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("EditorPage — dialog de confirmation restore + relance OCR", () => {
  it("le bouton de la bannière ouvre un dialog accessible, sans restauration avant confirmation", () => {
    setPages(2, [1, 2]);
    render(<EditorPage />);

    const dialog = openDialogFromBanner();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "restore-original-dialog-title");
    expect(dialog).toHaveAttribute("aria-describedby", "restore-original-dialog-description");
    // Décrit l'archivage des modifications et la durée potentielle. Toutes
    // les pages legacy ≤ 50 → description avec relance auto (match exact).
    expect(screen.getByText("legacyOcr.dialogDescription")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("legacyOcr.dialogDuration");
    // Focus initial dans le dialog (useModalDialog) : premier contrôlable.
    expect(screen.getByRole("button", { name: "legacyOcr.dialogCancel" })).toHaveFocus();

    expect(h.restoreMock).not.toHaveBeenCalled();
    expect(h.saveMock).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("confirmer : save() AVANT restore (isDirty), puis reload, sans window.confirm", async () => {
    h.isDirty = true;
    setPages(2, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));

    await waitFor(() => {
      expect(h.restoreMock).toHaveBeenCalledWith("doc-1");
    });
    expect(h.saveMock).toHaveBeenCalledTimes(1);
    expect(h.saveMock.mock.invocationCallOrder[0]!).toBeLessThan(
      h.restoreMock.mock.invocationCallOrder[0]!
    );
    // Le reload post-restore relance /load → autoOCR.
    expect(h.reloadMock).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Marqueur anti-boucle persisté pour le document stocké.
    expect(localStorage.getItem(MARKER_KEY)).toBe("true");
  });

  it("save() === false : restauration ABORTÉE, toast, pas de reload, bouton réactivé", async () => {
    h.isDirty = true;
    h.saveMock.mockResolvedValue(false);
    setPages(2, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));

    await waitFor(() => {
      expect(h.toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "destructive", title: "legacyOcr.saveFailed" })
      );
    });
    expect(h.saveMock).toHaveBeenCalledTimes(1);
    expect(h.restoreMock).not.toHaveBeenCalled();
    expect(h.reloadMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "legacyOcr.bannerAction" })).toBeEnabled();
    // Pas de restore demandé → pas de marqueur (un futur restore reste permis).
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
  });

  it("document propre (isDirty=false) : pas de save, restauration directe + reload", async () => {
    h.isDirty = false;
    setPages(1, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));

    await waitFor(() => {
      expect(h.restoreMock).toHaveBeenCalledWith("doc-1");
    });
    expect(h.saveMock).not.toHaveBeenCalled();
    expect(h.reloadMock).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("annuler ferme le dialog sans rien restaurer", () => {
    setPages(2, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogCancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.restoreMock).not.toHaveBeenCalled();
    expect(h.saveMock).not.toHaveBeenCalled();
    expect(h.reloadMock).not.toHaveBeenCalled();
  });

  it("Escape ferme le dialog (accessibilité clavier)", () => {
    setPages(2, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.restoreMock).not.toHaveBeenCalled();
  });

  it("l'entrée du menu Actions ouvre le MÊME dialog, sans double confirm", async () => {
    setPages(2);
    render(<EditorPage />);

    fireEvent.click(screen.getByText("Restaurer l'original (v1)"));
    expect(screen.getByRole("dialog", { name: "legacyOcr.dialogTitle" })).toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(h.restoreMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));
    await waitFor(() => {
      expect(h.restoreMock).toHaveBeenCalledTimes(1);
    });
    expect(h.reloadMock).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("échec de l'API restore : toast error.restoreFailed, pas de reload, bouton réactivé", async () => {
    h.restoreMock.mockRejectedValue(new Error("restore boom"));
    setPages(2, [1]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));

    await waitFor(() => {
      expect(h.toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "destructive", title: "error.restoreFailed" })
      );
    });
    expect(h.reloadMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "legacyOcr.bannerAction" })).toBeEnabled();
  });
});

describe("EditorPage — description honnête selon la relance auto possible", () => {
  it("toutes pages legacy ≤ 50 : description avec relance automatique", () => {
    setPages(3, [1, 2, 3]);
    render(<EditorPage />);

    openDialogFromBanner();
    expect(screen.getByText("legacyOcr.dialogDescription")).toBeInTheDocument();
    expect(screen.queryByText("legacyOcr.dialogDescriptionManual")).toBeNull();
  });

  it("document mixte : texte OCR manuel, aucune promesse de relance auto", () => {
    setPages(3, [2]);
    render(<EditorPage />);

    openDialogFromBanner();
    expect(screen.getByText("legacyOcr.dialogDescriptionManual")).toBeInTheDocument();
    expect(screen.queryByText("legacyOcr.dialogDescription")).toBeNull();
  });

  it("> 50 pages toutes legacy : texte OCR manuel, pas de promesse auto", () => {
    setPages(
      51,
      Array.from({ length: 51 }, (_, i) => i + 1)
    );
    render(<EditorPage />);

    openDialogFromBanner();
    expect(screen.getByText("legacyOcr.dialogDescriptionManual")).toBeInTheDocument();
    expect(screen.queryByText("legacyOcr.dialogDescription")).toBeNull();
  });
});

describe("EditorPage — anti-boucle v1 déjà legacy", () => {
  it("après restore+reload : bannière d'échec non cliquable, aucun nouvel appel restore", async () => {
    setPages(2, [1, 2]);
    const { unmount } = render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));
    await waitFor(() => {
      expect(h.restoreMock).toHaveBeenCalledTimes(1);
    });
    expect(localStorage.getItem(MARKER_KEY)).toBe("true");
    expect(h.reloadMock).toHaveBeenCalledTimes(1);

    // Simule le reload : nouveau montage, mêmes pages legacy, marqueur présent.
    unmount();
    render(<EditorPage />);

    const failure = screen.getByRole("alert");
    expect(failure).toHaveTextContent("legacyOcr.failureBanner");
    // Pas de bouton restore, pas de bannière actionnable, pas de dialog.
    expect(screen.queryByRole("button", { name: "legacyOcr.bannerAction" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // La bannière d'échec n'est pas cliquable : aucun nouveau restore.
    fireEvent.click(failure);
    expect(h.restoreMock).toHaveBeenCalledTimes(1);
    expect(h.reloadMock).toHaveBeenCalledTimes(1);
  });

  it("marqueur présent au chargement (v1 legacy) : bannière d'échec, pas de bouton restore", () => {
    localStorage.setItem(MARKER_KEY, "true");
    setPages(2, [1]);
    render(<EditorPage />);

    expect(screen.getByRole("alert")).toHaveTextContent("legacyOcr.failureBanner");
    expect(screen.queryByRole("button", { name: "legacyOcr.bannerAction" })).toBeNull();
    expect(h.restoreMock).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("document sans flag legacy : aucune bannière même si le marqueur existe", () => {
    localStorage.setItem(MARKER_KEY, "true");
    setPages(2);
    render(<EditorPage />);

    expect(screen.queryByText("legacyOcr.banner")).toBeNull();
    expect(screen.queryByText("legacyOcr.failureBanner")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("échec API : marqueur retiré, retry possible depuis la bannière", async () => {
    h.restoreMock.mockRejectedValueOnce(new Error("restore boom"));
    setPages(2, [1, 2]);
    render(<EditorPage />);

    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));
    await waitFor(() => {
      expect(h.toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: "error.restoreFailed" })
      );
    });
    expect(localStorage.getItem(MARKER_KEY)).toBeNull();
    expect(h.reloadMock).not.toHaveBeenCalled();

    // Retry : le bouton est réactivé et un second restore aboutit.
    openDialogFromBanner();
    fireEvent.click(screen.getByRole("button", { name: "legacyOcr.dialogConfirm" }));
    await waitFor(() => {
      expect(h.restoreMock).toHaveBeenCalledTimes(2);
    });
    expect(localStorage.getItem(MARKER_KEY)).toBe("true");
    expect(h.reloadMock).toHaveBeenCalledTimes(1);
  });
});

describe("editor.legacyOcr — clés i18n fr/en", () => {
  it("les mêmes clés non vides existent dans fr.json et en.json", () => {
    const fr = JSON.parse(readFileSync(resolve(process.cwd(), "messages/fr.json"), "utf8"));
    const en = JSON.parse(readFileSync(resolve(process.cwd(), "messages/en.json"), "utf8"));
    const frKeys = Object.keys(fr.editor.legacyOcr ?? {}).sort();
    const enKeys = Object.keys(en.editor.legacyOcr ?? {}).sort();
    expect(frKeys).toEqual([
      "banner",
      "bannerAction",
      "dialogCancel",
      "dialogConfirm",
      "dialogDescription",
      "dialogDescriptionManual",
      "dialogDuration",
      "dialogTitle",
      "failureBanner",
      "saveFailed",
    ]);
    expect(enKeys).toEqual(frKeys);
    for (const key of frKeys) {
      expect(fr.editor.legacyOcr[key].trim().length).toBeGreaterThan(0);
      expect(en.editor.legacyOcr[key].trim().length).toBeGreaterThan(0);
    }
  });
});

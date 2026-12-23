/**
 * Tests du flux « Indexer OCR » de la page éditeur (#85) :
 *  - l'OCR est découpé en requêtes BORNÉES (fenêtres `pages` de 20 pages max
 *    par POST /api/pdf/ocr-page — 3 POST pour 45 pages, le binaire n'est
 *    uploadé qu'une fois par fenêtre) au lieu d'un POST unique qui boucle
 *    tout le document côté serveur ;
 *  - les blocs sont agrégés dans l'ordre des pages puis envoyés en UNE seule
 *    indexation backend finale (le backend fait un REPLACE de l'index) ;
 *  - la progression (pages réellement terminées / total, via pagesProcessed)
 *    est visible dans le header — OCR 20/45, puis 40/45, puis 45/45 ;
 *  - l'échec d'une fenêtre aborte le run SANS indexer de résultat partiel ;
 *  - un document d'une page ne fait qu'une requête bornée ;
 *  - le démontage en cours de run annule silencieusement (pas de faux toast).
 *
 * Le réseau est stubbé via vi.stubGlobal("fetch") — la convention du dépôt
 * (pas de MSW installé : cf. documents-import-flow.test.tsx).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// ─── État partagé avec les factories vi.mock (hoisté) ────────────────────────
const h = vi.hoisted(() => {
  // Références STABLES partagées entre renders : des littéraux frais (`[]`)
  // recréés à chaque appel de hook mocké relanceraient les effects/memos de la
  // page en boucle.
  const emptyArray: never[] = [];
  return {
    toastMock: vi.fn(),
    exportDocumentMock: vi.fn(),
    indexOcrBlocksMock: vi.fn(),
    retryPageHydrationMock: vi.fn(),
    // Mocks auto-OCR contrôlables : par défaut service indisponible (pas
    // d'auto-OCR) pour ne pas polluer les assertions du flux Indexer OCR ; les
    // tests du badge les surchargent.
    ocrAvailable: vi.fn(async () => false),
    makeEditable: vi.fn(),
    makeSearchable: vi.fn(),
    pageHydrationErrors: {} as Record<number, string>,
    emptyArray,
    visiblePages: [0, 1, 2],
    // File STABLE : l'effet d'adoption du binaire aplati a flattenedPdfFile
    // en dépendance — un File frais par render le relancerait en boucle.
    pdfFile: new File(["%PDF-1.4 test-bytes"], "doc.pdf", {
      type: "application/pdf",
    }),
    pages: [] as Array<{
      pageId: string;
      elements: unknown[];
      dimensions: { width: number; height: number; rotation: number };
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
    isDirty: false,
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
    // Non-null → l'effet d'adoption hydrate currentPdfFileRef (la source de
    // vérité binaire lue par handleIndexOcr) ET neutralise le téléchargement
    // de secours du binaire (guard `if (flattenedPdfFile) return`).
    flattenedPdfFile: h.pdfFile,
    pageHydrationErrors: h.pageHydrationErrors,
    retryPageHydration: h.retryPageHydrationMock,
  }),
}));

vi.mock("@/hooks/use-document-save", () => ({
  useDocumentSave: () => ({
    saving: false,
    saveError: null,
    lastSaved: null,
    save: vi.fn(async () => true),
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
  useCollaborationStore: (sel: any) =>
    sel({ lockElement: vi.fn(), unlockElement: vi.fn() }),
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
  // Auto-OCR (useAutoOcr) : service « indisponible » → le hook ne déclenche
  // rien et ne pollue pas les assertions fetch/indexation du flux Indexer OCR.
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
  // Le bouton « Indexer OCR » réel vit dans le menu Outils de la toolbar ;
  // ici on l'expose directement pour piloter onIndexOcr.
  EditorToolbar: (props: { onIndexOcr?: () => void; indexOcrBusy?: boolean }) => (
    <button
      type="button"
      disabled={props.indexOcrBusy}
      onClick={() => props.onIndexOcr?.()}
    >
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

// Libs aux imports lourds (moteur WASM via @giga-pdf/canvas, pdfjs…) ou sans
// rapport avec le flux OCR — remplacées par des stubs inertes.
vi.mock("@/components/editor/lib/export-document", () => ({
  exportDocumentAs: h.exportDocumentMock,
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
          : vi.fn(async () => ({})),
    }
  ),
}));

import EditorPage from "../page";

// ─── Helpers ─────────────────────────────────────────────────────────────────
type OcrBlock = {
  page: number;
  text: string;
  bbox: { x: number; y: number; w: number; h: number };
};

const blockFor = (page: number): OcrBlock => ({
  page,
  text: `texte page ${page}`,
  bbox: { x: 0, y: 0, w: 10, h: 10 },
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const ocrWindowPayload = (pages: number[]) => ({
  success: true,
  page: null,
  pages,
  blocks: pages.map(blockFor),
  pagesProcessed: pages.length,
});

const jsonResponse = (payload: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => payload }) as Response;

const fetchMock = vi.fn();

const setPages = (count: number) => {
  h.pages = Array.from({ length: count }, (_, i) => ({
    pageId: `page-${i + 1}`,
    elements: [],
    dimensions: { width: 595, height: 842, rotation: 0 },
  }));
};

/** Fenêtre `pages` (champ répété) envoyée dans le n-ième POST. */
const pagesParamOf = (callIndex: number) => {
  const init = fetchMock.mock.calls[callIndex]?.[1] as { body: FormData };
  return init.body.getAll("pages").map(String);
};

/** Fenêtre lue dans le body d'un POST en cours de mock. */
const windowOf = (init: { body: FormData }) =>
  init.body.getAll("pages").map(Number);

const progressText =
  (done: number, total: number) => (_content: string, el: Element | null) =>
    el?.tagName === "SPAN" && el.textContent === `OCR ${done}/${total}`;

beforeEach(() => {
  h.toastMock.mockReset();
  h.exportDocumentMock.mockReset();
  h.exportDocumentMock.mockResolvedValue(new Blob(["office"]));
  h.indexOcrBlocksMock.mockReset();
  h.retryPageHydrationMock.mockReset();
  h.ocrAvailable.mockReset();
  h.ocrAvailable.mockResolvedValue(false);
  h.makeEditable.mockReset();
  h.makeSearchable.mockReset();
  h.pageHydrationErrors = {};
  h.indexOcrBlocksMock.mockResolvedValue({
    semantic_search_available: true,
    blocks_indexed: 3,
  });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
});

describe("EditorPage — choix de mise en page des exports éditables", () => {
  it("expose le fixe et le fluide pour DOCX/ODT/PPTX/ODP et transmet le choix au SDK", async () => {
    setPages(1);
    render(<EditorPage />);

    const fixedChoices = screen.getAllByText("office.exportLayoutFixed");
    const flowingChoices = screen.getAllByText("office.exportLayoutFlow");
    expect(fixedChoices).toHaveLength(4);
    expect(flowingChoices).toHaveLength(4);
    expect(screen.getByText("office.exportFixedLimitation")).toBeInTheDocument();

    fireEvent.click(fixedChoices[0]!);
    await waitFor(() => {
      expect(h.exportDocumentMock).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        "docx",
        undefined,
        "fixed",
      );
    });

    fireEvent.click(flowingChoices[2]!);
    await waitFor(() => {
      expect(h.exportDocumentMock).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        "pptx",
        undefined,
        "flow",
      );
    });
  });
});

describe("EditorPage — récupération de l'hydratation paresseuse", () => {
  it("affiche les pages en échec et relance chacune depuis l'alerte", async () => {
    setPages(4);
    h.pageHydrationErrors = { 4: "HTTP 500", 2: "HTTP 503" };

    render(<EditorPage />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("pageHydration.title");
    expect(alert).toHaveTextContent("pageHydration.description 2, 4");

    fireEvent.click(screen.getByRole("button", { name: "pageHydration.retry" }));

    expect(h.retryPageHydrationMock).toHaveBeenCalledTimes(2);
    expect(h.retryPageHydrationMock).toHaveBeenNthCalledWith(1, 2);
    expect(h.retryPageHydrationMock).toHaveBeenNthCalledWith(2, 4);
  });
});

describe("EditorPage — Indexer OCR fenêtré", () => {
  it("45 pages ⇒ 3 requêtes bornées [1..20] [21..40] [41..45], agrégation ordonnée, UNE indexation", async () => {
    setPages(45);
    fetchMock.mockImplementation((_url: string, init: { body: FormData }) =>
      Promise.resolve(jsonResponse(ocrWindowPayload(windowOf(init)))),
    );

    render(<EditorPage />);
    fireEvent.click(screen.getByText("Indexer OCR"));

    await waitFor(() => {
      expect(h.indexOcrBlocksMock).toHaveBeenCalledTimes(1);
    });

    // Le binaire n'est uploadé qu'UNE fois par fenêtre de ≤ 20 pages :
    // 3 POST pour 45 pages, pas 45.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/pdf/ocr-page");
    expect(pagesParamOf(0)).toEqual(range(1, 20).map(String));
    expect(pagesParamOf(1)).toEqual(range(21, 40).map(String));
    expect(pagesParamOf(2)).toEqual(range(41, 45).map(String));

    // Agrégation dans l'ordre des pages, UNE indexation REPLACE finale.
    expect(h.indexOcrBlocksMock).toHaveBeenCalledWith(
      "doc-1",
      range(1, 45).map(blockFor),
    );

    expect(h.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "indexOcr.indexedTitle" }),
    );
  });

  it("expose la progression en PAGES terminées (OCR 20/45 puis fin), pas en requêtes", async () => {
    setPages(45);
    // Holder objet : TS ne narrow pas une variable assignée dans une closure.
    const window2Gate: { release: (() => void) | null } = { release: null };
    fetchMock.mockImplementation((_url: string, init: { body: FormData }) => {
      const pages = windowOf(init);
      if (pages[0] === 21) {
        return new Promise<Response>((resolve) => {
          window2Gate.release = () =>
            resolve(jsonResponse(ocrWindowPayload(pages)));
        });
      }
      return Promise.resolve(jsonResponse(ocrWindowPayload(pages)));
    });

    render(<EditorPage />);
    fireEvent.click(screen.getByText("Indexer OCR"));

    // La fenêtre [1..20] est terminée, [21..40] en vol : 20 pages sur 45.
    expect(await screen.findByText(progressText(20, 45))).toBeInTheDocument();

    window2Gate.release?.();
    await waitFor(() => {
      expect(h.indexOcrBlocksMock).toHaveBeenCalledTimes(1);
    });

    // Le run terminé, l'indicateur disparaît et le bouton redevient actif.
    await waitFor(() => {
      expect(screen.queryByText(progressText(45, 45))).toBeNull();
    });
    expect(screen.getByText("Indexer OCR")).not.toBeDisabled();
  });

  it("échec d'une fenêtre : erreur propre, AUCUNE indexation partielle", async () => {
    setPages(45);
    fetchMock.mockImplementation((_url: string, init: { body: FormData }) => {
      const pages = windowOf(init);
      if (pages[0] === 21) {
        return Promise.resolve(
          jsonResponse({ success: false, error: "OCR failed." }, false, 500),
        );
      }
      return Promise.resolve(jsonResponse(ocrWindowPayload(pages)));
    });

    render(<EditorPage />);
    fireEvent.click(screen.getByText("Indexer OCR"));

    await waitFor(() => {
      expect(h.toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: "indexOcr.errorTitle" }),
      );
    });

    // Fenêtres [1..20] et [21..40] tentées, [41..45] jamais demandée,
    // index JAMAIS appelé.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pagesParamOf(0)).toEqual(range(1, 20).map(String));
    expect(pagesParamOf(1)).toEqual(range(21, 40).map(String));
    expect(h.indexOcrBlocksMock).not.toHaveBeenCalled();

    // Aucun toast de fausse réussite.
    expect(h.toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "indexOcr.indexedTitle" }),
    );
    // Busy flag relâché.
    expect(screen.getByText("Indexer OCR")).not.toBeDisabled();
  });

  it("document d'une page : une seule requête bornée puis l'indexation", async () => {
    setPages(1);
    fetchMock.mockImplementation((_url: string, init: { body: FormData }) =>
      Promise.resolve(jsonResponse(ocrWindowPayload(windowOf(init)))),
    );
    h.indexOcrBlocksMock.mockResolvedValue({
      semantic_search_available: true,
      blocks_indexed: 1,
    });

    render(<EditorPage />);
    fireEvent.click(screen.getByText("Indexer OCR"));

    await waitFor(() => {
      expect(h.indexOcrBlocksMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pagesParamOf(0)).toEqual(["1"]);
    expect(h.indexOcrBlocksMock).toHaveBeenCalledWith("doc-1", [blockFor(1)]);
  });

  it("démontage en cours de run : annulation silencieuse, ni succès ni erreur", async () => {
    setPages(45);
    const window1Gate: { release: (() => void) | null } = { release: null };
    fetchMock.mockImplementation((_url: string, init: { body: FormData }) => {
      const pages = windowOf(init);
      if (pages[0] === 1) {
        return new Promise<Response>((resolve) => {
          window1Gate.release = () =>
            resolve(jsonResponse(ocrWindowPayload(pages)));
        });
      }
      return Promise.resolve(jsonResponse(ocrWindowPayload(pages)));
    });

    const { unmount } = render(<EditorPage />);
    fireEvent.click(screen.getByText("Indexer OCR"));

    // Le run démarre (première fenêtre en vol)…
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    // …puis la page se démonte pendant la requête : le run s'arrête net.
    unmount();
    window1Gate.release?.();

    // Laisse le temps à d'éventuelles continuations de se produire.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(h.indexOcrBlocksMock).not.toHaveBeenCalled();
    expect(h.toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "indexOcr.indexedTitle" }),
    );
    expect(h.toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "indexOcr.errorTitle" }),
    );
    // La fenêtre suivante n'a jamais été demandée.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("EditorPage — badge OCR persistant (auto-OCR page par page)", () => {
  it("affiche la progression réelle page/total pendant l'auto-OCR puis disparaît à la complétion", async () => {
    h.ocrAvailable.mockResolvedValue(true);
    const gate: { release: (() => void) | null } = { release: null };
    h.makeSearchable.mockImplementation(({ options }: any) => {
      const page = options?.pageRange?.from ?? 1;
      const result = {
        blob: new Blob([`%PDF-ocr-page-${page}`]),
        pagesProcessed: 1,
        wordsAdded: 5,
      };
      if (page === 2) {
        return new Promise((resolve) => {
          gate.release = () => resolve(result);
        });
      }
      return Promise.resolve(result);
    });
    setPages(3); // pages image-only → auto-OCR se déclenche à l'ouverture
    render(<EditorPage />);

    // Page 1 terminée, page 2 en vol → badge avec progression RÉELLE 1/3
    // (le mock next-intl rend "clé valeur1 valeur2").
    expect(await screen.findByText("ocr.runningProgress 1 3")).toBeInTheDocument();

    // Complétion (pages 2 et 3) → le badge disparaît.
    gate.release?.();
    await waitFor(() => {
      expect(screen.queryByText(/ocr\.running/)).toBeNull();
    });
  });

  it("swap de currentPdfFile pendant une page en vol : le badge/progress disparaît, sans complete ni onApplied", async () => {
    h.ocrAvailable.mockResolvedValue(true);
    const gate: { release: (() => void) | null } = { release: null };
    h.makeSearchable.mockImplementation(({ options }: any) => {
      const page = options?.pageRange?.from ?? 1;
      const result = {
        blob: new Blob([`%PDF-ocr-page-${page}`]),
        pagesProcessed: 1,
        wordsAdded: 5,
      };
      if (page === 2) {
        return new Promise((resolve) => {
          gate.release = () => resolve(result);
        });
      }
      return Promise.resolve(result);
    });
    setPages(3);
    const { rerender } = render(<EditorPage />);

    // Page 1 terminée, page 2 en vol → badge avec progression réelle 1/3.
    expect(await screen.findByText("ocr.runningProgress 1 3")).toBeInTheDocument();

    // Une édition swappe le binaire : flattenedPdfFile → effet d'adoption →
    // currentPdfFile. Le cleanup du hook annule silencieusement le flux et
    // attemptedDocRef empêche la relance : le badge ne doit PAS rester infini.
    h.pdfFile = new File(["%PDF-1.4 edited-bytes"], "edited.pdf", {
      type: "application/pdf",
    });
    rerender(<EditorPage />);

    await waitFor(() => {
      expect(screen.queryByText(/ocr\.running/)).toBeNull();
    });

    // La continuation de la page annulée est silencieuse : pas de page 3,
    // aucune application (pas de toast de succès), aucune erreur.
    gate.release?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.makeSearchable).toHaveBeenCalledTimes(2);
    expect(h.toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "ocr.appliedTitle" }),
    );
    expect(h.toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "ocr.searchableFailed" }),
    );
  });

  it("le badge n'est pas affiché après un échec de l'OCR (toast d'erreur indiquant la page)", async () => {
    h.ocrAvailable.mockResolvedValue(true);
    h.makeSearchable.mockRejectedValue(new Error("OCR boom"));
    setPages(3);
    render(<EditorPage />);

    // L'échec est remonté via un toast destructeur qui indique la page fautive…
    await waitFor(() => {
      expect(h.toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "ocr.searchableFailed",
          description: expect.stringContaining("page 1/3"),
        }),
      );
    });
    // …et le badge n'est plus affiché (autoOcrRunning repassé à false).
    expect(screen.queryByText(/ocr\.running/)).toBeNull();
  });
});

describe("editor.ocr.runningProgress — clés i18n fr/en", () => {
  it("la clé de progression existe, non vide, avec {completed} et {total} en fr et en", () => {
    const fr = JSON.parse(readFileSync(resolve(process.cwd(), "messages/fr.json"), "utf8"));
    const en = JSON.parse(readFileSync(resolve(process.cwd(), "messages/en.json"), "utf8"));
    for (const messages of [fr, en]) {
      const value = messages.editor.ocr.runningProgress;
      expect(typeof value).toBe("string");
      expect(value.trim().length).toBeGreaterThan(0);
      expect(value).toContain("{completed}");
      expect(value).toContain("{total}");
    }
  });
});

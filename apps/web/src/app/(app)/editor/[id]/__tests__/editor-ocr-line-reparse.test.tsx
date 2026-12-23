/**
 * Tests du flux de commit d'une ligne OCR (constat revue c) :
 *  - le re-parse du binaire bake fait partie du commit : s'il échoue, le
 *    commit est rejeté AVANT toute adoption (le binaire courant, le save et
 *    le scene graph restent intacts — l'EditorCanvas restaure la ligne) ;
 *  - s'il réussit, le scene graph frais est adopté (replacePages) avant que
 *    le commit ne résolve, en UN seul re-parse (pas de double parse).
 *
 * Harness repris de editor-index-ocr.test.tsx : réseau stubbé via
 * vi.stubGlobal("fetch"), EditorCanvas mocké capture onOcrLineEditCommit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { TextElement } from "@giga-pdf/types";

// ─── État partagé avec les factories vi.mock (hoisté) ────────────────────────
const h = vi.hoisted(() => {
  const emptyArray: never[] = [];
  return {
    toastMock: vi.fn(),
    replacePagesMock: vi.fn(),
    saveWithPriorityMock: vi.fn(async () => true),
    applyElementsMock: vi.fn(),
    ocrAvailable: vi.fn(async () => false),
    makeEditable: vi.fn(),
    makeSearchable: vi.fn(),
    retryPageHydrationMock: vi.fn(),
    pageHydrationErrors: {} as Record<number, string>,
    emptyArray,
    visiblePages: [0],
    pdfFile: new File(["%PDF-1.4 test-bytes"], "doc.pdf", {
      type: "application/pdf",
    }),
    pages: [] as Array<{
      pageId: string;
      pageNumber: number;
      elements: unknown[];
      dimensions: { width: number; height: number; rotation: number };
    }>,
    canvasProps: null as Record<string, unknown> | null,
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
    replacePages: h.replacePagesMock,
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
    retryPageHydration: h.retryPageHydrationMock,
  }),
}));

vi.mock("@/hooks/use-document-save", () => ({
  useDocumentSave: () => ({
    saving: false,
    saveError: null,
    lastSaved: null,
    save: vi.fn(async () => true),
    saveWithPriority: h.saveWithPriorityMock,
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
  useMakeEditableOcrPdf: () => ({ mutateAsync: h.makeEditable, isPending: false }),
  useMakeSearchablePdf: () => ({ mutateAsync: h.makeSearchable, isPending: false }),
  useIsOcrAvailable: () => ({ mutateAsync: h.ocrAvailable, isPending: false }),
  downloadBlob: vi.fn(),
  useApplyElements: () => ({ mutateAsync: h.applyElementsMock, isPending: false }),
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
  EditorCanvas: (props: Record<string, unknown>) => {
    h.canvasProps = props;
    return null;
  },
  EditorToolbar: () => null,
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
      get: () => vi.fn(async () => ({})),
    },
  ),
}));

import EditorPage from "../page";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const RUN = {
  elementId: "ocr-a",
  type: "text",
  index: 2,
  bounds: { x: 20, y: 30, width: 120, height: 14 },
  transform: { rotation: 0, scaleX: 1, scaleY: 1, skewX: 0, skewY: 0 },
  layerId: null,
  locked: false,
  visible: true,
  content: "Original scan line",
  style: {
    fontFamily: "Helvetica",
    fontSize: 12,
    color: "#000000",
    renderingMode: 3,
  },
  ocrConfidence: null,
  linkUrl: null,
  linkPage: null,
} as unknown as TextElement;

const FRESH_RUN = {
  ...RUN,
  elementId: "ocr-a-fresh",
  index: 7,
} as unknown as TextElement;

const SESSION = {
  lineRuns: [RUN],
  originalText: RUN.content,
  maskColor: "#ffffff",
  textColor: "#000000",
  pageNumber: 1,
  pageRotation: 0,
  rotation: 0,
  replacementWidth: 130,
};

const parsedPages = [
  {
    pageId: "fresh-page-1",
    pageNumber: 1,
    dimensions: { width: 595, height: 842, rotation: 0 },
    elements: [FRESH_RUN],
  },
];

const parsePayload = (pages: unknown[]) => ({
  success: true,
  data: { pages },
});

const jsonResponse = (payload: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => payload }) as Response;

const fetchMock = vi.fn();
/** Réponses successives de POST /api/pdf/parse (une par appel). */
let parseResponses: Array<() => Promise<Response>> = [];

beforeEach(() => {
  h.toastMock.mockReset();
  h.replacePagesMock.mockReset();
  h.saveWithPriorityMock.mockReset();
  h.saveWithPriorityMock.mockResolvedValue(true);
  h.applyElementsMock.mockReset();
  h.applyElementsMock.mockResolvedValue(
    new Blob(["%PDF-1.4 baked"], { type: "application/pdf" }),
  );
  h.ocrAvailable.mockReset();
  h.ocrAvailable.mockResolvedValue(false);
  h.canvasProps = null;
  h.pages = [
    {
      pageId: "page-1",
      pageNumber: 1,
      elements: [RUN],
      dimensions: { width: 595, height: 842, rotation: 0 },
    },
  ];
  parseResponses = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => {
    if (url === "/api/pdf/parse") {
      const next = parseResponses.shift();
      if (!next) {
        return Promise.resolve(jsonResponse(parsePayload(parsedPages)));
      }
      return next();
    }
    return Promise.resolve(jsonResponse({ success: true }));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
});

async function mountAndCommit() {
  render(<EditorPage />);
  await waitFor(() => expect(h.canvasProps).not.toBeNull());
  const commit = h.canvasProps!.onOcrLineEditCommit as (
    newText: string,
    session: unknown,
  ) => Promise<void>;
  return commit("Corrected line", SESSION);
}

const parseCallCount = () =>
  fetchMock.mock.calls.filter((call) => call[0] === "/api/pdf/parse").length;

describe("EditorPage — commit de ligne OCR et re-parse", () => {
  it("rejette le commit SANS rien adopter quand le re-parse échoue", async () => {
    // 1er parse (resolveLineRuns sur le binaire préparé) : OK.
    // 2e parse (re-parse du binaire bake) : échec HTTP.
    parseResponses = [
      async () => jsonResponse(parsePayload(parsedPages)),
      async () => jsonResponse({ success: false }, false, 500),
    ];

    await expect(mountAndCommit()).rejects.toThrow();

    expect(h.applyElementsMock).toHaveBeenCalledOnce();
    // Aucune adoption : pas de save immédiat, pas de remplacement du scene
    // graph — le binaire courant reste l'original, l'EditorCanvas restaure.
    expect(h.saveWithPriorityMock).not.toHaveBeenCalled();
    expect(h.replacePagesMock).not.toHaveBeenCalled();
    expect(parseCallCount()).toBe(2);
  });

  it("adopte le scene graph frais AVANT de résoudre le commit, en un seul re-parse", async () => {
    let resolveReparse!: (response: Response) => void;
    parseResponses = [
      async () => jsonResponse(parsePayload(parsedPages)),
      () =>
        new Promise<Response>((resolve) => {
          resolveReparse = resolve;
        }),
    ];

    let settled = false;
    const promise = mountAndCommit().then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await waitFor(() => expect(h.applyElementsMock).toHaveBeenCalledOnce());
    // Le re-parse est encore en vol : le commit ne doit PAS avoir résolu
    // (sinon la session est scellée sur un scene graph périmé).
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(h.replacePagesMock).not.toHaveBeenCalled();

    resolveReparse(jsonResponse(parsePayload(parsedPages)));
    await promise;

    expect(settled).toBe(true);
    expect(h.replacePagesMock).toHaveBeenCalledWith(parsedPages);
    expect(h.saveWithPriorityMock).toHaveBeenCalledWith("immediate");
    expect(parseCallCount()).toBe(2);
  });

  it("mappe le rejet multiline-text sur le message dédié (pas nonLatin)", async () => {
    render(<EditorPage />);
    await waitFor(() => expect(h.canvasProps).not.toBeNull());
    const commit = h.canvasProps!.onOcrLineEditCommit as (
      newText: string,
      session: unknown,
    ) => Promise<void>;

    await expect(commit("two\nlines", SESSION)).rejects.toThrow("multiline-text");

    expect(h.toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "ocrLineEdit.rejection.multiline",
        variant: "destructive",
      }),
    );
    expect(h.applyElementsMock).not.toHaveBeenCalled();
    expect(h.saveWithPriorityMock).not.toHaveBeenCalled();
    expect(h.replacePagesMock).not.toHaveBeenCalled();
  });
});
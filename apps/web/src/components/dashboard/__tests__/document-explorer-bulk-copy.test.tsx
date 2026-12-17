import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentExplorer } from "../document-explorer";
import { dismissBulkJob, getBulkJobsSnapshot } from "@/lib/bulk-jobs";

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: {
    duplicateDocument: vi.fn(),
    createFolder: vi.fn(),
    getFolderStats: vi.fn(),
    moveDocument: vi.fn(),
    moveFolder: vi.fn(),
    deleteDocument: vi.fn(),
    deleteFolder: vi.fn(),
    renameFolder: vi.fn(),
  },
  toastMock: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useLocale: () => "fr",
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/lib/api", () => ({ api: apiMock }));
vi.mock("@/lib/client-logger", () => ({
  clientLogger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@giga-pdf/ui", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useToast: () => ({ toast: toastMock }),
}));
vi.mock("../document-grid", () => ({
  DocumentGrid: ({ documents, onSelect }: any) => (
    <div>
      {documents.map((document: any) => (
        <button
          key={document.id}
          onClick={() => onSelect({ type: "document", id: document.id, name: document.name })}
        >
          choose-{document.id}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../document-table", () => ({ DocumentTable: () => null }));
vi.mock("../folder-breadcrumb", () => ({ FolderBreadcrumb: () => null }));

const documents = [
  {
    id: "doc-1",
    name: "One.pdf",
    size: 10,
    createdAt: new Date(),
    updatedAt: new Date(),
    folderId: null,
  },
  {
    id: "doc-2",
    name: "Two.pdf",
    size: 20,
    createdAt: new Date(),
    updatedAt: new Date(),
    folderId: null,
  },
];
const folders = [
  {
    id: "destination",
    name: "Destination",
    parentId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
];

function renderExplorer() {
  const onRefresh = vi.fn();
  const view = render(
    <DocumentExplorer
      documents={documents}
      folders={folders}
      currentFolderId={null}
      breadcrumbPath={[]}
      viewMode="grid"
      sortField="name"
      sortDirection="asc"
      onViewModeChange={vi.fn()}
      onSortChange={vi.fn()}
      onFolderNavigate={vi.fn()}
      onRefresh={onRefresh}
    />,
  );
  return { onRefresh, unmount: view.unmount };
}

async function selectDocuments(...ids: string[]) {
  fireEvent.click(screen.getByRole("button", { name: "select" }));
  for (const id of ids) {
    fireEvent.click(screen.getByRole("button", { name: `choose-${id}` }));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const job of getBulkJobsSnapshot()) dismissBulkJob(job.id);
  apiMock.duplicateDocument.mockResolvedValue({ stored_document_id: "copy" });
  apiMock.createFolder.mockResolvedValue({ folder_id: "created-folder" });
  apiMock.getFolderStats.mockResolvedValue({ document_count: 0, folder_count: 0, total_size_bytes: 0 });
});

describe("DocumentExplorer bulk jobs", () => {
  it("copies every selected document to an existing folder without blocking", async () => {
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1", "doc-2");
    fireEvent.click(screen.getByRole("button", { name: "copySelected" }));
    fireEvent.click(await screen.findByRole("button", { name: "Destination" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(apiMock.duplicateDocument).toHaveBeenCalledTimes(2));
    expect(apiMock.duplicateDocument).toHaveBeenNthCalledWith(1, "doc-1", "destination", expect.any(AbortSignal));
    expect(apiMock.duplicateDocument).toHaveBeenNthCalledWith(2, "doc-2", "destination", expect.any(AbortSignal));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(document.querySelector(".fixed.inset-0")).toBeNull();
  });

  it("creates a folder in the current location before copying into it", async () => {
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1");
    fireEvent.click(screen.getByRole("button", { name: "copySelected" }));
    fireEvent.change(await screen.findByLabelText("copyDialog.newFolderLabel"), {
      target: { value: "Archive" },
    });
    fireEvent.click(screen.getByRole("button", { name: "copyDialog.createAndCopy" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(apiMock.duplicateDocument).toHaveBeenCalledWith("doc-1", "created-folder", expect.any(AbortSignal));
    });
    expect(apiMock.createFolder).toHaveBeenCalledWith("Archive", null, expect.any(AbortSignal));
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("continues after a partial failure without a local refresh or toast", async () => {
    apiMock.duplicateDocument
      .mockRejectedValueOnce(new Error("copy failed"))
      .mockResolvedValueOnce({ stored_document_id: "copy-2" });
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1", "doc-2");
    fireEvent.click(screen.getByRole("button", { name: "copySelected" }));
    fireEvent.click(await screen.findByRole("button", { name: "Destination" }));

    await waitFor(() => expect(apiMock.duplicateDocument).toHaveBeenCalledTimes(2));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("reports folder creation failure in the job instead of attempting copies", async () => {
    apiMock.createFolder.mockRejectedValue(new Error("folder exists"));
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1");
    fireEvent.click(screen.getByRole("button", { name: "copySelected" }));
    fireEvent.change(await screen.findByLabelText("copyDialog.newFolderLabel"), {
      target: { value: "Archive" },
    });
    fireEvent.click(screen.getByRole("button", { name: "copyDialog.createAndCopy" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(getBulkJobsSnapshot()[0]?.status).toBe("done"));
    expect(apiMock.duplicateDocument).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("finishes an in-flight copy after the explorer unmounts", async () => {
    let resolveCopy!: (value: { stored_document_id: string }) => void;
    apiMock.duplicateDocument.mockReturnValue(new Promise((resolve) => {
      resolveCopy = resolve;
    }));
    const { onRefresh, unmount } = renderExplorer();
    await selectDocuments("doc-1");
    fireEvent.click(screen.getByRole("button", { name: "copySelected" }));
    fireEvent.click(await screen.findByRole("button", { name: "Destination" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(apiMock.duplicateDocument).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      resolveCopy({ stored_document_id: "copy" });
      await Promise.resolve();
    });

    await waitFor(() => expect(getBulkJobsSnapshot()[0]?.status).toBe("done"));
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("keeps move non-blocking and independent of the explorer refresh callback", async () => {
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1");
    fireEvent.click(screen.getByRole("button", { name: "moveSelected" }));
    fireEvent.click(await screen.findByRole("button", { name: "Destination" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(apiMock.moveDocument).toHaveBeenCalledWith("doc-1", "destination", expect.any(AbortSignal)));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(document.querySelector(".fixed.inset-0")).toBeNull();
  });

  it("keeps delete non-blocking and independent of the explorer refresh callback", async () => {
    const { onRefresh } = renderExplorer();
    await selectDocuments("doc-1");
    fireEvent.click(screen.getByRole("button", { name: "deleteSelected" }));
    fireEvent.click(await screen.findByRole("button", { name: "deleteDialog.confirm" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(apiMock.deleteDocument).toHaveBeenCalledWith("doc-1", expect.any(AbortSignal)));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(document.querySelector(".fixed.inset-0")).toBeNull();
  });
});

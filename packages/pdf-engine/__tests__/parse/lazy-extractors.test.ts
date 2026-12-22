import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseDocument } from "../../src/parse/parser";
import { extractTextElementsByPage } from "../../src/parse/text-extractor";
import { extractImageElementsByPage } from "../../src/parse/image-extractor";
import { extractDrawingElementsByPage } from "../../src/parse/drawing-extractor";
import { extractAnnotationElementsByPage } from "../../src/parse/annotation-extractor";
import { extractFormFieldsByPage } from "../../src/parse/form-extractor";
import { loadFixture, MULTI_PAGE_PDF } from "../helpers";

vi.mock("../../src/parse/text-extractor", () => ({
  extractTextElementsByPage: vi.fn(async () => new Map()),
}));
vi.mock("../../src/parse/image-extractor", () => ({
  extractImageElementsByPage: vi.fn(async () => new Map()),
}));
vi.mock("../../src/parse/drawing-extractor", () => ({
  extractDrawingElementsByPage: vi.fn(async () => new Map()),
}));
vi.mock("../../src/parse/annotation-extractor", () => ({
  extractAnnotationElementsByPage: vi.fn(async () => new Map()),
}));
vi.mock("../../src/parse/form-extractor", () => ({
  extractFormFieldsByPage: vi.fn(async () => new Map()),
}));

describe("parseDocument lazy page extraction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes the selected pages to every content extractor", async () => {
    await parseDocument(loadFixture(MULTI_PAGE_PDF), {
      pages: [2, 4],
      documentId: "lazy-pages",
    });

    for (const extractor of [
      extractTextElementsByPage,
      extractImageElementsByPage,
      extractDrawingElementsByPage,
      extractAnnotationElementsByPage,
      extractFormFieldsByPage,
    ]) {
      expect(vi.mocked(extractor)).toHaveBeenCalledOnce();
      // The page list is one of the arguments — not necessarily the last one:
      // `extractImageElementsByPage` now takes a trailing options object.
      expect(vi.mocked(extractor).mock.calls[0]).toContainEqual([2, 4]);
    }
  });
});

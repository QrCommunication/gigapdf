import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  convert: vi.fn(),
  download: vi.fn(),
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key} ${Object.values(values).join(" ")}` : `${namespace}.${key}`,
}));

vi.mock("@/hooks/use-modal-dialog", () => ({ useModalDialog: () => null }));

vi.mock("@giga-pdf/api", () => ({
  useConvertToPdf: () => ({ mutateAsync: h.convert, isPending: false }),
  downloadBlob: h.download,
}));

import { ConvertDialog } from "../convert-dialog";

afterEach(() => {
  cleanup();
  h.convert.mockReset();
  h.download.mockReset();
});

describe("ConvertDialog — uncovered glyph warning", () => {
  it("keeps the result visible and names the characters no font rendered", async () => {
    h.convert.mockResolvedValue({
      blob: new Blob(["%PDF"], { type: "application/pdf" }),
      uncoveredGlyphs: ["中", "文", "ا"],
    });
    const onClose = vi.fn();
    render(<ConvertDialog isOpen onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("editor.convert.htmlLabel"), {
      target: { value: "<p>中文 ا</p>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "editor.convert.title" }));

    expect(await screen.findByText(/editor\.convert\.glyphWarningDescription/)).toHaveTextContent(
      "中 文 ا"
    );
    expect(h.download).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });
});

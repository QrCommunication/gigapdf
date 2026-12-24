import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

function successfulConversion() {
  h.convert.mockResolvedValue({
    blob: new Blob(["%PDF"], { type: "application/pdf" }),
    uncoveredGlyphs: [],
  });
}

describe("ConvertDialog — overflowing content", () => {
  it("keeps browser layout by default", async () => {
    successfulConversion();
    render(<ConvertDialog isOpen onClose={vi.fn()} />);

    expect(screen.getByLabelText("editor.convert.fitToPageLabel")).not.toBeChecked();
    expect(screen.queryByLabelText("editor.convert.fitMinScaleLabel")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("editor.convert.htmlLabel"), {
      target: { value: "<p>Hello</p>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "editor.convert.title" }));

    await waitFor(() => {
      expect(h.convert).toHaveBeenCalledWith(
        expect.objectContaining({ fitToPage: false, fitMinScale: 2 / 3 })
      );
    });
  });

  it("sends page fitting and the lower scale chosen for complete content", async () => {
    successfulConversion();
    render(<ConvertDialog isOpen onClose={vi.fn()} />);

    fireEvent.click(screen.getByLabelText("editor.convert.fitToPageLabel"));
    const floor = screen.getByLabelText("editor.convert.fitMinScaleLabel");
    expect(floor).toHaveValue(String(2 / 3));
    fireEvent.change(floor, { target: { value: "0.5" } });
    fireEvent.change(screen.getByLabelText("editor.convert.htmlLabel"), {
      target: { value: "<p>Wide content</p>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "editor.convert.title" }));

    await waitFor(() => {
      expect(h.convert).toHaveBeenCalledWith(
        expect.objectContaining({ fitToPage: true, fitMinScale: 0.5 })
      );
    });
  });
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

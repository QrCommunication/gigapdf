import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ToolConfig, ToolTextInput } from "../tool-runner-types";

const h = vi.hoisted(() => ({ toast: vi.fn(), download: vi.fn() }));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key} ${Object.values(values).join(" ")}` : `${namespace}.${key}`,
}));

vi.mock("@giga-pdf/ui", () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Card: ({ children }: any) => <div>{children}</div>,
  CardContent: ({ children }: any) => <div>{children}</div>,
  Input: (props: any) => <input {...props} />,
  Label: ({ children, ...props }: any) => <label {...props}>{children}</label>,
  Textarea: (props: any) => <textarea {...props} />,
  Switch: ({ checked, onCheckedChange, ...props }: any) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
      {...props}
    />
  ),
  Select: ({ children }: any) => <div>{children}</div>,
  SelectTrigger: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children }: any) => <div>{children}</div>,
  useToast: () => ({ toast: h.toast }),
}));

vi.mock("../blob-download", () => ({ triggerBlobDownload: h.download }));
vi.mock("@/lib/client-logger", () => ({ clientLogger: { error: vi.fn() } }));

import { ToolTextRunner } from "../tool-text-runner";
import { getToolConfig } from "../tools-config";

const config: ToolConfig & { input: ToolTextInput } = {
  id: "html-to-pdf",
  namespace: "tools.htmlToPdf",
  icon: "file-code",
  endpoint: "/api/pdf/convert",
  request: { kind: "json" },
  input: { kind: "text", valueField: "html", labelKey: "inputLabel" },
  responseKind: "binary",
  defaultOutputName: "page.pdf",
  allowOutputName: false,
  fields: [],
};

afterEach(() => {
  cleanup();
  h.toast.mockReset();
  h.download.mockReset();
  vi.unstubAllGlobals();
});

describe("ToolTextRunner — uncovered glyph warning", () => {
  it("turns the response diagnostic into a visible warning with the affected characters", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "X-GigaPDF-Uncovered-Glyphs": "U+4E2D U+6587 U+0627" },
        })
      )
    );
    render(<ToolTextRunner config={config} />);

    fireEvent.change(screen.getByLabelText("tools.htmlToPdf.inputLabel"), {
      target: { value: "<p>中文 ا</p>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "tools.htmlToPdf.actionButton" }));

    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "tools.htmlToPdf.glyphWarningTitle",
          description: expect.stringContaining("中 文 ا"),
        })
      );
    });
    expect(h.download).toHaveBeenCalledOnce();
  });
});

describe("ToolTextRunner — options de contenu trop large", () => {
  it("n’affiche le choix du plancher que lorsque l’ajustement est actif", () => {
    const fitConfig = getToolConfig("html-to-pdf");
    render(<ToolTextRunner config={fitConfig as ToolConfig & { input: ToolTextInput }} />);

    expect(screen.queryByLabelText("tools.htmlToPdf.fitMinScaleLabel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("tools.htmlToPdf.fitToPageLabel"));
    expect(screen.getByLabelText("tools.htmlToPdf.fitMinScaleLabel")).toBeInTheDocument();
  });
});

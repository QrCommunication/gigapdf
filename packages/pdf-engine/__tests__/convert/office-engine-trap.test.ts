/**
 * Un piège du moteur WASM (`RuntimeError: unreachable`) pendant la conversion
 * Office → PDF doit remonter comme une `OfficeConversionError` exploitable
 * (HTTP 422 côté route), pas comme une erreur générique opaque (HTTP 500).
 *
 * Cas réel : un classeur XLS 97-2003 de 5 Mo dont une feuille compte 30 745
 * lignes — l'import du modèle réussit, mais le rendu modèle → PDF épuise la
 * pile/mémoire WASM.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const officeToPdf = vi.fn();

vi.mock("../../src/wasm", () => ({
  getEngine: async () => ({ officeToPdf }),
}));

import {
  convertOfficeToPdf,
  OfficeConversionError,
} from "../../src/convert/office-headless";

beforeEach(() => {
  officeToPdf.mockReset();
});

describe("convertOfficeToPdf — moteur en échec", () => {
  it("convertit un piège WASM en OfficeConversionError", async () => {
    officeToPdf.mockImplementation(() => {
      throw new Error("unreachable");
    });

    await expect(
      convertOfficeToPdf(new Uint8Array([1, 2, 3]), "xls"),
    ).rejects.toBeInstanceOf(OfficeConversionError);
  });

  it("conserve la cause dans le message", async () => {
    officeToPdf.mockImplementation(() => {
      throw new Error("unreachable");
    });

    await expect(
      convertOfficeToPdf(new Uint8Array([1, 2, 3]), "xls"),
    ).rejects.toThrow(/unreachable/);
  });

  it("laisse passer un résultat vide comme avant", async () => {
    officeToPdf.mockReturnValue(new Uint8Array());
    await expect(
      convertOfficeToPdf(new Uint8Array([1]), "docx"),
    ).rejects.toBeInstanceOf(OfficeConversionError);
  });
});
